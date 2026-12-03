//! Workday : démarrage et arrêt de la journée de travail via le moteur de workflows.

use crate::Engine;
use devpilot_core::{DevPilotError, Result};
use devpilot_executor::CancellationToken;
use devpilot_workflow::{Step, StepKind, Workflow, WorkflowReport};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WorkdayProfile {
    pub name: String,
    /// Projets inclus (vide = projets dont `workday.include = true`).
    #[serde(default)]
    pub projects: Vec<String>,
    #[serde(default = "yes")]
    pub check_prerequisites: bool,
    /// Autoriser le lancement de Docker Desktop s'il est arrêté.
    #[serde(default = "yes")]
    pub start_docker_desktop: bool,
    #[serde(default = "yes")]
    pub start_projects: bool,
    #[serde(default = "yes")]
    pub git_status: bool,
    #[serde(default)]
    pub open_ide: bool,
    #[serde(default)]
    pub open_browser: bool,
    /// Arrêter Docker Compose des projets au Stop Workday.
    #[serde(default = "yes")]
    pub stop_docker_services: bool,
}

fn yes() -> bool {
    true
}

impl WorkdayProfile {
    pub fn named(name: &str) -> Self {
        Self {
            name: name.into(),
            projects: vec![],
            check_prerequisites: true,
            start_docker_desktop: true,
            start_projects: true,
            git_status: true,
            open_ide: false,
            open_browser: false,
            stop_docker_services: true,
        }
    }
}

pub fn default_profiles() -> Vec<WorkdayProfile> {
    let mut classic = WorkdayProfile::named("Journée classique");
    classic.open_ide = true;
    classic.open_browser = true;
    let mut back = WorkdayProfile::named("Développement backend");
    back.open_ide = true;
    let front = WorkdayProfile::named("Développement frontend");
    let mut tests = WorkdayProfile::named("Tests");
    tests.open_browser = false;
    let mut maint = WorkdayProfile::named("Maintenance");
    maint.start_projects = false;
    vec![classic, back, front, tests, maint]
}

const KEY: &str = "workday_profiles";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkdayResult {
    pub session_id: Option<i64>,
    pub profile: String,
    pub projects: Vec<String>,
    pub report: WorkflowReport,
}

impl Engine {
    pub fn workday_profiles(&self) -> Result<Vec<WorkdayProfile>> {
        Ok(self
            .store()
            .get_setting(KEY)?
            .unwrap_or_else(default_profiles))
    }

    pub fn save_workday_profiles(&self, profiles: &[WorkdayProfile]) -> Result<()> {
        self.store().set_setting(KEY, &profiles)
    }

    fn profile(&self, name: Option<&str>) -> Result<WorkdayProfile> {
        let profiles = self.workday_profiles()?;
        match name {
            Some(n) => profiles
                .into_iter()
                .find(|p| p.name.eq_ignore_ascii_case(n))
                .ok_or_else(|| {
                    DevPilotError::InvalidConfig(format!("profil Workday inconnu : {n}"))
                }),
            None => profiles
                .into_iter()
                .next()
                .ok_or_else(|| DevPilotError::InvalidConfig("aucun profil Workday".into())),
        }
    }

    fn workday_projects(&self, p: &WorkdayProfile) -> Result<Vec<String>> {
        if !p.projects.is_empty() {
            return Ok(p.projects.clone());
        }
        Ok(self
            .list_projects(false)?
            .into_iter()
            .filter(|r| r.config.workday.include)
            .map(|r| r.slug)
            .collect())
    }

    /// Construit le workflow « Start Workday » (visible et simulable).
    pub fn build_start_workday(
        &self,
        profile: &WorkdayProfile,
        projects: &[String],
        processes: bool,
    ) -> Result<Workflow> {
        let mut steps = Vec::new();
        let mut add = |id: String, name: String, kind: StepKind, cont: bool| {
            steps.push(Step {
                id,
                name,
                kind,
                enabled: true,
                parallel: false,
                depends_on: vec![],
                continue_on_error: cont,
                retries: 0,
                retry_delay_secs: None,
                timeout_secs: None,
                condition: None,
            });
        };
        let action = |a: &str, project: Option<&str>, params: &[(&str, &str)]| StepKind::Action {
            action: a.into(),
            project: project.map(String::from),
            params: params
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
        };
        if profile.check_prerequisites {
            add(
                "prereqs".into(),
                "Vérifier les prérequis".into(),
                action("system.prereqs", None, &[]),
                true,
            );
        }
        let needs_docker = projects
            .iter()
            .any(|s| self.project(s).map(|c| c.docker.enabled).unwrap_or(false));
        if needs_docker {
            let allow = if profile.start_docker_desktop {
                "true"
            } else {
                "false"
            };
            add(
                "docker".into(),
                "Docker opérationnel".into(),
                action("docker.ensure", None, &[("allow_start", allow)]),
                false,
            );
        }
        for slug in projects {
            let cfg = self.project(slug)?;
            if cfg.environment().is_wsl() {
                add(
                    format!("wsl-{slug}"),
                    format!("Distribution WSL ({slug})"),
                    action("wsl.start", Some(slug), &[]),
                    false,
                );
            }
            if profile.git_status {
                add(
                    format!("git-{slug}"),
                    format!("État Git ({slug})"),
                    action("git.status", Some(slug), &[]),
                    true,
                );
            }
            if profile.start_projects {
                let p = if processes { "true" } else { "false" };
                add(
                    format!("start-{slug}"),
                    format!("Démarrer {slug}"),
                    action("project.start", Some(slug), &[("processes", p)]),
                    true,
                );
            }
            if profile.open_ide && cfg.workday.auto_open_ide {
                add(
                    format!("ide-{slug}"),
                    format!("Ouvrir l'IDE ({slug})"),
                    action("open.ide", Some(slug), &[]),
                    true,
                );
            }
            if profile.open_browser && cfg.workday.auto_open_browser && cfg.project.url.is_some() {
                add(
                    format!("browser-{slug}"),
                    format!("Ouvrir le navigateur ({slug})"),
                    action("open.browser", Some(slug), &[]),
                    true,
                );
            }
        }
        Ok(Workflow {
            name: format!("Start Workday — {}", profile.name),
            description: String::new(),
            variables: BTreeMap::new(),
            steps,
        })
    }

    pub async fn start_workday(
        &self,
        profile: Option<&str>,
        dry_run: bool,
        processes: bool,
        cancel: &CancellationToken,
    ) -> Result<WorkdayResult> {
        let profile = self.profile(profile)?;
        let projects = self.workday_projects(&profile)?;
        let wf = self.build_start_workday(&profile, &projects, processes)?;
        let session_id = if dry_run {
            None
        } else {
            Some(self.store().start_workday(&profile.name, &projects)?)
        };
        let report = devpilot_workflow::run(
            &wf,
            self,
            self.sink().as_ref(),
            cancel,
            dry_run,
            &BTreeMap::new(),
        )
        .await?;
        if !dry_run {
            let failed = report
                .steps
                .iter()
                .filter(|s| matches!(s.status, devpilot_workflow::StepStatus::Failed))
                .count();
            self.notify(
                if failed == 0 { "info" } else { "warning" },
                "workday",
                "Start Workday terminé",
                &format!("{} étape(s), {failed} en échec", report.steps.len()),
            );
        }
        Ok(WorkdayResult {
            session_id,
            profile: profile.name,
            projects,
            report,
        })
    }

    pub async fn stop_workday(
        &self,
        dry_run: bool,
        cancel: &CancellationToken,
    ) -> Result<WorkdayResult> {
        let session = self.store().current_workday()?;
        let (profile_name, projects) = match &session {
            Some(s) => (s.profile.clone(), s.projects.clone()),
            None => {
                let p = self.profile(None)?;
                let projects = self.workday_projects(&p)?;
                (p.name, projects)
            }
        };
        let profile = self
            .profile(Some(&profile_name))
            .unwrap_or_else(|_| WorkdayProfile::named(&profile_name));
        let steps = projects
            .iter()
            .map(|slug| Step {
                id: format!("stop-{slug}"),
                name: format!("Arrêter {slug}"),
                kind: StepKind::Action {
                    action: "project.stop".into(),
                    project: Some(slug.clone()),
                    params: [(
                        "docker".to_string(),
                        profile.stop_docker_services.to_string(),
                    )]
                    .into_iter()
                    .collect(),
                },
                enabled: true,
                parallel: true,
                depends_on: vec![],
                continue_on_error: true,
                retries: 0,
                retry_delay_secs: None,
                timeout_secs: None,
                condition: None,
            })
            .collect();
        let wf = Workflow {
            name: format!("Stop Workday — {profile_name}"),
            description: String::new(),
            variables: BTreeMap::new(),
            steps,
        };
        let report = devpilot_workflow::run(
            &wf,
            self,
            self.sink().as_ref(),
            cancel,
            dry_run,
            &BTreeMap::new(),
        )
        .await?;
        if !dry_run {
            if let Some(s) = &session {
                let summary = self
                    .daily_report(Some(s.started_at))
                    .await
                    .map(|r| serde_json::to_value(r).unwrap_or_default())
                    .unwrap_or_default();
                self.store().finish_workday(s.id, &summary)?;
            }
        }
        Ok(WorkdayResult {
            session_id: session.map(|s| s.id),
            profile: profile_name,
            projects,
            report,
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::test_engine;
    use devpilot_config::ProjectConfig;
    use devpilot_executor::CancellationToken;

    #[tokio::test]
    async fn workday_dry_run_lists_steps_without_side_effects() {
        let (e, _d) = test_engine();
        let mut c = ProjectConfig::new("Shop", r"C:\Dev\shop");
        c.docker.enabled = true;
        c.workday.auto_open_ide = true;
        e.add_project(c).unwrap();
        let r = e
            .start_workday(
                Some("Journée classique"),
                true,
                false,
                &CancellationToken::new(),
            )
            .await
            .unwrap();
        let ids: Vec<&str> = r.report.steps.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(
            ids,
            ["prereqs", "docker", "git-shop", "start-shop", "ide-shop"]
        );
        assert!(
            e.store().current_workday().unwrap().is_none(),
            "aucune session en simulation"
        );
        assert!(r
            .report
            .steps
            .iter()
            .all(|s| s.status == devpilot_workflow::StepStatus::Simulated));
    }
}
