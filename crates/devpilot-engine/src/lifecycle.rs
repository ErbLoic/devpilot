//! Démarrage / arrêt d'un projet.

use crate::Engine;
use chrono::Utc;
use devpilot_config::{Execution, ProjectConfig};
use devpilot_core::{Event, EventKind, Result};
use devpilot_executor::{executor_for, CancellationToken, CommandSpec, ProcessState};
use devpilot_storage::ProcessRecord;
use serde::{Deserialize, Serialize};
use std::time::Duration;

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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepLog {
    pub step: String,
    pub status: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LifecycleReport {
    pub project: String,
    pub action: String,
    pub dry_run: bool,
    pub success: bool,
    pub steps: Vec<StepLog>,
}

struct Rep {
    r: LifecycleReport,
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
        }
    }
    fn push(&mut self, e: &Engine, step: &str, status: &str, message: impl Into<String>) {
        let message = message.into();
        if status == "error" {
            self.r.success = false;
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
        });
    }
}

impl Engine {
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
        if cfg.docker.enabled {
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
                let docker = self.docker_for(&cfg);
                let st = docker.status().await;
                if !st.daemon_running {
                    rep.push(
                        self,
                        "docker",
                        "error",
                        st.error
                            .unwrap_or_else(|| "Docker n'est pas démarré".into()),
                    );
                    return Ok(rep.r);
                }
                match self
                    .compose_for(&cfg)
                    .up(&services, opts.build, self.sink().as_ref(), cancel)
                    .await
                {
                    Ok(out) => {
                        self.record(Some(slug), &out);
                        rep.push(self, "docker compose up", "ok", label);
                    }
                    Err(e) => {
                        rep.push(self, "docker compose up", "error", e.to_string());
                        return Ok(rep.r);
                    }
                }
            }
        }

        // 2. Serveur Symfony CLI (se détache lui-même avec -d)
        if cfg.symfony.enabled && cfg.symfony.use_symfony_server {
            if dry {
                rep.push(
                    self,
                    "symfony server:start",
                    "simulated",
                    "symfony server:start -d",
                );
            } else if let Some(env) = cfg.environment_for(cfg.symfony.execution) {
                let ex = executor_for(&env);
                let spec = CommandSpec::new("symfony")
                    .args(["server:start", "-d"])
                    .cwd(cfg.project.path.clone())
                    .timeout(Duration::from_secs(120));
                match ex.run(&spec, self.sink().as_ref(), cancel).await {
                    Ok(out) if out.success() => {
                        self.record(Some(slug), &out);
                        rep.push(self, "symfony server:start", "ok", "serveur démarré");
                    }
                    Ok(out)
                        if out.stdout.contains("already running")
                            || out.stderr.contains("already running") =>
                    {
                        rep.push(self, "symfony server:start", "ok", "déjà démarré");
                    }
                    Ok(out) => rep.push(
                        self,
                        "symfony server:start",
                        "error",
                        out.stderr.lines().last().unwrap_or("échec").to_string(),
                    ),
                    Err(e) => rep.push(self, "symfony server:start", "error", e.to_string()),
                }
            }
        }

        // 3. Processus longs
        let mut long: Vec<(String, CommandSpec, Execution)> = Vec::new();
        if cfg.messenger.enabled && !cfg.messenger.transports.is_empty() {
            if let Ok(sf) = self.symfony_for(&cfg) {
                if let Ok(spec) =
                    sf.messenger_worker_spec(&cfg.messenger.transports, cfg.messenger.time_limit)
                {
                    long.push(("messenger".into(), spec, Execution::Project));
                }
            }
        }
        if cfg.frontend.enabled {
            if let Some(script) = &cfg.frontend.script {
                let dir = frontend_dir(&cfg);
                let spec = devpilot_symfony::frontend_spec(
                    &dir,
                    cfg.frontend.package_manager.program(),
                    script,
                )?;
                long.push((format!("front ({script})"), spec, cfg.frontend.execution));
            }
        }
        for c in cfg.commands.start.iter().filter(|c| c.background) {
            if c.approved {
                let mut spec = CommandSpec::new(&c.program).args(c.args.clone());
                spec = spec.cwd(c.cwd.clone().unwrap_or_else(|| cfg.project.path.clone()));
                long.push((c.name.clone(), spec, c.execution));
            } else {
                rep.push(
                    self,
                    &c.name,
                    "skipped",
                    "commande non approuvée : validez-la dans la configuration",
                );
            }
        }
        for (name, spec, exec) in long {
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
                Err(e) => rep.push(self, &name, "error", e.to_string()),
            }
        }

        // 4. Commandes de démarrage ponctuelles
        for c in cfg.commands.start.iter().filter(|c| !c.background) {
            if !c.approved {
                rep.push(self, &c.name, "skipped", "commande non approuvée");
                continue;
            }
            if dry {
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
                .timeout(Duration::from_secs(600));
            match executor_for(&env)
                .run(&spec, self.sink().as_ref(), cancel)
                .await
            {
                Ok(out) => {
                    self.record(Some(slug), &out);
                    let st = if out.success() { "ok" } else { "error" };
                    rep.push(self, &c.name, st, format!("code {:?}", out.code));
                }
                Err(e) => rep.push(self, &c.name, "error", e.to_string()),
            }
        }

        // 5. Health checks
        if !dry && !opts.skip_health {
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
            } else if let Some(env) = cfg.environment_for(cfg.symfony.execution) {
                let spec = CommandSpec::new("symfony")
                    .arg("server:stop")
                    .cwd(cfg.project.path.clone())
                    .timeout(Duration::from_secs(60));
                match executor_for(&env)
                    .run(&spec, self.sink().as_ref(), cancel)
                    .await
                {
                    Ok(_) => rep.push(self, "symfony server:stop", "ok", "arrêté"),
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
