//! Façade métier de DevPilot.
//!
//! La CLI et la GUI appellent **exclusivement** ce crate : aucune logique n'est
//! dupliquée entre les deux interfaces.

mod actions;
pub use actions::ACTIONS;
pub mod ci;
pub mod db;
pub mod doctor;
pub mod extras;
pub mod github;
pub mod gitlab;
pub mod http;
pub mod ide;
pub mod lifecycle;
pub mod notify;
pub mod projects;
pub mod report;
pub mod status;
pub mod symfony_server;
pub mod workday;

use devpilot_config::{AppPaths, ProjectConfig};
use devpilot_core::{DevPilotError, ExecEnvironment, Result, SharedSink};
use devpilot_docker::{Compose, Docker};
use devpilot_executor::{executor_for, paths, CommandExecutor, ProcessManager};
use devpilot_git::Git;
use devpilot_storage::Store;
use devpilot_symfony::{Symfony, Target};
use std::path::PathBuf;
use std::sync::Arc;

pub use devpilot_config as config;
pub use devpilot_core as core;
pub use devpilot_docker as docker;
pub use devpilot_executor as executor;
pub use devpilot_git as git;
pub use devpilot_monitor as monitor;
pub use devpilot_security as security;
pub use devpilot_storage as storage;
pub use devpilot_symfony as symfony;
pub use devpilot_workflow as workflow;

/// Point d'entrée unique de la logique métier.
#[derive(Clone)]
pub struct Engine {
    inner: Arc<Inner>,
}

struct Inner {
    paths: AppPaths,
    store: Store,
    sink: SharedSink,
    processes: ProcessManager,
}

impl Engine {
    pub fn open(sink: SharedSink) -> Result<Self> {
        Self::open_at(AppPaths::resolve()?, sink)
    }

    pub fn open_at(paths: AppPaths, sink: SharedSink) -> Result<Self> {
        let store = Store::open(&paths.database())?;
        let processes = ProcessManager::new(sink.clone());
        Ok(Self {
            inner: Arc::new(Inner {
                paths,
                store,
                sink,
                processes,
            }),
        })
    }

    pub fn paths(&self) -> &AppPaths {
        &self.inner.paths
    }
    pub fn store(&self) -> &Store {
        &self.inner.store
    }
    pub fn sink(&self) -> &SharedSink {
        &self.inner.sink
    }
    pub fn processes(&self) -> &ProcessManager {
        &self.inner.processes
    }

    pub fn project(&self, slug: &str) -> Result<ProjectConfig> {
        Ok(self.store().get_project(slug)?.config)
    }

    /// Exécuteur de l'environnement principal d'un projet.
    pub fn executor(&self, cfg: &ProjectConfig) -> Arc<dyn CommandExecutor> {
        executor_for(&cfg.environment())
    }

    /// Chemin du projet accessible depuis Windows (UNC pour un projet Linux WSL).
    pub fn fs_path(cfg: &ProjectConfig) -> PathBuf {
        let p = &cfg.project.path;
        match cfg.environment() {
            ExecEnvironment::Wsl { distribution } if p.starts_with('/') => {
                let d = distribution.unwrap_or_else(|| "Ubuntu".into());
                PathBuf::from(paths::wsl_to_windows(p, &d))
            }
            _ => PathBuf::from(p),
        }
    }

    pub fn docker_for(&self, cfg: &ProjectConfig) -> Docker {
        Docker::new(self.executor(cfg), cfg.docker.context.clone())
    }

    /// Docker sur l'hôte Windows (vue globale du Docker Center).
    pub fn docker_default(&self) -> Docker {
        Docker::new(executor_for(&ExecEnvironment::Windows), None)
    }

    pub fn compose_for(&self, cfg: &ProjectConfig) -> Compose {
        self.docker_for(cfg).compose(
            &cfg.project.path,
            &cfg.docker.compose_files,
            &cfg.docker.profiles,
            None,
        )
    }

    pub fn php_target(&self, cfg: &ProjectConfig) -> Target {
        match cfg.environment_for(cfg.symfony.execution) {
            Some(env) => Target::Local {
                exec: executor_for(&env),
                dir: cfg.project.path.clone(),
            },
            None => Target::Docker {
                exec: self.executor(cfg),
                compose: self.compose_for(cfg),
                service: cfg.symfony.service.clone().unwrap_or_else(|| "php".into()),
            },
        }
    }

    pub fn symfony_for(&self, cfg: &ProjectConfig) -> Result<Symfony> {
        if !cfg.symfony.enabled {
            return Err(DevPilotError::InvalidConfig(format!(
                "Symfony n'est pas activé pour {}",
                cfg.slug()
            )));
        }
        Ok(Symfony::new(
            self.php_target(cfg),
            cfg.symfony.console.clone(),
        ))
    }

    pub fn git_for(&self, cfg: &ProjectConfig) -> Git {
        Git::new(self.executor(cfg), cfg.project.path.clone())
    }

    /// Enregistre une commande exécutée dans l'historique (masquée).
    pub fn record(&self, project: Option<&str>, out: &devpilot_executor::CommandOutput) {
        if let Err(e) = self.store().record_command(
            &out.run_id,
            project,
            &out.command,
            &out.environment,
            out.code,
            out.duration_ms,
        ) {
            tracing::warn!(error = %e, "historique non enregistré");
        }
    }

    pub fn notify(&self, level: &str, source: &str, title: &str, body: &str) {
        let _ = self.store().notify(level, source, title, body, None, None);
    }
}

#[cfg(test)]
pub(crate) fn test_engine() -> (Engine, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::at(dir.path(), false).unwrap();
    (
        Engine::open_at(paths, Arc::new(devpilot_core::NullSink)).unwrap(),
        dir,
    )
}
