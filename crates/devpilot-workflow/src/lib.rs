//! Moteur de workflows.
//!
//! Un workflow est une liste d'étapes. Par défaut chaque étape dépend de la
//! précédente (exécution séquentielle) ; `parallel = true` la rend indépendante
//! (elle n'attend que ses `depends_on` explicites). Les étapes prêtes en même
//! temps s'exécutent en parallèle.
//!
//! Les actions métier (Docker, Symfony, Git…) sont déléguées à un
//! [`ActionHandler`] fourni par le moteur applicatif, ce qui garde ce crate
//! indépendant et testable.

use async_trait::async_trait;
use devpilot_core::{new_run_id, DevPilotError, Event, EventKind, EventSink, Result};
use devpilot_executor::{executor_for, CancellationToken, CommandSpec};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Workflow {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub variables: BTreeMap<String, String>,
    #[serde(default, rename = "step")]
    pub steps: Vec<Step>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Step {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(flatten)]
    pub kind: StepKind,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub parallel: bool,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub continue_on_error: bool,
    #[serde(default)]
    pub retries: u32,
    #[serde(default)]
    pub retry_delay_secs: Option<u64>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
    /// Condition : `step:<id>:ok`, `step:<id>:failed`, `var:<nom>==<valeur>`, `var:<nom>`.
    #[serde(default, rename = "if")]
    pub condition: Option<String>,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StepKind {
    /// Commande système (écrite par l'utilisateur dans son workflow).
    Command {
        program: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        cwd: Option<String>,
        /// `windows` (défaut) ou `wsl:<distribution>`.
        #[serde(default)]
        env: Option<String>,
    },
    /// Vérification HTTP (succès si statut < 400 ou égal à `expect_status`).
    Http {
        url: String,
        #[serde(default)]
        expect_status: Option<u16>,
    },
    /// Vérification TCP `hôte:port`.
    Tcp {
        address: String,
    },
    Wait {
        seconds: u64,
    },
    Notify {
        message: String,
    },
    OpenUrl {
        url: String,
    },
    OpenPath {
        path: String,
    },
    /// Action métier déléguée (ex. `project.start`, `docker.up`, `git.fetch`).
    Action {
        action: String,
        #[serde(default)]
        project: Option<String>,
        #[serde(default)]
        params: BTreeMap<String, String>,
    },
}

impl StepKind {
    pub fn describe(&self) -> String {
        match self {
            StepKind::Command { program, args, .. } => {
                devpilot_executor::display_command(program, args)
            }
            StepKind::Http { url, .. } => format!("GET {url}"),
            StepKind::Tcp { address } => format!("TCP {address}"),
            StepKind::Wait { seconds } => format!("attendre {seconds}s"),
            StepKind::Notify { message } => format!("notifier : {message}"),
            StepKind::OpenUrl { url } => format!("ouvrir {url}"),
            StepKind::OpenPath { path } => format!("ouvrir {path}"),
            StepKind::Action {
                action, project, ..
            } => match project {
                Some(p) => format!("{action} ({p})"),
                None => action.clone(),
            },
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StepStatus {
    Ok,
    Failed,
    Skipped,
    Simulated,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepResult {
    pub id: String,
    pub name: String,
    pub status: StepStatus,
    pub message: Option<String>,
    pub attempts: u32,
    pub duration_ms: u128,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowReport {
    pub run_id: String,
    pub workflow: String,
    pub dry_run: bool,
    pub success: bool,
    pub started_at: chrono::DateTime<chrono::Utc>,
    pub duration_ms: u128,
    pub steps: Vec<StepResult>,
}

/// Exécuteur des actions métier. Renvoie un message de résultat.
#[async_trait]
pub trait ActionHandler: Send + Sync {
    async fn run_action(
        &self,
        action: &str,
        project: Option<&str>,
        params: &BTreeMap<String, String>,
        sink: &dyn EventSink,
        cancel: &CancellationToken,
    ) -> Result<String>;

    /// Notification utilisateur (centre de notifications / Windows).
    fn notify(&self, _message: &str) {}
}

/// Gestionnaire sans action métier (tests, workflows purement système).
pub struct NoActions;
#[async_trait]
impl ActionHandler for NoActions {
    async fn run_action(
        &self,
        action: &str,
        _: Option<&str>,
        _: &BTreeMap<String, String>,
        _: &dyn EventSink,
        _: &CancellationToken,
    ) -> Result<String> {
        Err(DevPilotError::Forbidden(format!(
            "action non disponible : {action}"
        )))
    }
}

impl Workflow {
    pub fn from_toml(text: &str) -> Result<Self> {
        let wf: Workflow =
            toml::from_str(text).map_err(|e| DevPilotError::InvalidConfig(e.to_string()))?;
        wf.validate()?;
        Ok(wf)
    }

    pub fn to_toml(&self) -> Result<String> {
        toml::to_string_pretty(self).map_err(|e| DevPilotError::InvalidConfig(e.to_string()))
    }

    /// Dépendances effectives de chaque étape (implicites + explicites).
    pub fn dependencies(&self) -> HashMap<String, Vec<String>> {
        let mut map = HashMap::new();
        let mut prev: Option<&str> = None;
        for s in &self.steps {
            let mut deps = s.depends_on.clone();
            if !s.parallel {
                if let Some(p) = prev {
                    if !deps.iter().any(|d| d == p) {
                        deps.push(p.to_string());
                    }
                }
            }
            map.insert(s.id.clone(), deps);
            prev = Some(&s.id);
        }
        map
    }

    pub fn validate(&self) -> Result<()> {
        let mut ids = HashSet::new();
        for s in &self.steps {
            if s.id.is_empty() || !ids.insert(s.id.clone()) {
                return Err(DevPilotError::InvalidConfig(format!(
                    "identifiant d'étape vide ou dupliqué : `{}`",
                    s.id
                )));
            }
        }
        for s in &self.steps {
            for d in &s.depends_on {
                if !ids.contains(d) {
                    return Err(DevPilotError::InvalidConfig(format!(
                        "étape `{}` : dépendance inconnue `{d}`",
                        s.id
                    )));
                }
            }
        }
        // Détection de cycle (tri topologique).
        let deps = self.dependencies();
        let mut done = HashSet::new();
        loop {
            let ready: Vec<&String> = deps
                .iter()
                .filter(|(id, d)| !done.contains(*id) && d.iter().all(|x| done.contains(x)))
                .map(|(id, _)| id)
                .collect();
            if ready.is_empty() {
                break;
            }
            for r in ready {
                done.insert(r.clone());
            }
        }
        if done.len() != deps.len() {
            return Err(DevPilotError::InvalidConfig(
                "dépendances circulaires dans le workflow".into(),
            ));
        }
        Ok(())
    }
}

fn substitute(s: &str, vars: &BTreeMap<String, String>) -> String {
    let mut out = s.to_string();
    for (k, v) in vars {
        out = out.replace(&format!("${{{k}}}"), v);
    }
    out
}

fn eval_condition(
    cond: &str,
    vars: &BTreeMap<String, String>,
    results: &HashMap<String, StepStatus>,
) -> bool {
    let cond = cond.trim();
    if let Some(rest) = cond.strip_prefix("step:") {
        let (id, want) = rest.rsplit_once(':').unwrap_or((rest, "ok"));
        let st = results.get(id);
        return match want {
            "ok" => matches!(st, Some(StepStatus::Ok | StepStatus::Simulated)),
            "failed" => matches!(st, Some(StepStatus::Failed)),
            _ => false,
        };
    }
    if let Some(rest) = cond.strip_prefix("var:") {
        if let Some((k, v)) = rest.split_once("==") {
            return vars.get(k.trim()).map(|x| x == v.trim()).unwrap_or(false);
        }
        return vars
            .get(rest.trim())
            .is_some_and(|v| !v.is_empty() && v != "false" && v != "0");
    }
    false
}

/// Exécute un workflow.
pub async fn run(
    wf: &Workflow,
    handler: &dyn ActionHandler,
    sink: &dyn EventSink,
    cancel: &CancellationToken,
    dry_run: bool,
    extra_vars: &BTreeMap<String, String>,
) -> Result<WorkflowReport> {
    wf.validate()?;
    let run_id = new_run_id();
    let started_at = chrono::Utc::now();
    let t0 = Instant::now();
    let mut vars = wf.variables.clone();
    vars.extend(extra_vars.clone());
    let deps = wf.dependencies();
    let mut status: HashMap<String, StepStatus> = HashMap::new();
    let mut results: HashMap<String, StepResult> = HashMap::new();
    let mut aborted = false;

    while status.len() < wf.steps.len() {
        let ready: Vec<&Step> = wf
            .steps
            .iter()
            .filter(|s| {
                !status.contains_key(&s.id) && deps[&s.id].iter().all(|d| status.contains_key(d))
            })
            .collect();
        if ready.is_empty() {
            break;
        }
        let mut to_run = Vec::new();
        for s in ready {
            let skip_reason = if aborted || cancel.is_cancelled() {
                Some("non exécutée (arrêt du workflow)".to_string())
            } else if !s.enabled {
                Some("désactivée".into())
            } else if deps[&s.id].iter().any(|d| {
                matches!(
                    status.get(d),
                    Some(StepStatus::Failed | StepStatus::Cancelled)
                ) && !wf
                    .steps
                    .iter()
                    .find(|x| &x.id == d)
                    .is_some_and(|x| x.continue_on_error)
            }) {
                Some("dépendance en échec".into())
            } else if let Some(c) = &s.condition {
                (!eval_condition(c, &vars, &status)).then(|| format!("condition non remplie : {c}"))
            } else {
                None
            };
            if let Some(reason) = skip_reason {
                status.insert(s.id.clone(), StepStatus::Skipped);
                results.insert(
                    s.id.clone(),
                    StepResult {
                        id: s.id.clone(),
                        name: step_name(s),
                        status: StepStatus::Skipped,
                        message: Some(reason),
                        attempts: 0,
                        duration_ms: 0,
                    },
                );
            } else {
                to_run.push(s);
            }
        }
        let futs = to_run
            .iter()
            .map(|s| run_step(s, &vars, handler, sink, cancel, dry_run, &run_id));
        for r in futures::future::join_all(futs).await {
            let step = wf.steps.iter().find(|s| s.id == r.id).unwrap();
            if matches!(r.status, StepStatus::Failed | StepStatus::Cancelled)
                && !step.continue_on_error
            {
                aborted = true;
            }
            status.insert(r.id.clone(), r.status);
            results.insert(r.id.clone(), r);
        }
    }

    let steps: Vec<StepResult> = wf
        .steps
        .iter()
        .filter_map(|s| results.remove(&s.id))
        .collect();
    let success = !steps.iter().any(|r| {
        matches!(r.status, StepStatus::Failed | StepStatus::Cancelled)
            && !wf
                .steps
                .iter()
                .find(|s| s.id == r.id)
                .is_some_and(|s| s.continue_on_error)
    });
    Ok(WorkflowReport {
        run_id,
        workflow: wf.name.clone(),
        dry_run,
        success,
        started_at,
        duration_ms: t0.elapsed().as_millis(),
        steps,
    })
}

fn step_name(s: &Step) -> String {
    if s.name.is_empty() {
        s.kind.describe()
    } else {
        s.name.clone()
    }
}

async fn run_step(
    s: &Step,
    vars: &BTreeMap<String, String>,
    handler: &dyn ActionHandler,
    sink: &dyn EventSink,
    cancel: &CancellationToken,
    dry_run: bool,
    run_id: &str,
) -> StepResult {
    let name = substitute(&step_name(s), vars);
    sink.emit(Event::new(
        run_id,
        "workflow",
        EventKind::StepStarted { step: name.clone() },
    ));
    let t = Instant::now();
    let (status, message, attempts) = if dry_run {
        (
            StepStatus::Simulated,
            Some(format!(
                "simulation : {}",
                substitute(&s.kind.describe(), vars)
            )),
            0,
        )
    } else {
        let mut attempts = 0;
        let mut last_err = None;
        let mut ok_msg = None;
        while attempts <= s.retries {
            attempts += 1;
            let fut = execute(&s.kind, vars, handler, sink, cancel);
            let res = match s.timeout_secs {
                Some(t) => tokio::time::timeout(Duration::from_secs(t), fut)
                    .await
                    .unwrap_or_else(|_| {
                        Err(DevPilotError::Timeout {
                            command: name.clone(),
                            seconds: t,
                        })
                    }),
                None => fut.await,
            };
            match res {
                Ok(m) => {
                    ok_msg = Some(m);
                    break;
                }
                Err(DevPilotError::Cancelled) => {
                    last_err = Some(DevPilotError::Cancelled);
                    break;
                }
                Err(e) => {
                    last_err = Some(e);
                    if attempts <= s.retries {
                        sink.emit(Event::new(
                            run_id,
                            "workflow",
                            EventKind::Warning {
                                message: format!(
                                    "{name} : nouvelle tentative ({attempts}/{})",
                                    s.retries
                                ),
                            },
                        ));
                        tokio::time::sleep(Duration::from_secs(s.retry_delay_secs.unwrap_or(2)))
                            .await;
                    }
                }
            }
        }
        match (ok_msg, last_err) {
            (Some(m), _) => (StepStatus::Ok, Some(m), attempts),
            (None, Some(DevPilotError::Cancelled)) => {
                (StepStatus::Cancelled, Some("annulée".into()), attempts)
            }
            (None, Some(e)) => (StepStatus::Failed, Some(e.to_string()), attempts),
            (None, None) => (StepStatus::Failed, None, attempts),
        }
    };
    let st = match status {
        StepStatus::Ok => "ok",
        StepStatus::Failed => "failed",
        StepStatus::Skipped => "skipped",
        StepStatus::Simulated => "simulated",
        StepStatus::Cancelled => "cancelled",
    };
    sink.emit(Event::new(
        run_id,
        "workflow",
        EventKind::StepFinished {
            step: name.clone(),
            status: st.into(),
            message: message.clone(),
        },
    ));
    StepResult {
        id: s.id.clone(),
        name,
        status,
        message,
        attempts,
        duration_ms: t.elapsed().as_millis(),
    }
}

async fn execute(
    kind: &StepKind,
    vars: &BTreeMap<String, String>,
    handler: &dyn ActionHandler,
    sink: &dyn EventSink,
    cancel: &CancellationToken,
) -> Result<String> {
    let sub = |s: &str| substitute(s, vars);
    match kind {
        StepKind::Command {
            program,
            args,
            cwd,
            env,
        } => {
            let env = match env.as_deref() {
                None | Some("windows") => devpilot_core::ExecEnvironment::Windows,
                Some(e) if e.starts_with("wsl") => devpilot_core::ExecEnvironment::Wsl {
                    distribution: e.strip_prefix("wsl:").map(String::from),
                },
                Some(other) => {
                    return Err(DevPilotError::InvalidConfig(format!(
                        "environnement inconnu : {other}"
                    )))
                }
            };
            let mut spec = CommandSpec::new(sub(program)).args(args.iter().map(|a| sub(a)));
            if let Some(c) = cwd {
                spec = spec.cwd(sub(c));
            }
            let out = executor_for(&env)
                .run(&spec, sink, cancel)
                .await?
                .into_result()?;
            Ok(format!("terminé en {} ms", out.duration_ms))
        }
        StepKind::Http { url, expect_status } => check_http(&sub(url), *expect_status).await,
        StepKind::Tcp { address } => check_tcp(&sub(address)).await,
        StepKind::Wait { seconds } => {
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(*seconds)) => Ok(format!("{seconds}s écoulées")),
                _ = cancel.cancelled() => Err(DevPilotError::Cancelled),
            }
        }
        StepKind::Notify { message } => {
            handler.notify(&sub(message));
            Ok("notification envoyée".into())
        }
        StepKind::OpenUrl { url } => {
            let u = sub(url);
            if !(u.starts_with("http://") || u.starts_with("https://")) {
                return Err(DevPilotError::Forbidden(format!("URL non autorisée : {u}")));
            }
            open_target(&u)?;
            Ok(format!("{u} ouverte"))
        }
        StepKind::OpenPath { path } => {
            open_target(&sub(path))?;
            Ok("ouvert".into())
        }
        StepKind::Action {
            action,
            project,
            params,
        } => {
            let params: BTreeMap<String, String> =
                params.iter().map(|(k, v)| (k.clone(), sub(v))).collect();
            handler
                .run_action(action, project.as_deref(), &params, sink, cancel)
                .await
        }
    }
}

/// Vérification HTTP unique. TLS vérifié (certificats système).
pub async fn check_http(url: &str, expect: Option<u16>) -> Result<String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| DevPilotError::Network(e.to_string()))?;
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| DevPilotError::Network(format!("{url} : {e}")))?;
    let code = resp.status().as_u16();
    let ok = match expect {
        Some(e) => code == e,
        None => code < 400,
    };
    if ok {
        Ok(format!("{url} → {code}"))
    } else {
        Err(DevPilotError::Network(format!("{url} a répondu {code}")))
    }
}

pub async fn check_tcp(address: &str) -> Result<String> {
    match tokio::time::timeout(
        Duration::from_secs(5),
        tokio::net::TcpStream::connect(address),
    )
    .await
    {
        Ok(Ok(_)) => Ok(format!("{address} joignable")),
        Ok(Err(e)) => Err(DevPilotError::Network(format!("{address} : {e}"))),
        Err(_) => Err(DevPilotError::Network(format!("{address} : délai dépassé"))),
    }
}

/// Attend qu'une URL réponde (health check), jusqu'à `timeout`.
pub async fn wait_http(url: &str, timeout: Duration, cancel: &CancellationToken) -> Result<String> {
    let deadline = Instant::now() + timeout;
    loop {
        match check_http(url, None).await {
            Ok(m) => return Ok(m),
            Err(e) if Instant::now() >= deadline => return Err(e),
            Err(_) => {}
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(2)) => {}
            _ = cancel.cancelled() => return Err(DevPilotError::Cancelled),
        }
    }
}

/// Ouvre une URL, un dossier ou un fichier avec l'application associée.
pub fn open_target(target: &str) -> Result<()> {
    if target.starts_with('-') {
        return Err(DevPilotError::Forbidden("cible invalide".into()));
    }
    #[cfg(windows)]
    {
        devpilot_executor::spawn_detached(std::process::Command::new("explorer.exe").arg(target))?;
    }
    #[cfg(not(windows))]
    {
        devpilot_executor::spawn_detached(std::process::Command::new("xdg-open").arg(target))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use devpilot_core::NullSink;
    use std::sync::Mutex;

    struct Recorder(Mutex<Vec<String>>);
    #[async_trait]
    impl ActionHandler for Recorder {
        async fn run_action(
            &self,
            action: &str,
            project: Option<&str>,
            params: &BTreeMap<String, String>,
            _: &dyn EventSink,
            _: &CancellationToken,
        ) -> Result<String> {
            self.0.lock().unwrap().push(format!(
                "{action}:{}:{}",
                project.unwrap_or("-"),
                params.get("x").cloned().unwrap_or_default()
            ));
            if action == "fail" {
                return Err(DevPilotError::Other("échec voulu".into()));
            }
            Ok("ok".into())
        }
    }

    const WF: &str = r#"
name = "morning"
[variables]
projet = "shop"

[[step]]
id = "a"
type = "action"
action = "docker.up"
project = "shop"
params = { x = "${projet}" }

[[step]]
id = "b"
type = "action"
action = "fail"
continue_on_error = true
retries = 1
retry_delay_secs = 0

[[step]]
id = "c"
type = "action"
action = "after"
if = "step:b:failed"

[[step]]
id = "d"
type = "action"
action = "never"
if = "var:debug"
"#;

    #[tokio::test]
    async fn runs_sequence_with_conditions_and_retries() {
        let wf = Workflow::from_toml(WF).unwrap();
        let rec = Recorder(Mutex::new(vec![]));
        let r = run(
            &wf,
            &rec,
            &NullSink,
            &CancellationToken::new(),
            false,
            &BTreeMap::new(),
        )
        .await
        .unwrap();
        assert!(r.success);
        let calls = rec.0.lock().unwrap().clone();
        assert_eq!(
            calls,
            ["docker.up:shop:shop", "fail:-:", "fail:-:", "after:-:"]
        );
        assert_eq!(r.steps[1].attempts, 2);
        assert_eq!(r.steps[3].status, StepStatus::Skipped);
    }

    #[tokio::test]
    async fn dry_run_executes_nothing() {
        let wf = Workflow::from_toml(WF).unwrap();
        let rec = Recorder(Mutex::new(vec![]));
        let r = run(
            &wf,
            &rec,
            &NullSink,
            &CancellationToken::new(),
            true,
            &BTreeMap::new(),
        )
        .await
        .unwrap();
        assert!(rec.0.lock().unwrap().is_empty());
        assert!(r
            .steps
            .iter()
            .take(2)
            .all(|s| s.status == StepStatus::Simulated));
    }

    #[tokio::test]
    async fn failure_stops_workflow() {
        let wf = Workflow::from_toml("name='x'\n[[step]]\nid='a'\ntype='action'\naction='fail'\n[[step]]\nid='b'\ntype='action'\naction='ok'\n").unwrap();
        let rec = Recorder(Mutex::new(vec![]));
        let r = run(
            &wf,
            &rec,
            &NullSink,
            &CancellationToken::new(),
            false,
            &BTreeMap::new(),
        )
        .await
        .unwrap();
        assert!(!r.success);
        assert_eq!(r.steps[1].status, StepStatus::Skipped);
    }

    #[tokio::test]
    async fn parallel_steps_run_concurrently() {
        let wf = Workflow::from_toml("name='p'\n[[step]]\nid='a'\ntype='wait'\nseconds=1\n[[step]]\nid='b'\ntype='wait'\nseconds=1\nparallel=true\n").unwrap();
        let t = Instant::now();
        let r = run(
            &wf,
            &NoActions,
            &NullSink,
            &CancellationToken::new(),
            false,
            &BTreeMap::new(),
        )
        .await
        .unwrap();
        assert!(r.success);
        assert!(
            t.elapsed() < Duration::from_millis(1800),
            "{:?}",
            t.elapsed()
        );
    }

    #[test]
    fn rejects_cycles_and_unknown_deps() {
        let cyc = "name='c'\n[[step]]\nid='a'\ntype='wait'\nseconds=0\nparallel=true\ndepends_on=['b']\n[[step]]\nid='b'\ntype='wait'\nseconds=0\nparallel=true\ndepends_on=['a']\n";
        assert!(Workflow::from_toml(cyc).is_err());
        let unk = "name='c'\n[[step]]\nid='a'\ntype='wait'\nseconds=0\ndepends_on=['z']\n";
        assert!(Workflow::from_toml(unk).is_err());
    }

    #[tokio::test]
    async fn tcp_check() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap().to_string();
        assert!(check_tcp(&addr).await.is_ok());
        drop(l);
        assert!(check_tcp("127.0.0.1:1").await.is_err());
    }
}
