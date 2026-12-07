//! Client GitLab REST v4.
//!
//! - Multi-instances (GitLab.com et Self-Managed), un token par compte stocké
//!   dans le Gestionnaire d'identifiants Windows (jamais en clair, jamais journalisé).
//! - TLS toujours vérifié ; les AC internes sont lues depuis le magasin de
//!   certificats Windows (rustls-native-certs) ; le proxy suit `HTTPS_PROXY`.
//! - Pagination explicite, aucune action à risque sans confirmation.

use devpilot_core::{DevPilotError, Result};
use devpilot_security::{require_confirmation, Risk};
use reqwest::{Method, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Clone)]
pub struct GitLab {
    base: String,
    token: String,
    http: reqwest::Client,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct User {
    pub id: u64,
    pub username: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Project {
    pub id: u64,
    pub path_with_namespace: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub web_url: String,
    #[serde(default)]
    pub default_branch: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MergeRequest {
    pub id: u64,
    pub iid: u64,
    pub project_id: u64,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    pub state: String,
    #[serde(default)]
    pub draft: bool,
    pub source_branch: String,
    pub target_branch: String,
    pub web_url: String,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub has_conflicts: bool,
    #[serde(default)]
    pub user_notes_count: u64,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub author: Option<User>,
    #[serde(default)]
    pub reviewers: Vec<User>,
    #[serde(default)]
    pub milestone: Option<Value>,
    #[serde(default)]
    pub head_pipeline: Option<Pipeline>,
    #[serde(default)]
    pub detailed_merge_status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Pipeline {
    pub id: u64,
    #[serde(default)]
    pub project_id: u64,
    pub status: String,
    #[serde(rename = "ref", default)]
    pub git_ref: String,
    #[serde(default)]
    pub sha: String,
    #[serde(default)]
    pub web_url: String,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub duration: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Job {
    pub id: u64,
    pub name: String,
    pub stage: String,
    pub status: String,
    #[serde(default)]
    pub duration: Option<f64>,
    #[serde(default)]
    pub web_url: String,
    #[serde(default)]
    pub allow_failure: bool,
    #[serde(default)]
    pub when: Option<String>,
    #[serde(default)]
    pub environment: Option<Value>,
    #[serde(default)]
    pub runner: Option<Value>,
}

impl Job {
    /// Un job associé à un environnement de déploiement exige une confirmation renforcée.
    pub fn is_deployment(&self) -> bool {
        self.environment.as_ref().is_some_and(|e| !e.is_null())
            || ["deploy", "release", "production", "prod"].iter().any(|k| {
                self.name.to_ascii_lowercase().contains(k)
                    || self.stage.to_ascii_lowercase().contains(k)
            })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Issue {
    pub id: u64,
    pub iid: u64,
    pub project_id: u64,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    pub state: String,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub web_url: String,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub assignees: Vec<User>,
    #[serde(default)]
    pub milestone: Option<Value>,
    #[serde(default)]
    pub time_stats: Option<Value>,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MrScope {
    Mine,
    Assigned,
    Review,
    All,
}

/// URL de base de l'instance : espaces, `/` final et suffixe `/api/v4`
/// éventuellement saisi par l'utilisateur sont retirés.
fn normalize_base(url: &str) -> String {
    let mut b = url.trim().trim_end_matches('/').to_string();
    for suffix in ["/api/v4", "/api"] {
        if b.to_ascii_lowercase().ends_with(suffix) {
            b.truncate(b.len() - suffix.len());
            b = b.trim_end_matches('/').to_string();
        }
    }
    b
}

/// Hôte intranet : nom court sans point (`https://serveur`), hors IP.
fn is_intranet_host(base: &str) -> bool {
    let host = base
        .split("://")
        .nth(1)
        .unwrap_or("")
        .split(['/', ':'])
        .next()
        .unwrap_or("");
    !host.is_empty() && !host.contains('.') && !host.starts_with('[')
}

/// Message d'erreur avec ses causes (reqwest masque la cause réelle :
/// certificat inconnu, DNS, refus de connexion…).
fn error_chain(e: &dyn std::error::Error) -> String {
    let mut s = e.to_string();
    let mut cur = e.source();
    while let Some(c) = cur {
        let t = c.to_string();
        if !s.contains(&t) {
            s.push_str(" : ");
            s.push_str(&t);
        }
        cur = c.source();
    }
    s
}

impl GitLab {
    pub fn new(base_url: &str, token: &str) -> Result<Self> {
        let base = normalize_base(base_url);
        if !(base.starts_with("https://") || base.starts_with("http://")) {
            return Err(DevPilotError::InvalidConfig(format!(
                "URL GitLab invalide : {base}"
            )));
        }
        let mut builder = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .user_agent(concat!("DevPilot/", env!("CARGO_PKG_VERSION")));
        if is_intranet_host(&base) {
            // Comme Windows (« ne pas utiliser le proxy pour les adresses
            // locales ») : un nom sans domaine n'est joignable qu'en direct,
            // le proxy de l'entreprise ne sait pas le résoudre.
            builder = builder.no_proxy();
        }
        let http = builder
            .build()
            .map_err(|e| DevPilotError::Network(e.to_string()))?;
        Ok(Self {
            base,
            token: token.to_string(),
            http,
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base
    }

    fn url(&self, path: &str) -> String {
        format!("{}/api/v4{}", self.base, path)
    }

    async fn request(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
    ) -> Result<reqwest::Response> {
        let mut req = self
            .http
            .request(method, self.url(path))
            .header("PRIVATE-TOKEN", &self.token)
            .query(query);
        if let Some(b) = body {
            req = req.json(&b);
        }
        let resp = req.send().await.map_err(|e| {
            let chain = error_chain(&e);
            let msg = if e.is_connect() {
                format!(
                    "connexion impossible à {} (VPN, proxy ou certificat ?) : {chain}",
                    self.base
                )
            } else if e.is_timeout() {
                format!("délai dépassé pour {}", self.base)
            } else {
                chain
            };
            DevPilotError::Network(devpilot_security::redact(&msg))
        })?;
        let status = resp.status();
        if status.is_success() {
            return Ok(resp);
        }
        // GitLab précise la cause d'un 401 dans `WWW-Authenticate`
        // (error_description="Token has expired", "Token was revoked"…).
        let www_auth = resp
            .headers()
            .get(reqwest::header::WWW_AUTHENTICATE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split("error_description=\"").nth(1))
            .and_then(|v| v.split('"').next())
            .map(str::to_string);
        let text = resp.text().await.unwrap_or_default();
        let detail = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.get("message").or(v.get("error")).map(|m| m.to_string()))
            .unwrap_or_else(|| text.chars().take(300).collect());
        Err(DevPilotError::GitLab(match status {
            StatusCode::UNAUTHORIZED => format!(
                "token refusé par {} (401) : {}",
                self.base,
                devpilot_security::redact(&www_auth.unwrap_or(detail))
            ),
            StatusCode::FORBIDDEN => format!("permission refusée (403) : {detail}"),
            StatusCode::NOT_FOUND => {
                format!("ressource introuvable ou non accessible (404) : {path}")
            }
            StatusCode::TOO_MANY_REQUESTS => {
                "limite de requêtes GitLab atteinte (429), réessayez plus tard".into()
            }
            s => format!("{s} : {detail}"),
        }))
    }

    async fn get<T: DeserializeOwned>(&self, path: &str, query: &[(&str, String)]) -> Result<T> {
        let r = self.request(Method::GET, path, query, None).await?;
        r.json()
            .await
            .map_err(|e| DevPilotError::GitLab(format!("réponse inattendue : {e}")))
    }

    async fn send<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<T> {
        let r = self.request(method, path, &[], body).await?;
        r.json()
            .await
            .map_err(|e| DevPilotError::GitLab(format!("réponse inattendue : {e}")))
    }

    /// Liste paginée (`per_page`, au plus `max_pages`).
    async fn list<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, String)],
        max_pages: u32,
    ) -> Result<Vec<T>> {
        let mut out = Vec::new();
        for page in 1..=max_pages.max(1) {
            let mut q = query.to_vec();
            q.push(("per_page", "50".into()));
            q.push(("page", page.to_string()));
            let r = self.request(Method::GET, path, &q, None).await?;
            let next = r
                .headers()
                .get("x-next-page")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            let mut items: Vec<T> = r
                .json()
                .await
                .map_err(|e| DevPilotError::GitLab(e.to_string()))?;
            out.append(&mut items);
            if next.is_empty() {
                break;
            }
        }
        Ok(out)
    }

    fn pid(project: &str) -> String {
        // id numérique ou chemin `groupe/projet` encodé.
        url::form_urlencoded::byte_serialize(project.as_bytes()).collect()
    }

    // ------------------------------------------------------------------ comptes

    pub async fn current_user(&self) -> Result<User> {
        self.get("/user", &[]).await
    }

    pub async fn version(&self) -> Result<Value> {
        self.get("/version", &[]).await
    }

    pub async fn project(&self, project: &str) -> Result<Project> {
        self.get(&format!("/projects/{}", Self::pid(project)), &[])
            .await
    }

    pub async fn projects(&self, search: Option<&str>) -> Result<Vec<Project>> {
        let mut q = vec![
            ("membership", "true".to_string()),
            ("order_by", "last_activity_at".into()),
            ("simple", "true".into()),
        ];
        if let Some(s) = search {
            q.push(("search", s.into()));
        }
        self.list("/projects", &q, 2).await
    }

    // --------------------------------------------------------- merge requests

    pub async fn merge_requests(
        &self,
        scope: MrScope,
        state: &str,
        project: Option<&str>,
    ) -> Result<Vec<MergeRequest>> {
        let mut q = vec![("state", state.to_string())];
        match scope {
            MrScope::Mine => q.push(("scope", "created_by_me".into())),
            MrScope::Assigned => q.push(("scope", "assigned_to_me".into())),
            MrScope::Review => {
                let me = self.current_user().await?;
                q.push(("reviewer_username", me.username));
                q.push(("scope", "all".into()));
            }
            MrScope::All => q.push(("scope", "all".into())),
        }
        let path = match project {
            Some(p) => format!("/projects/{}/merge_requests", Self::pid(p)),
            None => "/merge_requests".into(),
        };
        self.list(&path, &q, 2).await
    }

    pub async fn merge_request(&self, project: &str, iid: u64) -> Result<MergeRequest> {
        self.get(
            &format!("/projects/{}/merge_requests/{iid}", Self::pid(project)),
            &[],
        )
        .await
    }

    pub async fn mr_approvals(&self, project: &str, iid: u64) -> Result<Value> {
        self.get(
            &format!(
                "/projects/{}/merge_requests/{iid}/approvals",
                Self::pid(project)
            ),
            &[],
        )
        .await
    }

    pub async fn mr_discussions(&self, project: &str, iid: u64) -> Result<Vec<Value>> {
        self.list(
            &format!(
                "/projects/{}/merge_requests/{iid}/discussions",
                Self::pid(project)
            ),
            &[],
            3,
        )
        .await
    }

    pub async fn mr_changes(&self, project: &str, iid: u64) -> Result<Vec<Value>> {
        self.list(
            &format!(
                "/projects/{}/merge_requests/{iid}/diffs",
                Self::pid(project)
            ),
            &[],
            5,
        )
        .await
    }

    pub async fn create_merge_request(
        &self,
        project: &str,
        source: &str,
        target: &str,
        title: &str,
        description: &str,
        reviewer_ids: &[u64],
        labels: &[String],
        draft: bool,
    ) -> Result<MergeRequest> {
        let title = if draft && !title.starts_with("Draft:") {
            format!("Draft: {title}")
        } else {
            title.to_string()
        };
        self.send(
            Method::POST,
            &format!("/projects/{}/merge_requests", Self::pid(project)),
            Some(json!({
                "source_branch": source,
                "target_branch": target,
                "title": title,
                "description": description,
                "reviewer_ids": reviewer_ids,
                "labels": labels.join(","),
                "remove_source_branch": false,
            })),
        )
        .await
    }

    pub async fn update_merge_request(
        &self,
        project: &str,
        iid: u64,
        changes: Value,
    ) -> Result<MergeRequest> {
        self.send(
            Method::PUT,
            &format!("/projects/{}/merge_requests/{iid}", Self::pid(project)),
            Some(changes),
        )
        .await
    }

    pub async fn comment_merge_request(
        &self,
        project: &str,
        iid: u64,
        body: &str,
    ) -> Result<Value> {
        self.send(
            Method::POST,
            &format!(
                "/projects/{}/merge_requests/{iid}/notes",
                Self::pid(project)
            ),
            Some(json!({"body": body})),
        )
        .await
    }

    pub async fn approve(&self, project: &str, iid: u64) -> Result<Value> {
        self.send(
            Method::POST,
            &format!(
                "/projects/{}/merge_requests/{iid}/approve",
                Self::pid(project)
            ),
            None,
        )
        .await
    }

    /// Fusion : confirmation explicite ; GitLab applique ses propres règles
    /// (approbations, protections, pipeline). Aucun contournement.
    pub async fn merge(&self, project: &str, iid: u64, confirmed: bool) -> Result<MergeRequest> {
        require_confirmation(
            Risk::Destructive,
            confirmed,
            &format!("fusionner la MR !{iid}"),
        )?;
        self.send(
            Method::PUT,
            &format!(
                "/projects/{}/merge_requests/{iid}/merge",
                Self::pid(project)
            ),
            None,
        )
        .await
    }

    /// Templates de description du dépôt (`.gitlab/merge_request_templates`).
    pub async fn mr_templates(&self, project: &str) -> Result<Vec<Value>> {
        self.get(
            &format!("/projects/{}/templates/merge_requests", Self::pid(project)),
            &[],
        )
        .await
    }

    // ------------------------------------------------------------- pipelines

    pub async fn pipelines(
        &self,
        project: &str,
        git_ref: Option<&str>,
        status: Option<&str>,
    ) -> Result<Vec<Pipeline>> {
        let mut q = vec![("order_by", "id".to_string()), ("sort", "desc".into())];
        if let Some(r) = git_ref {
            q.push(("ref", r.into()));
        }
        if let Some(s) = status {
            q.push(("status", s.into()));
        }
        self.list(
            &format!("/projects/{}/pipelines", Self::pid(project)),
            &q,
            1,
        )
        .await
    }

    pub async fn pipeline(&self, project: &str, id: u64) -> Result<Pipeline> {
        self.get(
            &format!("/projects/{}/pipelines/{id}", Self::pid(project)),
            &[],
        )
        .await
    }

    pub async fn pipeline_jobs(&self, project: &str, id: u64) -> Result<Vec<Job>> {
        self.list(
            &format!("/projects/{}/pipelines/{id}/jobs", Self::pid(project)),
            &[("include_retried", "false".into())],
            4,
        )
        .await
    }

    pub async fn job(&self, project: &str, job: u64) -> Result<Job> {
        self.get(&format!("/projects/{}/jobs/{job}", Self::pid(project)), &[])
            .await
    }

    pub async fn job_log(&self, project: &str, job: u64) -> Result<String> {
        let r = self
            .request(
                Method::GET,
                &format!("/projects/{}/jobs/{job}/trace", Self::pid(project)),
                &[],
                None,
            )
            .await?;
        r.text()
            .await
            .map_err(|e| DevPilotError::Network(e.to_string()))
    }

    pub async fn retry_job(&self, project: &str, job: u64, confirmed: bool) -> Result<Job> {
        let j = self.job(project, job).await?;
        if j.is_deployment() {
            require_confirmation(
                Risk::Destructive,
                confirmed,
                &format!("relancer le job de déploiement `{}`", j.name),
            )?;
        }
        self.send(
            Method::POST,
            &format!("/projects/{}/jobs/{job}/retry", Self::pid(project)),
            None,
        )
        .await
    }

    /// Exécuter un job manuel : confirmation renforcée systématique s'il déploie.
    pub async fn play_job(&self, project: &str, job: u64, confirmed: bool) -> Result<Job> {
        let j = self.job(project, job).await?;
        let risk = if j.is_deployment() {
            Risk::Destructive
        } else {
            Risk::Sensitive
        };
        require_confirmation(
            risk,
            confirmed,
            &format!("exécuter le job manuel `{}`", j.name),
        )?;
        self.send(
            Method::POST,
            &format!("/projects/{}/jobs/{job}/play", Self::pid(project)),
            None,
        )
        .await
    }

    pub async fn retry_pipeline(
        &self,
        project: &str,
        id: u64,
        confirmed: bool,
    ) -> Result<Pipeline> {
        require_confirmation(
            Risk::Sensitive,
            confirmed,
            &format!("relancer le pipeline #{id}"),
        )?;
        self.send(
            Method::POST,
            &format!("/projects/{}/pipelines/{id}/retry", Self::pid(project)),
            None,
        )
        .await
    }

    pub async fn cancel_pipeline(
        &self,
        project: &str,
        id: u64,
        confirmed: bool,
    ) -> Result<Pipeline> {
        require_confirmation(
            Risk::Sensitive,
            confirmed,
            &format!("annuler le pipeline #{id}"),
        )?;
        self.send(
            Method::POST,
            &format!("/projects/{}/pipelines/{id}/cancel", Self::pid(project)),
            None,
        )
        .await
    }

    pub async fn trigger_pipeline(
        &self,
        project: &str,
        git_ref: &str,
        confirmed: bool,
    ) -> Result<Pipeline> {
        require_confirmation(
            Risk::Sensitive,
            confirmed,
            &format!("déclencher un pipeline sur {git_ref}"),
        )?;
        self.send(
            Method::POST,
            &format!("/projects/{}/pipeline", Self::pid(project)),
            Some(json!({"ref": git_ref})),
        )
        .await
    }

    /// Validation de `.gitlab-ci.yml` via CI Lint (contexte du projet).
    pub async fn ci_lint(&self, project: &str, content: &str) -> Result<Value> {
        self.send(
            Method::POST,
            &format!("/projects/{}/ci/lint", Self::pid(project)),
            Some(json!({"content": content})),
        )
        .await
    }

    // ---------------------------------------------------------------- issues

    pub async fn issues(
        &self,
        assigned_to_me: bool,
        state: &str,
        project: Option<&str>,
        search: Option<&str>,
    ) -> Result<Vec<Issue>> {
        let mut q = vec![
            ("state", state.to_string()),
            ("order_by", "updated_at".into()),
        ];
        q.push((
            "scope",
            if assigned_to_me {
                "assigned_to_me"
            } else {
                "all"
            }
            .into(),
        ));
        if let Some(s) = search {
            q.push(("search", s.into()));
        }
        let path = match project {
            Some(p) => format!("/projects/{}/issues", Self::pid(p)),
            None => "/issues".into(),
        };
        self.list(&path, &q, 2).await
    }

    pub async fn issue(&self, project: &str, iid: u64) -> Result<Issue> {
        self.get(
            &format!("/projects/{}/issues/{iid}", Self::pid(project)),
            &[],
        )
        .await
    }

    pub async fn create_issue(
        &self,
        project: &str,
        title: &str,
        description: &str,
        labels: &[String],
    ) -> Result<Issue> {
        self.send(
            Method::POST,
            &format!("/projects/{}/issues", Self::pid(project)),
            Some(json!({"title": title, "description": description, "labels": labels.join(",")})),
        )
        .await
    }

    pub async fn update_issue(&self, project: &str, iid: u64, changes: Value) -> Result<Issue> {
        self.send(
            Method::PUT,
            &format!("/projects/{}/issues/{iid}", Self::pid(project)),
            Some(changes),
        )
        .await
    }

    pub async fn comment_issue(&self, project: &str, iid: u64, body: &str) -> Result<Value> {
        self.send(
            Method::POST,
            &format!("/projects/{}/issues/{iid}/notes", Self::pid(project)),
            Some(json!({"body": body})),
        )
        .await
    }

    // -------------------------------------------------------------- registry

    pub async fn registry_repositories(&self, project: &str) -> Result<Vec<Value>> {
        self.list(
            &format!("/projects/{}/registry/repositories", Self::pid(project)),
            &[("tags_count", "true".into())],
            2,
        )
        .await
    }

    pub async fn registry_tags(&self, project: &str, repo_id: u64) -> Result<Vec<Value>> {
        self.list(
            &format!(
                "/projects/{}/registry/repositories/{repo_id}/tags",
                Self::pid(project)
            ),
            &[],
            2,
        )
        .await
    }

    // -------------------------------------------------------------- activité

    /// Événements de l'utilisateur depuis une date (rapport quotidien).
    pub async fn my_events_since(&self, after_date: &str) -> Result<Vec<Value>> {
        self.list("/events", &[("after", after_date.to_string())], 3)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_url_is_normalized() {
        for u in [
            "https://gitlab.interne",
            " https://gitlab.interne/ ",
            "https://gitlab.interne/api/v4",
            "https://gitlab.interne/api/v4/",
        ] {
            assert_eq!(normalize_base(u), "https://gitlab.interne");
        }
        assert_eq!(
            normalize_base("https://intra.local/gitlab/api/v4"),
            "https://intra.local/gitlab"
        );
    }

    #[test]
    fn short_hosts_are_intranet() {
        assert!(is_intranet_host("https://serveur"));
        assert!(is_intranet_host("https://serveur:8443/gitlab"));
        assert!(!is_intranet_host("https://gitlab.com"));
        assert!(!is_intranet_host("https://gitlab.exemple.lan"));
        assert!(!is_intranet_host("https://10.0.0.1"));
    }

    #[test]
    fn project_ids_are_encoded() {
        assert_eq!(
            GitLab::pid("groupe/sous-groupe/app"),
            "groupe%2Fsous-groupe%2Fapp"
        );
        assert_eq!(GitLab::pid("42"), "42");
    }

    #[test]
    fn deployment_detection() {
        let j = Job {
            name: "deploy:prod".into(),
            stage: "deploy".into(),
            ..Default::default()
        };
        assert!(j.is_deployment());
        let j = Job {
            name: "phpunit".into(),
            stage: "test".into(),
            ..Default::default()
        };
        assert!(!j.is_deployment());
    }

    #[test]
    fn rejects_bad_url() {
        assert!(GitLab::new("gitlab.example.com", "t").is_err());
        assert_eq!(
            GitLab::new("https://gitlab.example.com/", "t")
                .unwrap()
                .url("/user"),
            "https://gitlab.example.com/api/v4/user"
        );
    }

    #[tokio::test]
    async fn merge_requires_confirmation() {
        let g = GitLab::new("https://gitlab.invalid", "t").unwrap();
        assert!(matches!(
            g.merge("g/p", 1, false).await,
            Err(DevPilotError::ConfirmationRequired(_))
        ));
    }
}
