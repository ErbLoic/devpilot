//! Notifications GitHub / GitLab : vérification périodique (cache local,
//! déduplication) des événements utiles au développeur.

use crate::github::Forge;
use crate::Engine;
use devpilot_core::Result;
use devpilot_git::github::PrScope;
use devpilot_git::gitlab::MrScope;
use serde::{Deserialize, Serialize};

/// Catégories activables dans les préférences (`forge_notifications`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ForgeNotifSettings {
    pub enabled: bool,
    /// Intervalle de vérification en minutes (minimum 2, pour respecter les limites d'API).
    pub interval_minutes: u64,
    pub pipeline_failed: bool,
    pub pipeline_succeeded: bool,
    pub review_requested: bool,
    pub assigned_issue: bool,
    pub windows_toasts: bool,
}

impl Default for ForgeNotifSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            interval_minutes: 5,
            pipeline_failed: true,
            pipeline_succeeded: false,
            review_requested: true,
            assigned_issue: true,
            windows_toasts: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewNotification {
    pub level: String,
    pub source: String,
    pub title: String,
    pub body: String,
    pub url: Option<String>,
}

const KEY: &str = "forge_notifications";

impl Engine {
    pub fn forge_notif_settings(&self) -> Result<ForgeNotifSettings> {
        Ok(self.store().get_setting(KEY)?.unwrap_or_default())
    }

    pub fn save_forge_notif_settings(&self, s: &ForgeNotifSettings) -> Result<()> {
        let mut s = s.clone();
        s.interval_minutes = s.interval_minutes.max(2);
        self.store().set_setting(KEY, &s)
    }

    fn push(
        &self,
        out: &mut Vec<NewNotification>,
        level: &str,
        source: &str,
        title: String,
        body: String,
        url: Option<String>,
        dedup: String,
    ) -> Result<()> {
        if self
            .store()
            .notify(level, source, &title, &body, url.as_deref(), Some(&dedup))?
        {
            out.push(NewNotification {
                level: level.into(),
                source: source.into(),
                title,
                body,
                url,
            });
        }
        Ok(())
    }

    /// Vérifie GitHub et GitLab et enregistre les nouveautés (dédupliquées).
    /// Renvoie uniquement les notifications nouvelles. Les erreurs réseau d'une
    /// forge n'empêchent pas la vérification de l'autre.
    pub async fn poll_forges(&self) -> Result<Vec<NewNotification>> {
        let s = self.forge_notif_settings()?;
        let mut out = Vec::new();
        if !s.enabled {
            return Ok(out);
        }

        // --- GitHub --------------------------------------------------------
        if !self.store().forge_accounts("github")?.is_empty() {
            if let Ok(c) = self.github_client(None) {
                if s.review_requested {
                    if let Ok(prs) = c.pull_requests(PrScope::Review, "open", None).await {
                        for p in prs {
                            let repo = p.repository.clone().unwrap_or_default();
                            self.push(
                                &mut out,
                                "info",
                                "github",
                                format!("Revue demandée : {repo}#{}", p.number),
                                p.title.clone(),
                                Some(p.html_url.clone()),
                                format!("gh:review:{repo}:{}", p.number),
                            )?;
                        }
                    }
                }
                if s.assigned_issue {
                    if let Ok(issues) = c.issues(None, true, "open").await {
                        for i in issues {
                            let repo = i.repository().unwrap_or_default();
                            self.push(
                                &mut out,
                                "info",
                                "github",
                                format!("Ticket assigné : {repo}#{}", i.number),
                                i.title.clone(),
                                Some(i.html_url.clone()),
                                format!("gh:issue:{repo}:{}", i.number),
                            )?;
                        }
                    }
                }
            }
        }

        // --- GitLab --------------------------------------------------------
        let has_gitlab = !self.store().gitlab_accounts()?.is_empty();
        if has_gitlab {
            if let Ok(c) = self.gitlab_client(None) {
                if s.review_requested {
                    if let Ok(mrs) = c.merge_requests(MrScope::Review, "opened", None).await {
                        for m in mrs {
                            self.push(
                                &mut out,
                                "info",
                                "gitlab",
                                format!("Revue demandée : !{}", m.iid),
                                m.title.clone(),
                                Some(m.web_url.clone()),
                                format!("gl:review:{}:{}", m.project_id, m.iid),
                            )?;
                        }
                    }
                }
                if s.assigned_issue {
                    if let Ok(issues) = c.issues(true, "opened", None, None).await {
                        for i in issues {
                            self.push(
                                &mut out,
                                "info",
                                "gitlab",
                                format!("Ticket assigné : #{}", i.iid),
                                i.title.clone(),
                                Some(i.web_url.clone()),
                                format!("gl:issue:{}:{}", i.project_id, i.iid),
                            )?;
                        }
                    }
                }
            }
        }

        // --- Pipelines / Actions de la branche courante de chaque projet ----
        if s.pipeline_failed || s.pipeline_succeeded {
            for p in self.list_projects(false)? {
                let Some(forge) = self.forge_of(&p.config).await else {
                    continue;
                };
                let Ok(st) = self.git_for(&p.config).status().await else {
                    continue;
                };
                let Some(branch) = st.branch else { continue };
                match forge {
                    Forge::GitHub => {
                        let Ok((c, repo)) = self.github_repo_of(&p.config).await else {
                            continue;
                        };
                        if let Ok(runs) = c.workflow_runs(&repo, Some(&branch)).await {
                            if let Some(r) = runs.into_iter().find(|r| r.status == "completed") {
                                let st = r.effective_status();
                                let failed = matches!(
                                    st.as_str(),
                                    "failure" | "timed_out" | "startup_failure"
                                );
                                if (failed && s.pipeline_failed)
                                    || (st == "success" && s.pipeline_succeeded)
                                {
                                    self.push(
                                        &mut out,
                                        if failed { "error" } else { "info" },
                                        "github",
                                        format!(
                                            "{} : {} {}",
                                            p.slug,
                                            r.name.clone().unwrap_or_default(),
                                            if failed { "en échec" } else { "réussi" }
                                        ),
                                        format!("branche {branch}"),
                                        Some(r.html_url.clone()),
                                        format!(
                                            "gh:run:{}:{}:{st}",
                                            r.id,
                                            r.run_attempt.unwrap_or(1)
                                        ),
                                    )?;
                                }
                            }
                        }
                    }
                    Forge::GitLab if has_gitlab => {
                        let Ok((c, path)) = self.gitlab_project_of(&p.config).await else {
                            continue;
                        };
                        if let Ok(pls) = c.pipelines(&path, Some(&branch), None).await {
                            if let Some(pl) = pls.into_iter().find(|x| {
                                matches!(x.status.as_str(), "success" | "failed" | "canceled")
                            }) {
                                let failed = pl.status == "failed";
                                if (failed && s.pipeline_failed)
                                    || (pl.status == "success" && s.pipeline_succeeded)
                                {
                                    self.push(
                                        &mut out,
                                        if failed { "error" } else { "info" },
                                        "gitlab",
                                        format!(
                                            "{} : pipeline #{} {}",
                                            p.slug,
                                            pl.id,
                                            if failed { "en échec" } else { "réussi" }
                                        ),
                                        format!("branche {branch}"),
                                        Some(pl.web_url.clone()),
                                        format!("gl:pipeline:{}:{}", pl.id, pl.status),
                                    )?;
                                }
                            }
                        }
                    }
                    Forge::GitLab => {}
                }
            }
        }
        Ok(out)
    }
}
