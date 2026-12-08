//! Démarrage / arrêt d'un projet.

use crate::Engine;
use chrono::Utc;
use devpilot_config::{Execution, ProjectConfig};
use devpilot_core::{DevPilotError, Event, EventKind, Result};
use devpilot_executor::{executor_for, CancellationToken, CommandSpec, ProcessState};
use devpilot_security::{require_confirmation, Risk};
use devpilot_storage::ProcessRecord;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StartOptions {
    pub dry_run: bool,
    /// Démarrer les processus longs (workers, serveur front, commandes en arrière-plan).
    /// La GUI les garde en vie ; la CLI uniquement en mode `--attach`.
    pub processes: bool,
    /// Restreindre les services Compose (sinon ceux de la configuration).
    pub services: Option<Vec<String>>,
    pub build: bool,
    /// Ne pas attendre les health checks.
    pub skip_health: bool,
    /// Étapes à ignorer (par nom), par exemple après un échec.
    #[serde(default)]
    pub skip: Vec<String>,
}

/// Correction proposée pour une étape en échec.
///
/// `action` : `retry` (relancer le démarrage), `skip` (relancer en ignorant
/// l'étape `arg`), `open_url` (page d'aide `arg`) ou `run` (correction
/// connue `arg`, voir [`Engine::run_quick_fix`]).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct QuickFix {
    pub label: String,
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arg: Option<String>,
}

impl QuickFix {
    fn new(label: &str, action: &str, arg: Option<&str>) -> Self {
        Self {
            label: label.into(),
            action: action.into(),
            arg: arg.map(String::from),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepLog {
    pub step: String,
    pub status: String,
    pub message: String,
    /// Fin de la sortie de la commande (masquée), pour comprendre un échec.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    /// Explication en clair de la cause probable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fixes: Vec<QuickFix>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LifecycleReport {
    pub project: String,
    pub action: String,
    pub dry_run: bool,
    pub success: bool,
    pub steps: Vec<StepLog>,
}

#[derive(Default)]
struct Extra {
    output: Option<String>,
    duration_ms: Option<u64>,
    hint: Option<String>,
    fixes: Vec<QuickFix>,
}

struct Rep {
    r: LifecycleReport,
    /// Une étape bloquante a échoué : les suivantes ne sont pas lancées.
    blocked: bool,
}

impl Rep {
    fn new(project: &str, action: &str, dry_run: bool) -> Self {
        Self {
            r: LifecycleReport {
                project: project.into(),
                action: action.into(),
                dry_run,
                success: true,
                steps: vec![],
            },
            blocked: false,
        }
    }

    fn push(&mut self, e: &Engine, step: &str, status: &str, message: impl Into<String>) {
        self.push_ex(e, step, status, message, Extra::default());
    }

    fn push_ex(
        &mut self,
        e: &Engine,
        step: &str,
        status: &str,
        message: impl Into<String>,
        x: Extra,
    ) {
        let message = message.into();
        if status == "error" {
            self.r.success = false;
            self.blocked = true;
        }
        e.sink().emit(Event::new(
            &self.r.project,
            "lifecycle",
            EventKind::StepFinished {
                step: step.into(),
                status: status.into(),
                message: Some(message.clone()),
            },
        ));
        self.r.steps.push(StepLog {
            step: step.into(),
            status: status.into(),
            message,
            output: x.output,
            duration_ms: x.duration_ms,
            hint: x.hint,
            fixes: x.fixes,
        });
    }

    /// Étape à ne pas lancer : ignorée à la demande, ou bloquée par un échec précédent.
    fn not_run(&mut self, e: &Engine, step: &str, opts: &StartOptions) -> bool {
        if self.blocked {
            self.push(
                e,
                step,
                "skipped",
                "non lancée : une étape précédente a échoué",
            );
            return true;
        }
        if opts.skip.iter().any(|s| s == step) {
            self.push(e, step, "skipped", "ignorée à votre demande");
            return true;
        }
        false
    }
}

/// Dernières lignes utiles de la sortie d'une commande, secrets masqués.
fn output_tail(stdout: &str, stderr: &str) -> Option<String> {
    let text = format!("{}\n{}", stdout.trim_end(), stderr.trim_end());
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    if lines.is_empty() {
        return None;
    }
    let start = lines.len().saturating_sub(40);
    Some(devpilot_security::redact(&lines[start..].join("\n")))
}

fn ms(t: Instant) -> Option<u64> {
    Some(t.elapsed().as_millis() as u64)
}

/// Page d'installation des outils courants.
fn install_url(program: &str) -> Option<&'static str> {
    let p = program.to_ascii_lowercase();
    let p = p
        .trim_end_matches(".exe")
        .trim_end_matches(".cmd")
        .trim_end_matches(".bat");
    Some(match p {
        "composer" => "https://getcomposer.org/download/",
        "symfony" => "https://symfony.com/download",
        "php" => "https://windows.php.net/download/",
        "npm" | "node" | "npx" => "https://nodejs.org/fr/download",
        "yarn" => "https://yarnpkg.com/getting-started/install",
        "pnpm" => "https://pnpm.io/installation",
        "docker" => "https://docs.docker.com/desktop/setup/install/windows-install/",
        "git" => "https://git-scm.com/downloads/win",
        _ => return None,
    })
}

/// Cause probable et corrections proposées pour une étape en échec.
///
/// `program` : programme lancé ; `text` : message d'erreur et sortie ;
/// `skippable` : l'étape peut être ignorée pour relancer le reste.
pub fn diagnose(
    step: &str,
    program: &str,
    text: &str,
    skippable: bool,
) -> (Option<String>, Vec<QuickFix>) {
    let low = text.to_lowercase();
    let mut hint = None;
    let mut fixes = Vec::new();

    // Dans `cmd /c "a && b"`, le programme en cause est dans la sortie.
    let named = [
        "composer", "symfony", "php", "npm", "node", "yarn", "pnpm", "git", "docker",
    ]
    .into_iter()
    .find(|p| low.contains(&format!("'{p}'")) || low.contains(&format!("« {p} »")))
    .unwrap_or(program);

    if low.contains("n'est pas reconnu")
        || low.contains("is not recognized")
        || low.contains("introuvable")
        || low.contains("program not found")
        || low.contains("cannot find the file")
        || low.contains("os error 2")
    {
        hint = Some(format!(
            "« {named} » n'est pas installé, ou son dossier n'est pas dans le PATH. Installez-le puis relancez (ouvrez un nouveau terminal après l'installation)."
        ));
        if let Some(url) = install_url(named) {
            fixes.push(QuickFix::new(
                &format!("Installer {named}"),
                "open_url",
                Some(url),
            ));
        }
    } else if low.contains("security vulnerability")
        || low.contains("security advisories")
        || low.contains("advisories found")
    {
        hint = Some(
            "composer audit a trouvé des failles de sécurité dans vos dépendances. Mettez à jour les paquets listés dans la sortie (composer update <paquet>), puis relancez."
                .into(),
        );
    } else if low.contains("abandoned") {
        hint = Some(
            "composer audit signale un paquet abandonné. Remplacez-le si possible ; sinon, réglez \"audit\": {\"abandoned\": \"report\"} dans la section config de composer.json pour ne plus bloquer."
                .into(),
        );
    } else if low.contains("lock file is not up to date")
        || low.contains("not up to date with the latest changes in composer.json")
    {
        hint = Some("composer.lock ne correspond plus à composer.json.".into());
        fixes.push(QuickFix::new(
            "Mettre à jour composer.lock",
            "run",
            Some("composer_update_lock"),
        ));
    } else if low.contains("your php version") || low.contains("requires php") {
        hint = Some("La version de PHP installée ne correspond pas à celle demandée par le projet (composer.json).".into());
        fixes.push(QuickFix::new(
            "Télécharger PHP",
            "open_url",
            Some("https://windows.php.net/download/"),
        ));
    } else if low.contains("allowed memory size") {
        hint = Some("PHP manque de mémoire. Pour Composer, définissez la variable d'environnement COMPOSER_MEMORY_LIMIT=-1.".into());
    } else if low.contains("already in use")
        || low.contains("address already in use")
        || low.contains("port is already")
    {
        hint = Some("Le port est déjà utilisé, souvent par un serveur lancé précédemment.".into());
        if step.contains("symfony") || named == "symfony" || low.contains("symfony") {
            fixes.push(QuickFix::new(
                "Arrêter le serveur Symfony déjà lancé",
                "run",
                Some("symfony_server_stop"),
            ));
        }
    } else if low.contains("docker")
        && (low.contains("daemon") || low.contains("pipe") || low.contains("n'est pas démarré"))
    {
        hint = Some("Docker n'est pas démarré.".into());
        fixes.push(QuickFix::new(
            "Démarrer Docker Desktop",
            "run",
            Some("docker_start_desktop"),
        ));
    } else if low.contains("could not resolve host")
        || low.contains("connection timed out")
        || low.contains("ssl")
    {
        hint = Some("Problème réseau (VPN, proxy ou certificat) pendant le téléchargement.".into());
    }

    fixes.push(QuickFix::new("Relancer", "retry", None));
    if skippable {
        fixes.push(QuickFix::new(
            "Ignorer cette étape et relancer",
            "skip",
            Some(step),
        ));
    }
    (hint, fixes)
}

impl Engine {
    /// Correction connue, proposée après un échec (liste fermée : aucune commande libre).
    pub async fn run_quick_fix(&self, slug: &str, id: &str, confirmed: bool) -> Result<String> {
        let cfg = self.project(slug)?;
        let (program, args): (&str, Vec<&str>) = match id {
            "symfony_server_stop" => {
                let msg = self
                    .symfony_server_stop(&cfg, &CancellationToken::new())
                    .await?;
                return Ok(format!("Serveur Symfony {msg}"));
            }
            "composer_update_lock" => {
                require_confirmation(
                    Risk::Sensitive,
                    confirmed,
                    "mettre à jour composer.lock (composer update --lock)",
                )?;
                ("composer", vec!["update", "--lock", "--no-interaction"])
            }
            "docker_start_desktop" => {
                crate::docker::start_desktop()?;
                crate::docker::wait_until_ready(&self.docker_default(), Duration::from_secs(180))
                    .await?;
                return Ok("Docker est démarré".into());
            }
            _ => {
                return Err(DevPilotError::Forbidden(format!(
                    "correction inconnue : {id}"
                )))
            }
        };
        let exec = match program {
            "symfony" => cfg.symfony.execution,
            _ => Execution::Project,
        };
        let env = cfg
            .environment_for(exec)
            .unwrap_or_else(|| cfg.environment());
        let spec = CommandSpec::new(program)
            .args(args)
            .cwd(cfg.project.path.clone())
            .timeout(Duration::from_secs(600));
        let out = executor_for(&env)
            .run(&spec, self.sink().as_ref(), &CancellationToken::new())
            .await?;
        self.record(Some(slug), &out);
        let msg = output_tail(&out.stdout, &out.stderr).unwrap_or_default();
        if out.success() {
            Ok(msg)
        } else {
            Err(DevPilotError::Other(msg))
        }
    }

    pub async fn start_project(
        &self,
        slug: &str,
        opts: &StartOptions,
        cancel: &CancellationToken,
    ) -> Result<LifecycleReport> {
        let cfg = self.project(slug)?;
        let mut rep = Rep::new(slug, "start", opts.dry_run);
        let dry = opts.dry_run;

        // 1. Docker Compose
        if cfg.docker.enabled && !rep.not_run(self, "docker compose up", opts) {
            let services = opts
                .services
                .clone()
                .unwrap_or_else(|| cfg.docker.services.clone());
            let label = if services.is_empty() {
                "tous les services".to_string()
            } else {
                services.join(", ")
            };
            if dry {
                rep.push(self, "docker compose up", "simulated", label);
            } else {
                let t = Instant::now();
                let docker = self.docker_for(&cfg);
                let st = docker.status().await;
                if !st.daemon_running {
                    rep.push_ex(
                        self,
                        "docker compose up",
                        "error",
                        st.error
                            .unwrap_or_else(|| "Docker n'est pas démarré".into()),
                        Extra {
                            hint: Some("Docker n'est pas démarré.".into()),
                            fixes: vec![
                                QuickFix::new(
                                    "Démarrer Docker Desktop",
                                    "run",
                                    Some("docker_start_desktop"),
                                ),
                                QuickFix::new("Relancer", "retry", None),
                                QuickFix::new(
                                    "Ignorer cette étape et relancer",
                                    "skip",
                                    Some("docker compose up"),
                                ),
                            ],
                            duration_ms: ms(t),
                            ..Default::default()
                        },
                    );
                } else {
                    match self
                        .compose_for(&cfg)
                        .up(&services, opts.build, self.sink().as_ref(), cancel)
                        .await
                    {
                        Ok(out) => {
                            self.record(Some(slug), &out);
                            rep.push_ex(
                                self,
                                "docker compose up",
                                "ok",
                                label,
                                Extra {
                                    duration_ms: ms(t),
                                    ..Default::default()
                                },
                            );
                        }
                        Err(e) => {
                            let text = e.to_string();
                            let (hint, fixes) =
                                diagnose("docker compose up", "docker", &text, true);
                            rep.push_ex(
                                self,
                                "docker compose up",
                                "error",
                                text.lines().last().unwrap_or("échec").to_string(),
                                Extra {
                                    output: Some(devpilot_security::redact(&text)),
                                    duration_ms: ms(t),
                                    hint,
                                    fixes,
                                },
                            );
                        }
                    }
                }
            }
        }

        // 2. Commandes de préparation (composer install…), dans l'ordre, avant les serveurs.
        for c in cfg.commands.start.iter().filter(|c| !c.background) {
            if rep.not_run(self, &c.name, opts) {
                continue;
            }
            if !c.approved {
                rep.push_ex(self, &c.name, "skipped", "commande non approuvée", Extra {
                    hint: Some("Ajoutez approved = true à cette commande dans la configuration du projet pour l'autoriser.".into()),
                    ..Default::default()
                });
                continue;
            }
            let display = devpilot_executor::display_command(&c.program, &c.args);
            if dry {
                rep.push(self, &c.name, "simulated", display);
                continue;
            }
            let t = Instant::now();
            let env = cfg
                .environment_for(c.execution)
                .unwrap_or_else(|| cfg.environment());
            let spec = CommandSpec::new(&c.program)
                .args(c.args.clone())
                .cwd(c.cwd.clone().unwrap_or_else(|| cfg.project.path.clone()))
                .timeout(Duration::from_secs(600));
            let failed = if c.continue_on_error {
                "warning"
            } else {
                "error"
            };
            match executor_for(&env)
                .run(&spec, self.sink().as_ref(), cancel)
                .await
            {
                Ok(out) => {
                    self.record(Some(slug), &out);
                    let output = output_tail(&out.stdout, &out.stderr);
                    if out.success() {
                        rep.push_ex(
                            self,
                            &c.name,
                            "ok",
                            display,
                            Extra {
                                output,
                                duration_ms: ms(t),
                                ..Default::default()
                            },
                        );
                    } else {
                        let (hint, fixes) = diagnose(
                            &c.name,
                            &c.program,
                            &format!("{}\n{}", out.stdout, out.stderr),
                            true,
                        );
                        rep.push_ex(
                            self,
                            &c.name,
                            failed,
                            format!(
                                "{display} → code {}",
                                out.code.map(|c| c.to_string()).unwrap_or("?".into())
                            ),
                            Extra {
                                output,
                                duration_ms: ms(t),
                                hint,
                                fixes,
                            },
                        );
                    }
                }
                Err(e) => {
                    let text = e.to_string();
                    let (hint, fixes) = diagnose(&c.name, &c.program, &text, true);
                    rep.push_ex(
                        self,
                        &c.name,
                        failed,
                        text,
                        Extra {
                            duration_ms: ms(t),
                            hint,
                            fixes,
                            ..Default::default()
                        },
                    );
                }
            }
        }

        // 3. Serveur Symfony CLI (se détache lui-même avec -d)
        if cfg.symfony.enabled
            && cfg.symfony.use_symfony_server
            && !rep.not_run(self, "symfony server:start", opts)
        {
            if dry {
                rep.push(
                    self,
                    "symfony server:start",
                    "simulated",
                    if crate::symfony_server::uses_console(&cfg) {
                        "symfony server:start (console séparée)"
                    } else {
                        "symfony server:start -d"
                    },
                );
            } else if crate::symfony_server::uses_console(&cfg) {
                let t = Instant::now();
                match self.symfony_server_start_console(&cfg, cancel).await {
                    Ok((url, opened)) => rep.push_ex(
                        self,
                        "symfony server:start",
                        "ok",
                        if opened {
                            format!("démarré dans sa console · {url}")
                        } else {
                            format!("déjà démarré · {url}")
                        },
                        Extra {
                            duration_ms: ms(t),
                            ..Default::default()
                        },
                    ),
                    Err(e) => {
                        let text = e.to_string();
                        let (hint, fixes) =
                            diagnose("symfony server:start", "symfony", &text, true);
                        rep.push_ex(
                            self,
                            "symfony server:start",
                            "error",
                            text,
                            Extra {
                                duration_ms: ms(t),
                                hint,
                                fixes,
                                ..Default::default()
                            },
                        );
                    }
                }
            } else if let Some(env) = cfg.environment_for(cfg.symfony.execution) {
                let t = Instant::now();
                let ex = executor_for(&env);
                let spec = CommandSpec::new("symfony")
                    .args(["server:start", "-d"])
                    .cwd(cfg.project.path.clone())
                    .timeout(Duration::from_secs(120));
                match ex.run(&spec, self.sink().as_ref(), cancel).await {
                    Ok(out) if out.success() => {
                        self.record(Some(slug), &out);
                        rep.push_ex(
                            self,
                            "symfony server:start",
                            "ok",
                            "serveur démarré",
                            Extra {
                                output: output_tail(&out.stdout, &out.stderr),
                                duration_ms: ms(t),
                                ..Default::default()
                            },
                        );
                    }
                    Ok(out)
                        if out.stdout.contains("already running")
                            || out.stderr.contains("already running") =>
                    {
                        rep.push(self, "symfony server:start", "ok", "déjà démarré");
                    }
                    Ok(out) => {
                        let (hint, fixes) = diagnose(
                            "symfony server:start",
                            "symfony",
                            &format!("{}\n{}", out.stdout, out.stderr),
                            true,
                        );
                        rep.push_ex(
                            self,
                            "symfony server:start",
                            "error",
                            out.stderr
                                .lines()
                                .rev()
                                .find(|l| !l.trim().is_empty())
                                .unwrap_or("échec")
                                .trim()
                                .to_string(),
                            Extra {
                                output: output_tail(&out.stdout, &out.stderr),
                                duration_ms: ms(t),
                                hint,
                                fixes,
                            },
                        );
                    }
                    Err(e) => {
                        let text = e.to_string();
                        let (hint, fixes) =
                            diagnose("symfony server:start", "symfony", &text, true);
                        rep.push_ex(
                            self,
                            "symfony server:start",
                            "error",
                            text,
                            Extra {
                                duration_ms: ms(t),
                                hint,
                                fixes,
                                ..Default::default()
                            },
                        );
                    }
                }
            }
        }

        // 4. Processus longs
        let mut long: Vec<(String, String, CommandSpec, Execution)> = Vec::new();
        if cfg.messenger.enabled && !cfg.messenger.transports.is_empty() {
            if let Ok(sf) = self.symfony_for(&cfg) {
                if let Ok(spec) =
                    sf.messenger_worker_spec(&cfg.messenger.transports, cfg.messenger.time_limit)
                {
                    long.push(("messenger".into(), "php".into(), spec, Execution::Project));
                }
            }
        }
        if cfg.frontend.enabled {
            if let Some(script) = &cfg.frontend.script {
                let dir = frontend_dir(&cfg);
                let program = cfg.frontend.package_manager.program();
                let spec = devpilot_symfony::frontend_spec(&dir, program, script)?;
                long.push((
                    format!("front ({script})"),
                    program.to_string(),
                    spec,
                    cfg.frontend.execution,
                ));
            }
        }
        for c in cfg.commands.start.iter().filter(|c| c.background) {
            if c.approved {
                let mut spec = CommandSpec::new(&c.program).args(c.args.clone());
                spec = spec.cwd(c.cwd.clone().unwrap_or_else(|| cfg.project.path.clone()));
                long.push((c.name.clone(), c.program.clone(), spec, c.execution));
            } else if !rep.not_run(self, &c.name, opts) {
                rep.push_ex(self, &c.name, "skipped", "commande non approuvée", Extra {
                    hint: Some("Ajoutez approved = true à cette commande dans la configuration du projet pour l'autoriser.".into()),
                    ..Default::default()
                });
            }
        }
        for (name, program, spec, exec) in long {
            if rep.not_run(self, &name, opts) {
                continue;
            }
            if dry {
                rep.push(self, &name, "simulated", spec.display());
                continue;
            }
            if !opts.processes {
                rep.push(
                    self,
                    &name,
                    "skipped",
                    "processus long : lancez-le depuis la GUI ou avec --attach",
                );
                continue;
            }
            if self.is_running(slug, &name)? {
                rep.push(self, &name, "ok", "déjà en cours");
                continue;
            }
            let executor = match cfg.environment_for(exec) {
                Some(env) => executor_for(&env),
                None => self.executor(&cfg), // spec déjà sous forme `docker compose exec`
            };
            let spec = spec.timeout(Duration::from_secs(u64::MAX / 4));
            match self
                .processes()
                .start(executor.as_ref(), &spec, &name, Some(slug))
            {
                Ok(info) => {
                    let _ = self.store().record_process(&ProcessRecord {
                        id: info.id.clone(),
                        project: Some(slug.into()),
                        name: name.clone(),
                        pid: info.pid,
                        command: info.command.clone(),
                        environment: info.environment.clone(),
                        owner_pid: std::process::id(),
                        started_at: Utc::now(),
                    });
                    rep.push(
                        self,
                        &name,
                        "ok",
                        format!(
                            "PID {}",
                            info.pid.map(|p| p.to_string()).unwrap_or("?".into())
                        ),
                    );
                }
                Err(e) => {
                    let text = e.to_string();
                    let (hint, fixes) = diagnose(&name, &program, &text, true);
                    rep.push_ex(
                        self,
                        &name,
                        "error",
                        text,
                        Extra {
                            hint,
                            fixes,
                            ..Default::default()
                        },
                    );
                }
            }
        }

        // 5. Health checks (avertissements : ne bloquent rien)
        if !dry && !opts.skip_health && !rep.blocked {
            for url in &cfg.health.urls {
                match devpilot_workflow::wait_http(
                    url,
                    Duration::from_secs(cfg.health.timeout_seconds),
                    cancel,
                )
                .await
                {
                    Ok(m) => rep.push(self, "health", "ok", m),
                    Err(e) => rep.push(self, "health", "warning", e.to_string()),
                }
            }
            for addr in &cfg.health.tcp {
                match devpilot_workflow::check_tcp(addr).await {
                    Ok(m) => rep.push(self, "health", "ok", m),
                    Err(e) => rep.push(self, "health", "warning", e.to_string()),
                }
            }
        }
        Ok(rep.r)
    }
}

impl Engine {
    pub async fn stop_project(
        &self,
        slug: &str,
        dry_run: bool,
        cancel: &CancellationToken,
    ) -> Result<LifecycleReport> {
        let cfg = self.project(slug)?;
        let mut rep = Rep::new(slug, "stop", dry_run);

        // Processus suivis (cette instance et autres instances DevPilot).
        for rec in self
            .store()
            .active_processes()?
            .into_iter()
            .filter(|p| p.project.as_deref() == Some(slug))
        {
            if dry_run {
                rep.push(self, &rec.name, "simulated", "arrêt du processus");
                continue;
            }
            if self.processes().get(&rec.id).is_some() {
                let _ = self.processes().stop(&rec.id, Duration::from_secs(5)).await;
            } else if let Some(pid) = rec.pid {
                if devpilot_monitor::pid_alive(pid) {
                    let _ = devpilot_executor::kill_tree(pid, false).await;
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    if devpilot_monitor::pid_alive(pid) {
                        let _ = devpilot_executor::kill_tree(pid, true).await;
                    }
                }
            }
            let _ = self.store().mark_process_stopped(&rec.id);
            rep.push(self, &rec.name, "ok", "arrêté");
        }

        for c in cfg.commands.stop.iter() {
            if !c.approved {
                rep.push(self, &c.name, "skipped", "commande non approuvée");
                continue;
            }
            if dry_run {
                rep.push(
                    self,
                    &c.name,
                    "simulated",
                    devpilot_executor::display_command(&c.program, &c.args),
                );
                continue;
            }
            let env = cfg
                .environment_for(c.execution)
                .unwrap_or_else(|| cfg.environment());
            let spec = CommandSpec::new(&c.program)
                .args(c.args.clone())
                .cwd(c.cwd.clone().unwrap_or_else(|| cfg.project.path.clone()))
                .timeout(Duration::from_secs(300));
            match executor_for(&env)
                .run(&spec, self.sink().as_ref(), cancel)
                .await
            {
                Ok(out) => rep.push(
                    self,
                    &c.name,
                    if out.success() { "ok" } else { "error" },
                    format!("code {:?}", out.code),
                ),
                Err(e) => rep.push(self, &c.name, "error", e.to_string()),
            }
        }

        if cfg.symfony.enabled && cfg.symfony.use_symfony_server {
            if dry_run {
                rep.push(self, "symfony server:stop", "simulated", "");
            } else if cfg.environment_for(cfg.symfony.execution).is_some() {
                match self.symfony_server_stop(&cfg, cancel).await {
                    Ok(msg) => rep.push(self, "symfony server:stop", "ok", msg),
                    Err(e) => rep.push(self, "symfony server:stop", "warning", e.to_string()),
                }
            }
        }

        if cfg.docker.enabled {
            let verb = if cfg.docker.stop_keeps_containers {
                "stop"
            } else {
                "down"
            };
            if dry_run {
                rep.push(
                    self,
                    &format!("docker compose {verb}"),
                    "simulated",
                    "volumes conservés",
                );
            } else {
                let compose = self.compose_for(&cfg);
                let res = if verb == "stop" {
                    compose
                        .simple("stop", &cfg.docker.services, self.sink().as_ref(), cancel)
                        .await
                } else {
                    compose.down(self.sink().as_ref(), cancel).await
                };
                match res {
                    Ok(out) => {
                        self.record(Some(slug), &out);
                        rep.push(
                            self,
                            &format!("docker compose {verb}"),
                            "ok",
                            "volumes conservés",
                        );
                    }
                    Err(e) => rep.push(
                        self,
                        &format!("docker compose {verb}"),
                        "error",
                        e.to_string(),
                    ),
                }
            }
        }
        Ok(rep.r)
    }

    pub async fn restart_project(
        &self,
        slug: &str,
        opts: &StartOptions,
        cancel: &CancellationToken,
    ) -> Result<Vec<LifecycleReport>> {
        let stop = self.stop_project(slug, opts.dry_run, cancel).await?;
        if !stop.success {
            return Ok(vec![stop]);
        }
        let start = self.start_project(slug, opts, cancel).await?;
        Ok(vec![stop, start])
    }

    fn is_running(&self, slug: &str, name: &str) -> Result<bool> {
        Ok(self.processes().list().iter().any(|p| {
            p.project.as_deref() == Some(slug) && p.name == name && p.state == ProcessState::Running
        }))
    }

    /// Projets considérés comme démarrés (processus suivis ou conteneurs Compose actifs).
    pub async fn running_projects(&self) -> Result<Vec<String>> {
        let mut out: Vec<String> = self
            .store()
            .active_processes()?
            .into_iter()
            .filter_map(|p| p.project)
            .collect();
        if let Ok(containers) = self.docker_default().containers(false).await {
            for p in self.list_projects(false)? {
                if !p.config.docker.enabled {
                    continue;
                }
                let dir_name = Engine::fs_path(&p.config)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_ascii_lowercase());
                if containers
                    .iter()
                    .any(|c| c.compose_project.as_deref().map(str::to_ascii_lowercase) == dir_name)
                {
                    out.push(p.slug);
                }
            }
        }
        // Serveur Symfony CLI (console séparée ou -d) : il vit hors de DevPilot.
        let servers = crate::symfony_server::running_servers().await;
        if !servers.is_empty() {
            for p in self.list_projects(false)? {
                let c = &p.config;
                if c.symfony.enabled
                    && c.symfony.use_symfony_server
                    && servers
                        .iter()
                        .any(|s| crate::symfony_server::same_dir(&s.dir, &c.project.path))
                {
                    out.push(p.slug);
                }
            }
        }
        out.sort();
        out.dedup();
        Ok(out)
    }
}

pub(crate) fn frontend_dir(cfg: &ProjectConfig) -> String {
    match &cfg.frontend.dir {
        Some(d) if cfg.project.path.starts_with('/') => {
            format!("{}/{}", cfg.project.path.trim_end_matches('/'), d)
        }
        Some(d) => format!("{}\\{}", cfg.project.path.trim_end_matches('\\'), d),
        None => cfg.project.path.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use devpilot_config::CustomCommand;

    fn cmd(name: &str, line: &str, continue_on_error: bool) -> CustomCommand {
        CustomCommand {
            name: name.into(),
            program: "cmd".into(),
            args: vec!["/c".into(), line.into()],
            cwd: None,
            execution: Execution::Project,
            background: false,
            approved: true,
            continue_on_error,
        }
    }

    #[test]
    fn missing_tool_points_to_its_install_page() {
        let (hint, fixes) = diagnose(
            "install",
            "composer",
            "outil introuvable dans Windows : composer",
            true,
        );
        assert!(hint.unwrap().contains("composer"));
        assert_eq!(
            fixes[0].arg.as_deref(),
            Some("https://getcomposer.org/download/")
        );
        assert!(fixes.iter().any(|f| f.action == "retry"));
        assert!(fixes
            .iter()
            .any(|f| f.action == "skip" && f.arg.as_deref() == Some("install")));
    }

    #[test]
    fn tool_named_in_cmd_output_is_detected() {
        let (_, fixes) = diagnose(
            "prépa",
            "cmd",
            "'symfony' n'est pas reconnu en tant que commande interne",
            false,
        );
        assert_eq!(
            fixes[0].arg.as_deref(),
            Some("https://symfony.com/download")
        );
        assert!(!fixes.iter().any(|f| f.action == "skip"));
    }

    #[test]
    fn known_failures_get_a_hint() {
        assert!(diagnose(
            "a",
            "composer",
            "Found 2 security vulnerability advisories",
            true
        )
        .0
        .is_some());
        let (_, f) = diagnose(
            "a",
            "composer",
            "Warning: The lock file is not up to date",
            true,
        );
        assert!(f
            .iter()
            .any(|f| f.arg.as_deref() == Some("composer_update_lock")));
        let (_, f) = diagnose(
            "symfony server:start",
            "symfony",
            "port 8000 already in use",
            true,
        );
        assert!(f
            .iter()
            .any(|f| f.arg.as_deref() == Some("symfony_server_stop")));
    }

    async fn run(e: &Engine, commands: Vec<CustomCommand>, skip: Vec<String>) -> LifecycleReport {
        let dir = tempfile::tempdir().unwrap();
        let mut cfg = ProjectConfig::new("Étapes", dir.path().to_string_lossy().as_ref());
        cfg.commands.start = commands;
        let slug = e.add_project(cfg).unwrap().project.slug;
        let opts = StartOptions {
            skip,
            ..Default::default()
        };
        let r = e
            .start_project(&slug, &opts, &CancellationToken::new())
            .await
            .unwrap();
        e.remove_project(&slug).ok();
        r
    }

    #[tokio::test]
    async fn a_failed_step_stops_the_following_ones() {
        if !cfg!(windows) {
            return;
        }
        let (e, _d) = crate::test_engine();
        let r = run(
            &e,
            vec![
                cmd("un", "echo erreur 1>&2 & exit 3", false),
                cmd("deux", "echo ok", false),
            ],
            vec![],
        )
        .await;
        assert!(!r.success);
        assert_eq!(r.steps[0].status, "error");
        assert!(r.steps[0]
            .output
            .as_deref()
            .unwrap_or("")
            .contains("erreur"));
        assert!(r.steps[0].duration_ms.is_some());
        assert_eq!(r.steps[1].status, "skipped");
        assert!(r.steps[1].message.contains("précédente"));
    }

    #[tokio::test]
    async fn continue_on_error_and_skip_let_the_start_go_on() {
        if !cfg!(windows) {
            return;
        }
        let (e, _d) = crate::test_engine();
        let r = run(
            &e,
            vec![cmd("un", "exit 1", true), cmd("deux", "echo ok", false)],
            vec![],
        )
        .await;
        assert_eq!(r.steps[0].status, "warning");
        assert_eq!(r.steps[1].status, "ok");
        assert!(r.success);

        let r = run(
            &e,
            vec![cmd("un", "exit 1", false), cmd("deux", "echo ok", false)],
            vec!["un".into()],
        )
        .await;
        assert_eq!(r.steps[0].status, "skipped");
        assert_eq!(r.steps[1].status, "ok");
    }
}
