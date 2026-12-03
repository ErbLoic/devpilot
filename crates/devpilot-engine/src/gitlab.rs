//! Intégration GitLab côté moteur : comptes, résolution du projet GitLab d'un
//! dépôt, workflows « Start Issue » et « Finish Issue ».

use crate::Engine;
use devpilot_config::ProjectConfig;
use devpilot_core::{DevPilotError, Result};
use devpilot_git::gitlab::{GitLab, Issue, MergeRequest, User};
use devpilot_git::{branch_name, parse_remote};
use devpilot_security::SecretStore;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountStatus {
    pub url: String,
    pub username: String,
    pub is_default: bool,
    pub token_stored: bool,
    pub valid: Option<bool>,
    pub error: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IssueStart {
    pub issue: Issue,
    pub branch: String,
    pub base: String,
    pub created: bool,
    pub warnings: Vec<String>,
}

fn host_of(url: &str) -> String {
    url.trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

impl Engine {
    /// Vérifie le token auprès de l'instance puis l'enregistre dans le
    /// Gestionnaire d'identifiants Windows.
    pub async fn gitlab_login(&self, url: &str, token: &str, make_default: bool) -> Result<User> {
        let url = url.trim_end_matches('/');
        let client = GitLab::new(url, token)?;
        let user = client.current_user().await?;
        SecretStore::set(
            &SecretStore::gitlab_key(&host_of(url), &user.username),
            token,
        )?;
        let first = self.store().gitlab_accounts()?.is_empty();
        self.store()
            .add_gitlab_account(url, &user.username, make_default || first)?;
        Ok(user)
    }

    pub fn gitlab_logout(&self, url: &str, username: &str) -> Result<()> {
        SecretStore::delete(&SecretStore::gitlab_key(&host_of(url), username))?;
        self.store()
            .remove_gitlab_account(url.trim_end_matches('/'), username)
    }

    pub async fn gitlab_status(&self, verify: bool) -> Result<Vec<AccountStatus>> {
        let mut out = Vec::new();
        for a in self.store().gitlab_accounts()? {
            let token = SecretStore::get(&SecretStore::gitlab_key(&host_of(&a.url), &a.username))
                .ok()
                .flatten();
            let mut st = AccountStatus {
                url: a.url.clone(),
                username: a.username.clone(),
                is_default: a.is_default,
                token_stored: token.is_some(),
                valid: None,
                error: None,
                version: None,
            };
            if verify {
                if let Some(t) = token {
                    match GitLab::new(&a.url, &t) {
                        Ok(c) => match c.current_user().await {
                            Ok(_) => {
                                st.valid = Some(true);
                                st.version = c
                                    .version()
                                    .await
                                    .ok()
                                    .and_then(|v| v["version"].as_str().map(String::from));
                            }
                            Err(e) => {
                                st.valid = Some(false);
                                st.error = Some(e.to_string());
                            }
                        },
                        Err(e) => st.error = Some(e.to_string()),
                    }
                }
            }
            out.push(st);
        }
        Ok(out)
    }

    /// Client pour une instance (par URL ou hôte), sinon le compte par défaut.
    pub fn gitlab_client(&self, instance: Option<&str>) -> Result<GitLab> {
        let accounts = self.store().gitlab_accounts()?;
        let acc = match instance {
            Some(i) => {
                let h = host_of(i);
                accounts.iter().find(|a| host_of(&a.url) == h)
            }
            None => accounts.iter().find(|a| a.is_default).or(accounts.first()),
        }
        .ok_or_else(|| {
            DevPilotError::GitLab(match instance {
                Some(i) => {
                    format!("aucun compte configuré pour {i} : `devpilot gitlab auth login`")
                }
                None => "aucun compte GitLab configuré : `devpilot gitlab auth login`".into(),
            })
        })?;
        let token = SecretStore::get(&SecretStore::gitlab_key(&host_of(&acc.url), &acc.username))?
            .ok_or_else(|| {
                DevPilotError::GitLab(format!("token absent pour {}@{}", acc.username, acc.url))
            })?;
        GitLab::new(&acc.url, &token)
    }

    /// Instance et chemin GitLab d'un projet (configuration ou remote `origin`).
    pub async fn gitlab_project_of(&self, cfg: &ProjectConfig) -> Result<(GitLab, String)> {
        if let Some(p) = &cfg.git.gitlab_project {
            return Ok((
                self.gitlab_client(cfg.git.gitlab_instance.as_deref())?,
                p.clone(),
            ));
        }
        let st = self.git_for(cfg).status().await?;
        let remote = st
            .remote_url
            .as_deref()
            .and_then(parse_remote)
            .ok_or_else(|| {
                DevPilotError::GitLab(format!("{} : aucun remote GitLab détecté", cfg.slug()))
            })?;
        let instance = cfg
            .git
            .gitlab_instance
            .clone()
            .unwrap_or_else(|| remote.instance_url());
        Ok((self.gitlab_client(Some(&instance))?, remote.path))
    }

    /// Start Issue : vérifie le dépôt, récupère les références, propose puis crée
    /// la branche. `create = false` → simple proposition (aucune modification).
    pub async fn start_issue(
        &self,
        slug: &str,
        iid: u64,
        kind: Option<&str>,
        create: bool,
    ) -> Result<IssueStart> {
        let cfg = self.project(slug)?;
        let (client, path) = self.gitlab_project_of(&cfg).await?;
        let issue = client.issue(&path, iid).await?;
        let git = self.git_for(&cfg);
        let mut warnings = Vec::new();
        let st = git.status().await?;
        if !st.is_repo {
            return Err(DevPilotError::InvalidConfig(format!(
                "{} n'est pas un dépôt Git",
                cfg.project.path
            )));
        }
        if !st.clean {
            warnings.push(format!(
                "modifications locales non commitées ({} modifiés, {} non suivis) : elles suivront la nouvelle branche",
                st.modified + st.staged, st.untracked
            ));
        }
        let kind = kind.unwrap_or(&cfg.git.default_branch_type);
        let branch = branch_name(&cfg.git.branch_template, kind, iid, &issue.title);
        let default = st.default_branch.clone().unwrap_or_else(|| "main".into());
        let base = format!("origin/{default}");
        let mut created = false;
        if create {
            if let Err(e) = git.fetch().await {
                warnings.push(format!(
                    "fetch impossible ({e}) : la branche part des références locales"
                ));
            }
            let exists = git
                .branches()
                .await?
                .iter()
                .any(|b| !b.remote && b.name == branch);
            if exists {
                git.switch(&branch).await?;
                warnings.push("la branche existait déjà : elle a été sélectionnée".into());
            } else {
                git.create_branch(&branch, Some(&base)).await?;
                created = true;
            }
        }
        Ok(IssueStart {
            issue,
            branch,
            base,
            created,
            warnings,
        })
    }

    /// Finish Issue : prépare une Merge Request pour la branche courante
    /// (après commit/push validés par l'utilisateur).
    pub async fn create_mr_for_current_branch(
        &self,
        slug: &str,
        title: Option<String>,
        description: Option<String>,
        issue_iid: Option<u64>,
        reviewer_ids: &[u64],
        draft: bool,
        confirmed: bool,
    ) -> Result<MergeRequest> {
        devpilot_security::require_confirmation(
            devpilot_security::Risk::Sensitive,
            confirmed,
            "créer une Merge Request",
        )?;
        let cfg = self.project(slug)?;
        let (client, path) = self.gitlab_project_of(&cfg).await?;
        let st = self.git_for(&cfg).status().await?;
        let source = st
            .branch
            .clone()
            .ok_or_else(|| DevPilotError::InvalidConfig("HEAD détachée".into()))?;
        let target = st.default_branch.clone().unwrap_or_else(|| "main".into());
        if source == target {
            return Err(DevPilotError::InvalidConfig(format!(
                "la branche courante est la branche cible ({target})"
            )));
        }
        let mut desc = description.unwrap_or_default();
        if let Some(iid) = issue_iid {
            desc.push_str(&format!("\n\nCloses #{iid}"));
        }
        let title = title
            .or_else(|| st.last_commit.map(|c| c.subject))
            .unwrap_or_else(|| source.clone());
        client
            .create_merge_request(
                &path,
                &source,
                &target,
                &title,
                desc.trim(),
                reviewer_ids,
                &[],
                draft,
            )
            .await
    }
}
