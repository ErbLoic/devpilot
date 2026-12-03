//! Centre de contrôle Docker.
//!
//! Choix technique : DevPilot pilote Docker via la **CLI `docker`** de
//! l'environnement du projet (Windows ou WSL) plutôt que via l'API (Bollard).
//! Cela respecte automatiquement les contextes Docker, l'authentification aux
//! registres, Docker Compose v2 et l'intégration WSL de Docker Desktop, sans
//! dépendre d'un socket particulier.
//!
//! Garde-fous : aucune suppression sans confirmation, aucun nettoyage global
//! automatique, aucun volume supprimé implicitement.

use devpilot_core::{DevPilotError, NullSink, Result};
use devpilot_executor::{CancellationToken, CommandExecutor, CommandOutput, CommandSpec};
use devpilot_security::{require_confirmation, Risk};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;

pub mod compose;
pub use compose::Compose;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DockerStatus {
    pub cli_installed: bool,
    pub cli_version: Option<String>,
    pub daemon_running: bool,
    pub server_version: Option<String>,
    pub server_os: Option<String>,
    pub compose_version: Option<String>,
    pub context: Option<String>,
    pub desktop_installed: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Container {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    pub health: Option<String>,
    pub ports: String,
    pub networks: String,
    pub running_for: String,
    pub compose_project: Option<String>,
    pub compose_service: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContainerStats {
    pub id: String,
    pub name: String,
    pub cpu_percent: f64,
    pub mem_usage: String,
    pub mem_percent: f64,
    pub net_io: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Image {
    pub id: String,
    pub repository: String,
    pub tag: String,
    pub size: String,
    pub created_since: String,
    pub dangling: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Volume {
    pub name: String,
    pub driver: String,
    pub compose_project: Option<String>,
    pub in_use: bool,
    /// Heuristique : nom ou projet évoquant une base de données.
    pub may_contain_database: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Network {
    pub id: String,
    pub name: String,
    pub driver: String,
    pub scope: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DockerContext {
    pub name: String,
    pub current: bool,
    pub endpoint: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskUsage {
    pub kind: String,
    pub total: String,
    pub active: String,
    pub size: String,
    pub reclaimable: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ContainerAction {
    Start,
    Stop,
    Restart,
    Pause,
    Unpause,
}

impl ContainerAction {
    pub fn verb(self) -> &'static str {
        match self {
            ContainerAction::Start => "start",
            ContainerAction::Stop => "stop",
            ContainerAction::Restart => "restart",
            ContainerAction::Pause => "pause",
            ContainerAction::Unpause => "unpause",
        }
    }
}

/// Client Docker pour un environnement et un contexte donnés.
#[derive(Clone)]
pub struct Docker {
    exec: Arc<dyn CommandExecutor>,
    context: Option<String>,
    timeout: Duration,
}

impl Docker {
    pub fn new(exec: Arc<dyn CommandExecutor>, context: Option<String>) -> Self {
        Self {
            exec,
            context,
            timeout: Duration::from_secs(60),
        }
    }

    pub fn executor(&self) -> &Arc<dyn CommandExecutor> {
        &self.exec
    }

    pub fn with_timeout(mut self, t: Duration) -> Self {
        self.timeout = t;
        self
    }

    /// Préfixe commun : `docker [--context X]`.
    pub(crate) fn spec<I, S>(&self, args: I) -> CommandSpec
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let mut s = CommandSpec::new("docker").timeout(self.timeout);
        if let Some(c) = &self.context {
            s = s.args(["--context", c.as_str()]);
        }
        s.args(args)
    }

    pub(crate) async fn run(&self, spec: CommandSpec) -> Result<CommandOutput> {
        self.exec
            .run(&spec, &NullSink, &CancellationToken::new())
            .await
    }

    async fn run_ok(&self, spec: CommandSpec) -> Result<CommandOutput> {
        let out = self.run(spec).await?;
        if !out.success() && is_daemon_down(&out.stderr) {
            return Err(DevPilotError::DockerUnavailable(first_line(&out.stderr)));
        }
        out.into_result()
    }

    async fn json_lines<T: for<'de> Deserialize<'de>>(&self, args: &[&str]) -> Result<Vec<T>> {
        let out = self.run_ok(self.spec(args.iter().copied())).await?;
        Ok(parse_json_lines(&out.stdout))
    }

    pub async fn status(&self) -> DockerStatus {
        let mut st = DockerStatus {
            desktop_installed: desktop_executable().is_some(),
            context: self.context.clone(),
            ..Default::default()
        };
        if self.exec.which("docker").await.is_none() {
            st.error = Some(format!(
                "CLI Docker introuvable dans {}",
                self.exec.environment()
            ));
            return st;
        }
        st.cli_installed = true;
        match self
            .run(
                self.spec(["version", "--format", "{{json .}}"])
                    .timeout(Duration::from_secs(20)),
            )
            .await
        {
            Ok(out) => {
                let v: serde_json::Value = out
                    .stdout
                    .lines()
                    .find_map(|l| serde_json::from_str(l).ok())
                    .unwrap_or_default();
                st.cli_version = v
                    .pointer("/Client/Version")
                    .and_then(|x| x.as_str())
                    .map(String::from);
                st.server_version = v
                    .pointer("/Server/Version")
                    .and_then(|x| x.as_str())
                    .map(String::from);
                st.server_os = v
                    .pointer("/Server/Os")
                    .and_then(|x| x.as_str())
                    .map(String::from);
                if st.context.is_none() {
                    st.context = v
                        .pointer("/Client/Context")
                        .and_then(|x| x.as_str())
                        .map(String::from);
                }
                st.daemon_running = st.server_version.is_some();
                if !st.daemon_running {
                    st.error = Some(first_line(&out.stderr));
                }
            }
            Err(e) => st.error = Some(e.to_string()),
        }
        if let Ok(out) = self.run(self.spec(["compose", "version", "--short"])).await {
            if out.success() {
                st.compose_version = Some(out.stdout.trim().to_string());
            }
        }
        st
    }

    pub async fn contexts(&self) -> Result<Vec<DockerContext>> {
        let raw: Vec<serde_json::Value> = self
            .json_lines(&["context", "ls", "--format", "{{json .}}"])
            .await?;
        Ok(raw
            .into_iter()
            .map(|v| DockerContext {
                name: s(&v, "Name"),
                current: v.get("Current").and_then(|c| c.as_bool()).unwrap_or(false),
                endpoint: s(&v, "DockerEndpoint"),
                description: s(&v, "Description"),
            })
            .collect())
    }

    pub async fn containers(&self, all: bool) -> Result<Vec<Container>> {
        let mut args = vec!["ps", "--no-trunc", "--format", "{{json .}}"];
        if all {
            args.insert(1, "--all");
        }
        let raw: Vec<serde_json::Value> = self.json_lines(&args).await?;
        Ok(raw.into_iter().map(container_from_json).collect())
    }

    pub async fn stats(&self) -> Result<Vec<ContainerStats>> {
        let raw: Vec<serde_json::Value> = self
            .json_lines(&["stats", "--no-stream", "--format", "{{json .}}"])
            .await?;
        Ok(raw
            .into_iter()
            .map(|v| ContainerStats {
                id: s(&v, "ID"),
                name: s(&v, "Name"),
                cpu_percent: pct(&s(&v, "CPUPerc")),
                mem_usage: s(&v, "MemUsage"),
                mem_percent: pct(&s(&v, "MemPerc")),
                net_io: s(&v, "NetIO"),
            })
            .collect())
    }

    pub async fn container_action(&self, id: &str, action: ContainerAction) -> Result<()> {
        validate_ref(id)?;
        self.run_ok(self.spec([action.verb(), id]))
            .await
            .map(|_| ())
    }

    pub async fn remove_container(&self, id: &str, confirmed: bool) -> Result<()> {
        validate_ref(id)?;
        require_confirmation(
            Risk::Sensitive,
            confirmed,
            &format!("supprimer le conteneur {id}"),
        )?;
        self.run_ok(self.spec(["rm", id])).await.map(|_| ())
    }

    pub async fn inspect(&self, kind: &str, id: &str) -> Result<serde_json::Value> {
        validate_ref(id)?;
        if !["container", "image", "volume", "network"].contains(&kind) {
            return Err(DevPilotError::Forbidden(format!(
                "type d'objet inconnu : {kind}"
            )));
        }
        let out = self.run_ok(self.spec([kind, "inspect", id])).await?;
        let v: serde_json::Value = serde_json::from_str(&out.stdout)?;
        Ok(v.as_array().and_then(|a| a.first().cloned()).unwrap_or(v))
    }

    pub async fn logs(&self, id: &str, tail: usize) -> Result<String> {
        validate_ref(id)?;
        let out = self
            .run_ok(self.spec(["logs", "--tail", &tail.to_string(), "--timestamps", id]))
            .await?;
        // docker logs écrit les flux du conteneur sur stdout ET stderr.
        Ok(format!("{}{}", out.stdout, out.stderr))
    }

    /// Commande pour suivre les logs en continu (lancée via le gestionnaire de processus).
    pub fn follow_logs_spec(&self, id: &str, tail: usize) -> Result<CommandSpec> {
        validate_ref(id)?;
        Ok(self
            .spec(["logs", "--follow", "--tail", &tail.to_string(), id])
            .timeout(Duration::from_secs(u64::MAX / 4)))
    }

    pub async fn images(&self) -> Result<Vec<Image>> {
        let raw: Vec<serde_json::Value> = self
            .json_lines(&["images", "--format", "{{json .}}"])
            .await?;
        Ok(raw
            .into_iter()
            .map(|v| {
                let repository = s(&v, "Repository");
                let tag = s(&v, "Tag");
                Image {
                    id: s(&v, "ID"),
                    dangling: repository == "<none>" || tag == "<none>",
                    repository,
                    tag,
                    size: s(&v, "Size"),
                    created_since: s(&v, "CreatedSince"),
                }
            })
            .collect())
    }

    pub async fn pull(&self, image: &str) -> Result<CommandOutput> {
        validate_ref(image)?;
        self.run_ok(
            self.spec(["pull", image])
                .timeout(Duration::from_secs(1800)),
        )
        .await
    }

    pub async fn remove_image(&self, id: &str, confirmed: bool) -> Result<()> {
        validate_ref(id)?;
        require_confirmation(
            Risk::Sensitive,
            confirmed,
            &format!("supprimer l'image {id}"),
        )?;
        // Sans --force : Docker refuse si un conteneur l'utilise.
        self.run_ok(self.spec(["image", "rm", id]))
            .await
            .map(|_| ())
    }

    pub async fn volumes(&self) -> Result<Vec<Volume>> {
        let raw: Vec<serde_json::Value> = self
            .json_lines(&["volume", "ls", "--format", "{{json .}}"])
            .await?;
        let used: Vec<String> = self
            .run_ok(self.spec(["ps", "-a", "--format", "{{.Mounts}}", "--no-trunc"]))
            .await
            .map(|o| {
                o.stdout
                    .split([',', '\n'])
                    .map(|s| s.trim().to_string())
                    .collect()
            })
            .unwrap_or_default();
        Ok(raw
            .into_iter()
            .map(|v| {
                let name = s(&v, "Name");
                let labels = s(&v, "Labels");
                let compose_project = label(&labels, "com.docker.compose.project");
                Volume {
                    in_use: used.iter().any(|u| u == &name),
                    may_contain_database: looks_like_database(&name),
                    driver: s(&v, "Driver"),
                    compose_project,
                    name,
                }
            })
            .collect())
    }

    /// Suppression d'un volume : confirmation renforcée (le nom doit être retapé
    /// à l'identique par l'utilisateur, `typed_name`).
    pub async fn remove_volume(&self, name: &str, typed_name: Option<&str>) -> Result<()> {
        validate_ref(name)?;
        if typed_name != Some(name) {
            return Err(DevPilotError::ConfirmationRequired(format!(
                "suppression définitive du volume `{name}` : retapez son nom pour confirmer"
            )));
        }
        self.run_ok(self.spec(["volume", "rm", name]))
            .await
            .map(|_| ())
    }

    pub async fn networks(&self) -> Result<Vec<Network>> {
        let raw: Vec<serde_json::Value> = self
            .json_lines(&["network", "ls", "--format", "{{json .}}"])
            .await?;
        Ok(raw
            .into_iter()
            .map(|v| Network {
                id: s(&v, "ID"),
                name: s(&v, "Name"),
                driver: s(&v, "Driver"),
                scope: s(&v, "Scope"),
            })
            .collect())
    }

    pub async fn create_network(&self, name: &str) -> Result<()> {
        validate_ref(name)?;
        self.run_ok(self.spec(["network", "create", name]))
            .await
            .map(|_| ())
    }

    pub async fn remove_network(&self, name: &str, confirmed: bool) -> Result<()> {
        validate_ref(name)?;
        if ["bridge", "host", "none"].contains(&name) {
            return Err(DevPilotError::Forbidden("réseau système Docker".into()));
        }
        require_confirmation(
            Risk::Sensitive,
            confirmed,
            &format!("supprimer le réseau {name}"),
        )?;
        self.run_ok(self.spec(["network", "rm", name]))
            .await
            .map(|_| ())
    }

    /// Simulation de nettoyage : espace récupérable par catégorie. Ne supprime rien.
    pub async fn disk_usage(&self) -> Result<Vec<DiskUsage>> {
        let raw: Vec<serde_json::Value> = self
            .json_lines(&["system", "df", "--format", "{{json .}}"])
            .await?;
        Ok(raw
            .into_iter()
            .map(|v| DiskUsage {
                kind: s(&v, "Type"),
                total: s(&v, "TotalCount"),
                active: s(&v, "Active"),
                size: s(&v, "Size"),
                reclaimable: s(&v, "Reclaimable"),
            })
            .collect())
    }

    /// Nettoyage ciblé et confirmé. Les volumes ne sont **jamais** inclus.
    pub async fn prune(&self, targets: &[PruneTarget], confirmed: bool) -> Result<Vec<String>> {
        require_confirmation(Risk::Destructive, confirmed, "nettoyage Docker")?;
        let mut out = Vec::new();
        for t in targets {
            let args: &[&str] = match t {
                PruneTarget::StoppedContainers => &["container", "prune", "--force"],
                PruneTarget::DanglingImages => &["image", "prune", "--force"],
                PruneTarget::BuildCache => &["builder", "prune", "--force"],
            };
            let o = self
                .run_ok(
                    self.spec(args.iter().copied())
                        .timeout(Duration::from_secs(900)),
                )
                .await?;
            out.push(o.stdout.trim().to_string());
        }
        Ok(out)
    }

    pub fn compose(
        &self,
        project_dir: &str,
        files: &[String],
        profiles: &[String],
        project_name: Option<&str>,
    ) -> Compose {
        Compose::new(self.clone(), project_dir, files, profiles, project_name)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PruneTarget {
    StoppedContainers,
    DanglingImages,
    BuildCache,
}

/// Chemin de Docker Desktop s'il est installé.
pub fn desktop_executable() -> Option<std::path::PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    let base = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into());
    let p = std::path::Path::new(&base).join(r"Docker\Docker\Docker Desktop.exe");
    p.exists().then_some(p)
}

/// Lance Docker Desktop (action utilisateur explicite ou Workday autorisé).
pub fn start_desktop() -> Result<()> {
    let exe = desktop_executable().ok_or_else(|| {
        DevPilotError::DockerUnavailable("Docker Desktop n'est pas installé".into())
    })?;
    devpilot_executor::spawn_detached(&mut std::process::Command::new(exe))?;
    Ok(())
}

/// Attend que le daemon réponde, jusqu'à `timeout`.
pub async fn wait_until_ready(docker: &Docker, timeout: Duration) -> Result<DockerStatus> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let st = docker.status().await;
        if st.daemon_running {
            return Ok(st);
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(DevPilotError::DockerUnavailable(
                st.error.unwrap_or_else(|| "le daemon ne répond pas".into()),
            ));
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
}

pub(crate) fn parse_json_lines<T: for<'de> Deserialize<'de>>(text: &str) -> Vec<T> {
    let t = text.trim();
    // Certaines commandes (compose ps récent) renvoient un tableau JSON.
    if t.starts_with('[') {
        return serde_json::from_str(t).unwrap_or_default();
    }
    t.lines()
        .filter_map(|l| serde_json::from_str(l.trim()).ok())
        .collect()
}

fn s(v: &serde_json::Value, k: &str) -> String {
    match v.get(k) {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}

fn pct(s: &str) -> f64 {
    s.trim_end_matches('%').trim().parse().unwrap_or(0.0)
}

fn label(labels: &str, key: &str) -> Option<String> {
    labels
        .split(',')
        .filter_map(|kv| kv.split_once('='))
        .find(|(k, _)| *k == key)
        .map(|(_, v)| v.to_string())
}

fn container_from_json(v: serde_json::Value) -> Container {
    let status = s(&v, "Status");
    let labels = s(&v, "Labels");
    let health = if status.contains("(healthy)") {
        Some("healthy".into())
    } else if status.contains("(unhealthy)") {
        Some("unhealthy".into())
    } else if status.contains("(health: starting)") {
        Some("starting".into())
    } else {
        None
    };
    Container {
        id: s(&v, "ID").chars().take(12).collect(),
        name: s(&v, "Names"),
        image: s(&v, "Image"),
        state: s(&v, "State"),
        health,
        status,
        ports: s(&v, "Ports"),
        networks: s(&v, "Networks"),
        running_for: s(&v, "RunningFor"),
        compose_project: label(&labels, "com.docker.compose.project"),
        compose_service: label(&labels, "com.docker.compose.service"),
    }
}

pub(crate) fn looks_like_database(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    [
        "db", "database", "mysql", "mariadb", "postgres", "pgdata", "mongo", "redis", "data",
        "sql", "elastic",
    ]
    .iter()
    .any(|k| n.contains(k))
}

/// Refuse les références pouvant être interprétées comme des options.
pub(crate) fn validate_ref(r: &str) -> Result<()> {
    if r.is_empty()
        || r.starts_with('-')
        || r.len() > 512
        || r.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(DevPilotError::Forbidden(format!(
            "référence Docker invalide : `{r}`"
        )));
    }
    Ok(())
}

fn is_daemon_down(stderr: &str) -> bool {
    let e = stderr.to_ascii_lowercase();
    e.contains("cannot connect to the docker daemon")
        || e.contains("error during connect")
        || e.contains("is the docker daemon running")
        || e.contains("dockerdesktoplinuxengine")
}

fn first_line(s: &str) -> String {
    s.lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_container_json() {
        let line = r#"{"Command":"\"docker-php\"","CreatedAt":"2026-12-01","ID":"0123456789abcdef","Image":"app-php","Labels":"com.docker.compose.project=shop,com.docker.compose.service=php","Names":"shop-php-1","Networks":"shop_default","Ports":"0.0.0.0:8000->80/tcp","RunningFor":"2 hours ago","State":"running","Status":"Up 2 hours (healthy)"}"#;
        let v: Vec<serde_json::Value> = parse_json_lines(line);
        let c = container_from_json(v[0].clone());
        assert_eq!(c.id, "0123456789ab");
        assert_eq!(c.health.as_deref(), Some("healthy"));
        assert_eq!(c.compose_project.as_deref(), Some("shop"));
        assert_eq!(c.compose_service.as_deref(), Some("php"));
    }

    #[test]
    fn refs_are_validated() {
        assert!(validate_ref("shop-php-1").is_ok());
        assert!(validate_ref("--privileged").is_err());
        assert!(validate_ref("a b").is_err());
    }

    #[test]
    fn database_volume_heuristic() {
        assert!(looks_like_database("shop_db-data"));
        assert!(looks_like_database("pgdata"));
        assert!(!looks_like_database("node_modules_cache"));
    }

    #[tokio::test]
    async fn volume_removal_requires_typed_name() {
        let d = Docker::new(
            Arc::new(devpilot_executor::WindowsExecutor::default()),
            None,
        );
        let err = d.remove_volume("shop_db", Some("shop")).await.unwrap_err();
        assert!(matches!(err, DevPilotError::ConfirmationRequired(_)));
        let err = d
            .prune(&[PruneTarget::BuildCache], false)
            .await
            .unwrap_err();
        assert!(matches!(err, DevPilotError::ConfirmationRequired(_)));
    }
}
