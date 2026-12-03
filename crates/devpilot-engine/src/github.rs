//! Intégration GitHub côté moteur (comptes, dépôt d'un projet, Start Issue,
//! Pull Request de la branche courante).

use crate::gitlab::{AccountStatus, IssueStart};
use crate::Engine;
use devpilot_config::ProjectConfig;
use devpilot_core::{DevPilotError, Result};
use devpilot_git::github::{GitHub, PullRequest, User};
use devpilot_git::{branch_name, parse_remote};
use devpilot_security::SecretStore;
use serde::{Deserialize, Serialize};

fn host_of(url: &str) -> String {
    url.trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

fn key(host: &str, user: &str) -> String {
    format!("github:{}:{}", host, user)
}

/// Forge hébergeant le dépôt d'un projet.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Forge {
    GitHub,
    GitLab,
}

impl Engine {
    pub async fn github_login(&self, host: &str, token: &str, make_default: bool) -> Result<User> {
        let host = host_of(host);
        let client = GitHub::new(&host, token)?;
        let user = client.current_user().await?;
        SecretStore::set(&key(&host, &user.login), token)?;
        let first = self.store().forge_accounts("github")?.is_empty();
        self.store()
            .add_forge_account("github", &host, &user.login, make_default || first)?;
        Ok(user)
    }

    pub fn github_logout(&self, host: &str, username: &str) -> Result<()> {
        let host = host_of(host);
        SecretStore::delete(&key(&host, username))?;
        self.store().remove_forge_account("github", &host, username)
    }

    pub async fn github_status(&self, verify: bool) -> Result<Vec<AccountStatus>> {
        let mut out = Vec::new();
        for a in self.store().forge_accounts("github")? {
            let token = SecretStore::get(&key(&a.url, &a.username)).ok().flatten();
            let mut st = AccountStatus {
                url: a.url.clone(),
                username: a.username.clone(),
                is_default: a.is_default,
                token_stored: token.is_some(),
                valid: None,
                error: None,
                version: None,
            };
            if let (true, Some(t)) = (verify, token) {
                match GitHub::new(&a.url, &t)?.current_user().await {
                    Ok(_) => st.valid = Some(true),
                    Err(e) => {
                        st.valid = Some(false);
                        st.error = Some(e.to_string());
                    }
                }
            }
            out.push(st);
        }
        Ok(out)
    }

    /// Client GitHub pour un hôte (par défaut : compte GitHub par défaut).
    pub fn github_client(&self, host: Option<&str>) -> Result<GitHub> {
        let accounts = self.store().forge_accounts("github")?;
        let acc = match host {
            Some(h) => {
                let h = host_of(h);
                accounts.iter().find(|a| a.url == h)
            }
            None => accounts.iter().find(|a| a.is_default).or(accounts.first()),
        }
        .ok_or_else(|| {
            DevPilotError::GitHub(match host {
                Some(h) => format!("aucun compte GitHub pour {h} : `devpilot github auth login`"),
                None => "aucun compte GitHub configuré : `devpilot github auth login`".into(),
            })
        })?;
        let token = SecretStore::get(&key(&acc.url, &acc.username))?.ok_or_else(|| {
            DevPilotError::GitHub(format!(
                "token GitHub absent pour {}@{}",
                acc.username, acc.url
            ))
        })?;
        GitHub::new(&acc.url, &token)
    }

    /// Forge du projet d'après son remote `origin` (ou sa configuration).
    pub async fn forge_of(&self, cfg: &ProjectConfig) -> Option<Forge> {
        if cfg.git.gitlab_project.is_some() {
            return Some(Forge::GitLab);
        }
        let st = self.git_for(cfg).status().await.ok()?;
        let remote = parse_remote(st.remote_url.as_deref()?)?;
        let github_hosts: Vec<String> = self
            .store()
            .forge_accounts("github")
            .ok()?
            .into_iter()
            .map(|a| a.url)
            .collect();
        if remote.host == "github.com" || github_hosts.contains(&remote.host) {
            Some(Forge::GitHub)
        } else {
            Some(Forge::GitLab)
        }
    }

    /// Client et dépôt `owner/repo` d'un projet hébergé sur GitHub.
    pub async fn github_repo_of(&self, cfg: &ProjectConfig) -> Result<(GitHub, String)> {
        let st = self.git_for(cfg).status().await?;
        let remote = st
            .remote_url
            .as_deref()
            .and_then(parse_remote)
            .ok_or_else(|| {
                DevPilotError::GitHub(format!("{} : aucun remote GitHub détecté", cfg.slug()))
            })?;
        Ok((self.github_client(Some(&remote.host))?, remote.path))
    }

    /// Start Issue GitHub : propose (`create = false`) puis crée la branche.
    pub async fn start_github_issue(
        &self,
        slug: &str,
        number: u64,
        kind: Option<&str>,
        create: bool,
    ) -> Result<IssueStart> {
        let cfg = self.project(slug)?;
        let (client, repo) = self.github_repo_of(&cfg).await?;
        let issue = client.issue(&repo, number).await?;
        let git = self.git_for(&cfg);
        let st = git.status().await?;
        let mut warnings = Vec::new();
        if !st.clean {
            warnings.push(format!("modifications locales non commitées ({} modifiés, {} non suivis) : elles suivront la nouvelle branche", st.modified + st.staged, st.untracked));
        }
        let kind = kind.unwrap_or(&cfg.git.default_branch_type);
        let branch = branch_name(&cfg.git.branch_template, kind, number, &issue.title);
        let base = format!(
            "origin/{}",
            st.default_branch.clone().unwrap_or_else(|| "main".into())
        );
        let mut created = false;
        if create {
            if let Err(e) = git.fetch().await {
                warnings.push(format!(
                    "fetch impossible ({e}) : la branche part des références locales"
                ));
            }
            if git
                .branches()
                .await?
                .iter()
                .any(|b| !b.remote && b.name == branch)
            {
                git.switch(&branch).await?;
                warnings.push("la branche existait déjà : elle a été sélectionnée".into());
            } else {
                git.create_branch(&branch, Some(&base)).await?;
                created = true;
            }
        }
        // Représentation commune avec GitLab pour la GUI et la CLI.
        let issue = devpilot_git::gitlab::Issue {
            iid: issue.number,
            title: issue.title,
            description: issue.body,
            state: issue.state,
            web_url: issue.html_url,
            labels: issue.labels.into_iter().map(|l| l.name).collect(),
            ..Default::default()
        };
        Ok(IssueStart {
            issue,
            branch,
            base,
            created,
            warnings,
        })
    }

    /// Pull Request pour la branche courante vers la branche par défaut.
    pub async fn create_pr_for_current_branch(
        &self,
        slug: &str,
        title: Option<String>,
        body: Option<String>,
        issue: Option<u64>,
        draft: bool,
        confirmed: bool,
    ) -> Result<PullRequest> {
        devpilot_security::require_confirmation(
            devpilot_security::Risk::Sensitive,
            confirmed,
            "créer une Pull Request",
        )?;
        let cfg = self.project(slug)?;
        let (client, repo) = self.github_repo_of(&cfg).await?;
        let st = self.git_for(&cfg).status().await?;
        let head = st
            .branch
            .clone()
            .ok_or_else(|| DevPilotError::InvalidConfig("HEAD détachée".into()))?;
        let base = st.default_branch.clone().unwrap_or_else(|| "main".into());
        if head == base {
            return Err(DevPilotError::InvalidConfig(format!(
                "la branche courante est la branche cible ({base})"
            )));
        }
        let mut body = body.unwrap_or_default();
        if let Some(n) = issue {
            body.push_str(&format!("\n\nCloses #{n}"));
        }
        let title = title
            .or_else(|| st.last_commit.map(|c| c.subject))
            .unwrap_or_else(|| head.clone());
        client
            .create_pull_request(&repo, &head, &base, &title, body.trim(), draft)
            .await
    }
}
