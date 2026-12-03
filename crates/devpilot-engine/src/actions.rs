//! Actions métier disponibles dans les workflows (et Workday).

use crate::lifecycle::StartOptions;
use crate::Engine;
use async_trait::async_trait;
use devpilot_core::{DevPilotError, EventSink, Result};
use devpilot_executor::{CancellationToken, CommandSpec};
use devpilot_workflow::ActionHandler;
use std::collections::BTreeMap;
use std::time::Duration;

/// Liste des actions reconnues (affichée dans le Workflow Builder).
pub const ACTIONS: &[(&str, &str)] = &[
    (
        "system.prereqs",
        "Vérifier les prérequis (Docker, WSL, Git)",
    ),
    (
        "docker.ensure",
        "S'assurer que Docker répond (param allow_start)",
    ),
    ("wsl.start", "Démarrer la distribution WSL du projet"),
    ("project.start", "Démarrer un projet (param processes)"),
    ("project.stop", "Arrêter un projet"),
    ("project.doctor", "Diagnostiquer un projet"),
    ("docker.up", "docker compose up du projet"),
    (
        "docker.down",
        "docker compose down du projet (volumes conservés)",
    ),
    ("git.status", "État Git du projet"),
    ("git.fetch", "git fetch du projet"),
    (
        "symfony.console",
        "Commande bin/console (param args, séparés par des espaces)",
    ),
    ("open.ide", "Ouvrir le projet dans l'IDE"),
    ("open.browser", "Ouvrir l'URL locale"),
    ("open.terminal", "Ouvrir un terminal dans le projet"),
];

fn need<'a>(p: Option<&'a str>, action: &str) -> Result<&'a str> {
    p.ok_or_else(|| DevPilotError::InvalidConfig(format!("l'action {action} nécessite un projet")))
}

#[async_trait]
impl ActionHandler for Engine {
    async fn run_action(
        &self,
        action: &str,
        project: Option<&str>,
        params: &BTreeMap<String, String>,
        sink: &dyn EventSink,
        cancel: &CancellationToken,
    ) -> Result<String> {
        let flag = |k: &str| params.get(k).is_some_and(|v| v == "true" || v == "1");
        match action {
            "system.prereqs" => {
                let git = which::which("git").is_ok();
                let docker = which::which("docker").is_ok();
                let wsl = devpilot_executor::wsl::status().await;
                Ok(format!(
                    "git {} · docker {} · WSL {}",
                    if git { "ok" } else { "absent" },
                    if docker { "ok" } else { "absent" },
                    if wsl.installed {
                        format!("{} distribution(s)", wsl.distributions.len())
                    } else {
                        "absent".into()
                    }
                ))
            }
            "docker.ensure" => {
                let d = self.docker_default();
                let st = d.status().await;
                if st.daemon_running {
                    return Ok(format!(
                        "Docker {} opérationnel",
                        st.server_version.unwrap_or_default()
                    ));
                }
                if !flag("allow_start") {
                    return Err(DevPilotError::DockerUnavailable(
                        "Docker est arrêté (démarrage automatique non autorisé)".into(),
                    ));
                }
                devpilot_docker::start_desktop()?;
                let st = devpilot_docker::wait_until_ready(&d, Duration::from_secs(180)).await?;
                Ok(format!(
                    "Docker Desktop démarré ({})",
                    st.server_version.unwrap_or_default()
                ))
            }
            "wsl.start" => {
                let cfg = self.project(need(project, action)?)?;
                let out = self
                    .executor(&cfg)
                    .run(
                        &CommandSpec::new("true").timeout(Duration::from_secs(120)),
                        sink,
                        cancel,
                    )
                    .await?;
                out.into_result()
                    .map(|_| format!("{} prête", cfg.environment()))
            }
            "project.start" => {
                let slug = need(project, action)?;
                let r = self
                    .start_project(
                        slug,
                        &StartOptions {
                            processes: flag("processes"),
                            ..Default::default()
                        },
                        cancel,
                    )
                    .await?;
                summarize(&r)
            }
            "project.stop" => {
                let slug = need(project, action)?;
                let r = self.stop_project(slug, false, cancel).await?;
                summarize(&r)
            }
            "project.doctor" => {
                let r = self.doctor(need(project, action)?).await?;
                if r.errors > 0 {
                    Err(DevPilotError::Other(format!(
                        "{} erreur(s), {} avertissement(s)",
                        r.errors, r.warnings
                    )))
                } else {
                    Ok(format!("{} avertissement(s)", r.warnings))
                }
            }
            "docker.up" | "docker.down" => {
                let cfg = self.project(need(project, action)?)?;
                let c = self.compose_for(&cfg);
                let out = if action == "docker.up" {
                    c.up(&cfg.docker.services, false, sink, cancel).await?
                } else {
                    c.down(sink, cancel).await?
                };
                self.record(Some(cfg.slug()), &out);
                Ok("terminé".into())
            }
            "git.status" => {
                let cfg = self.project(need(project, action)?)?;
                let st = self.git_for(&cfg).status().await?;
                if !st.is_repo {
                    return Ok("pas un dépôt Git".into());
                }
                Ok(format!(
                    "{} · ↑{} ↓{} · {} modifié(s), {} non suivi(s)",
                    st.branch.unwrap_or_else(|| "HEAD détachée".into()),
                    st.ahead,
                    st.behind,
                    st.modified + st.staged,
                    st.untracked
                ))
            }
            "git.fetch" => {
                let cfg = self.project(need(project, action)?)?;
                self.git_for(&cfg)
                    .fetch()
                    .await
                    .map(|_| "fetch terminé".into())
            }
            "symfony.console" => {
                let cfg = self.project(need(project, action)?)?;
                let args: Vec<String> = params
                    .get("args")
                    .map(|a| a.split_whitespace().map(String::from).collect())
                    .unwrap_or_default();
                // Les workflows ne peuvent pas confirmer d'action destructive implicitement.
                let out = self
                    .symfony_for(&cfg)?
                    .console(&args, flag("confirmed"), sink, cancel)
                    .await?;
                self.record(Some(cfg.slug()), &out);
                out.into_result().map(|_| "terminé".into())
            }
            "open.ide" => self
                .open_ide(&self.project(need(project, action)?)?)
                .map(|n| format!("{n} ouvert")),
            "open.browser" => self.open_browser(&self.project(need(project, action)?)?),
            "open.terminal" => self
                .open_terminal(&self.project(need(project, action)?)?)
                .map(|_| "terminal ouvert".into()),
            other => Err(DevPilotError::Forbidden(format!(
                "action inconnue : {other}"
            ))),
        }
    }

    fn notify(&self, message: &str) {
        Engine::notify(self, "info", "workflow", message, "");
    }
}

fn summarize(r: &crate::lifecycle::LifecycleReport) -> Result<String> {
    let ok = r.steps.iter().filter(|s| s.status == "ok").count();
    let skipped = r.steps.iter().filter(|s| s.status == "skipped").count();
    let msg = format!("{ok} étape(s) OK, {skipped} ignorée(s)");
    if r.success {
        Ok(msg)
    } else {
        let errs: Vec<String> = r
            .steps
            .iter()
            .filter(|s| s.status == "error")
            .map(|s| format!("{} : {}", s.step, s.message))
            .collect();
        Err(DevPilotError::Other(errs.join(" ; ")))
    }
}
