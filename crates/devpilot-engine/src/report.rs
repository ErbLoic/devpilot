//! Daily Report : résumé de journée à partir des données locales (et de GitLab
//! si un compte est configuré). Aucune surveillance intrusive.

use crate::Engine;
use chrono::{DateTime, Local, TimeZone, Utc};
use devpilot_core::Result;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DailyReport {
    pub since: DateTime<Utc>,
    pub commits: BTreeMap<String, Vec<String>>,
    pub branches: BTreeMap<String, String>,
    pub commands: usize,
    pub failed_commands: usize,
    pub tests_runs: usize,
    pub projects_used: Vec<String>,
    pub workdays: usize,
    pub notes: Vec<String>,
    pub gitlab: Option<GitLabActivity>,
    pub gitlab_error: Option<String>,
    #[serde(default)]
    pub github: Option<GitLabActivity>,
    #[serde(default)]
    pub github_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct GitLabActivity {
    pub merge_requests_opened: Vec<String>,
    pub merge_requests_merged: Vec<String>,
    pub merge_requests_reviewed: Vec<String>,
    pub issues_closed: Vec<String>,
    pub comments: usize,
    pub pushes: usize,
}

fn start_of_today() -> DateTime<Utc> {
    let midnight = Local::now()
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .expect("minuit");
    Local
        .from_local_datetime(&midnight)
        .single()
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(Utc::now)
}

impl Engine {
    pub async fn daily_report(&self, since: Option<DateTime<Utc>>) -> Result<DailyReport> {
        let since = since.unwrap_or_else(start_of_today);
        let mut r = DailyReport {
            since,
            ..Default::default()
        };
        let history = self.store().recent_commands(5000, Some(since))?;
        r.commands = history.len();
        r.failed_commands = history
            .iter()
            .filter(|h| h.exit_code.is_some_and(|c| c != 0))
            .count();
        r.tests_runs = history
            .iter()
            .filter(|h| {
                ["phpunit", "pest", "test", "vitest", "jest"]
                    .iter()
                    .any(|t| h.command.contains(t))
            })
            .count();
        let mut used: Vec<String> = history.iter().filter_map(|h| h.project.clone()).collect();
        r.workdays = self
            .store()
            .workdays(50, false)?
            .iter()
            .filter(|w| w.started_at >= since)
            .count();
        r.notes = self
            .store()
            .notes_since(since)?
            .into_iter()
            .map(|n| n.text)
            .collect();

        let since_iso = since.to_rfc3339();
        for p in self.list_projects(false)? {
            let git = self.git_for(&p.config);
            if let Ok(commits) = git.my_commits_since(&since_iso).await {
                if !commits.is_empty() {
                    used.push(p.slug.clone());
                    r.commits.insert(
                        p.slug.clone(),
                        commits.into_iter().map(|c| c.subject).collect(),
                    );
                }
            }
            if used.contains(&p.slug) {
                if let Ok(st) = git.status().await {
                    if let Some(b) = st.branch {
                        r.branches.insert(p.slug.clone(), b);
                    }
                }
            }
        }
        used.sort();
        used.dedup();
        r.projects_used = used;

        if !self.store().gitlab_accounts()?.is_empty() {
            match self.gitlab_activity(since).await {
                Ok(a) => r.gitlab = Some(a),
                Err(e) => r.gitlab_error = Some(e.to_string()),
            }
        }
        if !self.store().forge_accounts("github")?.is_empty() {
            match self.github_activity(since).await {
                Ok(a) => r.github = Some(a),
                Err(e) => r.github_error = Some(e.to_string()),
            }
        }
        Ok(r)
    }

    async fn github_activity(&self, since: DateTime<Utc>) -> Result<GitLabActivity> {
        let c = self.github_client(None)?;
        let d = since.with_timezone(&Local).format("%Y-%m-%d").to_string();
        let fmt = |v: Vec<(String, u64, String)>| {
            v.into_iter()
                .map(|(r, n, t)| format!("{t} ({r}#{n})"))
                .collect::<Vec<_>>()
        };
        let opened = fmt(c.search(&format!("is:pr author:@me created:>={d}")).await?);
        let merged = fmt(c.search(&format!("is:pr author:@me merged:>={d}")).await?);
        let reviewed = fmt(c
            .search(&format!("is:pr reviewed-by:@me -author:@me updated:>={d}"))
            .await?);
        let closed = fmt(c
            .search(&format!("is:issue assignee:@me closed:>={d}"))
            .await?);
        Ok(GitLabActivity {
            merge_requests_opened: opened,
            merge_requests_merged: merged,
            merge_requests_reviewed: reviewed,
            issues_closed: closed,
            comments: 0,
            pushes: 0,
        })
    }

    async fn gitlab_activity(&self, since: DateTime<Utc>) -> Result<GitLabActivity> {
        let client = self.gitlab_client(None)?;
        let after = (since - chrono::Duration::days(1))
            .format("%Y-%m-%d")
            .to_string();
        let events = client.my_events_since(&after).await?;
        let mut a = GitLabActivity::default();
        for e in events {
            let at = e["created_at"]
                .as_str()
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok());
            if at.is_some_and(|t| t.with_timezone(&Utc) < since) {
                continue;
            }
            let action = e["action_name"].as_str().unwrap_or_default();
            let target = e["target_type"].as_str().unwrap_or_default();
            let title = e["target_title"].as_str().unwrap_or_default().to_string();
            match (action, target) {
                ("opened", "MergeRequest") => a.merge_requests_opened.push(title),
                ("accepted", "MergeRequest") => a.merge_requests_merged.push(title),
                ("approved", "MergeRequest") => a.merge_requests_reviewed.push(title),
                ("closed", "Issue") => a.issues_closed.push(title),
                ("commented on", _) => a.comments += 1,
                (a2, _) if a2.starts_with("pushed") => a.pushes += 1,
                _ => {}
            }
        }
        Ok(a)
    }
}

impl DailyReport {
    /// Résumé « Daily stand-up » en Markdown, modifiable avant copie.
    pub fn to_markdown(&self) -> String {
        let mut s = String::new();
        s.push_str(&format!(
            "## Daily — {}\n\n",
            self.since.with_timezone(&Local).format("%d/%m/%Y")
        ));
        s.push_str("### Ce que j'ai fait\n");
        let mut any = false;
        for (p, commits) in &self.commits {
            let branch = self
                .branches
                .get(p)
                .map(|b| format!(" (`{b}`)"))
                .unwrap_or_default();
            s.push_str(&format!("- **{p}**{branch}\n"));
            for c in commits {
                s.push_str(&format!("  - {c}\n"));
            }
            any = true;
        }
        if let Some(g) = &self.gitlab {
            for t in &g.merge_requests_opened {
                s.push_str(&format!("- MR ouverte : {t}\n"));
                any = true;
            }
            for t in &g.merge_requests_merged {
                s.push_str(&format!("- MR fusionnée : {t}\n"));
                any = true;
            }
            for t in &g.merge_requests_reviewed {
                s.push_str(&format!("- MR relue : {t}\n"));
                any = true;
            }
            for t in &g.issues_closed {
                s.push_str(&format!("- Ticket fermé : {t}\n"));
                any = true;
            }
        }
        if let Some(g) = &self.github {
            for t in &g.merge_requests_opened {
                s.push_str(&format!(
                    "- PR ouverte : {t}
"
                ));
                any = true;
            }
            for t in &g.merge_requests_merged {
                s.push_str(&format!(
                    "- PR fusionnée : {t}
"
                ));
                any = true;
            }
            for t in &g.merge_requests_reviewed {
                s.push_str(&format!(
                    "- PR relue : {t}
"
                ));
                any = true;
            }
            for t in &g.issues_closed {
                s.push_str(&format!(
                    "- Ticket fermé : {t}
"
                ));
                any = true;
            }
        }
        for n in &self.notes {
            s.push_str(&format!("- {n}\n"));
            any = true;
        }
        if !any {
            s.push_str("- _(rien d'enregistré localement)_\n");
        }
        s.push_str("\n### Ce que je prévois aujourd'hui\n- \n\n### Blocages\n- Aucun\n\n");
        s.push_str(&format!(
            "_{} commande(s) exécutée(s) dont {} en échec, {} exécution(s) de tests._\n",
            self.commands, self.failed_commands, self.tests_runs
        ));
        if let Some(e) = &self.github_error {
            s.push_str(&format!(
                "
> GitHub indisponible : {e}
"
            ));
        }
        if let Some(e) = &self.gitlab_error {
            s.push_str(&format!("\n> GitLab indisponible : {e}\n"));
        }
        s
    }

    pub fn to_text(&self) -> String {
        self.to_markdown()
            .replace("### ", "")
            .replace("## ", "")
            .replace("**", "")
            .replace(['`', '_'], "")
    }
}
