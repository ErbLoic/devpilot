//! Client GitHub REST (github.com et GitHub Enterprise Server).
//!
//! Mêmes principes que le client GitLab : token dans le Gestionnaire
//! d'identifiants Windows, TLS vérifié (magasin Windows), confirmation pour les
//! actions à risque, aucun contournement des règles de protection de branche.

use devpilot_core::{DevPilotError, Result};
use devpilot_security::{require_confirmation, Risk};
use reqwest::{Method, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Clone)]
pub struct GitHub {
    api: String,
    web: String,
    token: String,
    http: reqwest::Client,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct User {
    pub login: String,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Label {
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BranchRef {
    #[serde(rename = "ref")]
    pub name: String,
    #[serde(default)]
    pub sha: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    #[serde(default)]
    pub body: Option<String>,
    pub state: String,
    #[serde(default)]
    pub draft: bool,
    pub html_url: String,
    #[serde(default)]
    pub user: Option<User>,
    #[serde(default)]
    pub labels: Vec<Label>,
    #[serde(default)]
    pub head: Option<BranchRef>,
    #[serde(default)]
    pub base: Option<BranchRef>,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub merged_at: Option<String>,
    #[serde(default)]
    pub mergeable: Option<bool>,
    #[serde(default)]
    pub mergeable_state: Option<String>,
    #[serde(default)]
    pub comments: Option<u64>,
    #[serde(default)]
    pub requested_reviewers: Vec<User>,
    /// Dépôt `owner/repo` (renseigné pour les recherches multi-dépôts).
    #[serde(default)]
    pub repository: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WorkflowRun {
    pub id: u64,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub display_title: Option<String>,
    pub status: String,
    #[serde(default)]
    pub conclusion: Option<String>,
    #[serde(default)]
    pub head_branch: Option<String>,
    #[serde(default)]
    pub head_sha: String,
    #[serde(default)]
    pub event: String,
    pub html_url: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub run_attempt: Option<u64>,
}

impl WorkflowRun {
    /// Statut unifié : `queued`, `in_progress`, puis la conclusion (`success`, `failure`…).
    pub fn effective_status(&self) -> String {
        if self.status == "completed" {
            self.conclusion
                .clone()
                .unwrap_or_else(|| "completed".into())
        } else {
            self.status.clone()
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Job {
    pub id: u64,
    pub name: String,
    pub status: String,
    #[serde(default)]
    pub conclusion: Option<String>,
    #[serde(default)]
    pub html_url: Option<String>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub completed_at: Option<String>,
    #[serde(default)]
    pub steps: Vec<Value>,
}

impl Job {
    pub fn is_deployment(&self) -> bool {
        let n = self.name.to_ascii_lowercase();
        ["deploy", "release", "production", "prod"]
            .iter()
            .any(|k| n.contains(k))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Issue {
    pub number: u64,
    pub title: String,
    #[serde(default)]
    pub body: Option<String>,
    pub state: String,
    pub html_url: String,
    #[serde(default)]
    pub labels: Vec<Label>,
    #[serde(default)]
    pub assignees: Vec<User>,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub pull_request: Option<Value>,
    #[serde(default)]
    pub repository_url: Option<String>,
}

impl Issue {
    pub fn repository(&self) -> Option<String> {
        self.repository_url.as_ref().and_then(|u| {
            let mut parts = u.rsplit('/');
            let repo = parts.next()?;
            let owner = parts.next()?;
            Some(format!("{owner}/{repo}"))
        })
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PrScope {
    Mine,
    Review,
    Assigned,
    All,
}

impl GitHub {
    /// `host` : `github.com` ou l'hôte d'un GitHub Enterprise Server.
    pub fn new(host: &str, token: &str) -> Result<Self> {
        let host = host
            .trim()
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .trim_end_matches('/')
            .to_ascii_lowercase();
        if host.is_empty() || host.contains(['/', ' ']) {
            return Err(DevPilotError::InvalidConfig(format!(
                "hôte GitHub invalide : {host}"
            )));
        }
        let (api, web) = if host == "github.com" || host == "api.github.com" {
            (
                "https://api.github.com".to_string(),
                "https://github.com".to_string(),
            )
        } else {
            (format!("https://{host}/api/v3"), format!("https://{host}"))
        };
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .user_agent(concat!("DevPilot/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| DevPilotError::Network(e.to_string()))?;
        Ok(Self {
            api,
            web,
            token: token.to_string(),
            http,
        })
    }

    pub fn web_url(&self) -> &str {
        &self.web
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
            .request(method, format!("{}{}", self.api, path))
            .bearer_auth(&self.token)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .query(query);
        if let Some(b) = body {
            req = req.json(&b);
        }
        let resp = req.send().await.map_err(|e| {
            DevPilotError::Network(devpilot_security::redact(&if e.is_connect() {
                format!(
                    "connexion impossible à {} (réseau, proxy ou certificat ?) : {e}",
                    self.api
                )
            } else {
                e.to_string()
            }))
        })?;
        let status = resp.status();
        if status.is_success() {
            return Ok(resp);
        }
        let remaining = resp
            .headers()
            .get("x-ratelimit-remaining")
            .and_then(|v| v.to_str().ok())
            .map(String::from);
        let text = resp.text().await.unwrap_or_default();
        let detail = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.get("message").and_then(|m| m.as_str()).map(String::from))
            .unwrap_or_else(|| text.chars().take(300).collect());
        Err(DevPilotError::GitHub(match status {
            StatusCode::UNAUTHORIZED => "token invalide ou expiré (401)".into(),
            StatusCode::FORBIDDEN if remaining.as_deref() == Some("0") => {
                "limite de requêtes atteinte, réessayez plus tard".into()
            }
            StatusCode::FORBIDDEN if detail.contains("personal access token") => format!(
                "le token n'a pas accès en écriture à cette ressource (403) : vérifiez que le dépôt est sélectionné dans le token et que la permission correspondante (Issues, Pull requests, Actions) est en « Read and write » — {detail}"
            ),
            StatusCode::FORBIDDEN => format!("permission refusée (403) : {detail}"),
            StatusCode::NOT_FOUND => {
                format!("ressource introuvable ou non accessible (404) : {path}")
            }
            StatusCode::METHOD_NOT_ALLOWED
            | StatusCode::CONFLICT
            | StatusCode::UNPROCESSABLE_ENTITY => {
                format!("opération refusée l'opération : {detail}")
            }
            s => format!("{s} : {detail}"),
        }))
    }

    async fn get<T: DeserializeOwned>(&self, path: &str, query: &[(&str, String)]) -> Result<T> {
        self.request(Method::GET, path, query, None)
            .await?
            .json()
            .await
            .map_err(|e| DevPilotError::GitHub(format!("réponse inattendue : {e}")))
    }

    async fn send<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<T> {
        self.request(method, path, &[], body)
            .await?
            .json()
            .await
            .map_err(|e| DevPilotError::GitHub(format!("réponse inattendue : {e}")))
    }

    async fn send_empty(&self, method: Method, path: &str, body: Option<Value>) -> Result<()> {
        self.request(method, path, &[], body).await.map(|_| ())
    }

    fn repo(owner_repo: &str) -> Result<&str> {
        let ok = owner_repo.split('/').count() == 2
            && owner_repo
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'));
        if ok {
            Ok(owner_repo)
        } else {
            Err(DevPilotError::InvalidConfig(format!(
                "dépôt GitHub invalide : `{owner_repo}` (attendu owner/repo)"
            )))
        }
    }

    // ------------------------------------------------------------- compte

    pub async fn current_user(&self) -> Result<User> {
        self.get("/user", &[]).await
    }

    // ------------------------------------------------------- pull requests

    pub async fn pull_requests(
        &self,
        scope: PrScope,
        state: &str,
        repo: Option<&str>,
    ) -> Result<Vec<PullRequest>> {
        if scope == PrScope::All {
            let r = Self::repo(
                repo.ok_or_else(|| DevPilotError::InvalidConfig("dépôt requis".into()))?,
            )?;
            let state = if state == "merged" { "closed" } else { state };
            let mut prs: Vec<PullRequest> = self
                .get(
                    &format!("/repos/{r}/pulls"),
                    &[
                        ("state", state.into()),
                        ("per_page", "50".into()),
                        ("sort", "updated".into()),
                        ("direction", "desc".into()),
                    ],
                )
                .await?;
            for p in &mut prs {
                p.repository = Some(r.to_string());
            }
            return Ok(prs);
        }
        // Recherche multi-dépôts (comme les vues « Mes MR » de GitLab).
        let mut q = String::from("is:pr");
        match state {
            "open" | "opened" => q.push_str(" is:open"),
            "closed" => q.push_str(" is:closed is:unmerged"),
            "merged" => q.push_str(" is:merged"),
            _ => {}
        }
        q.push_str(match scope {
            PrScope::Mine => " author:@me",
            PrScope::Review => " review-requested:@me",
            PrScope::Assigned => " assignee:@me",
            PrScope::All => "",
        });
        if let Some(r) = repo {
            q.push_str(&format!(" repo:{}", Self::repo(r)?));
        }
        let res: Value = self
            .get(
                "/search/issues",
                &[
                    ("q", q),
                    ("per_page", "50".into()),
                    ("sort", "updated".into()),
                ],
            )
            .await?;
        Ok(res["items"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|it| {
                let issue: Issue = serde_json::from_value(it.clone()).unwrap_or_default();
                PullRequest {
                    number: issue.number,
                    repository: issue.repository(),
                    title: issue.title,
                    body: issue.body,
                    state: if it["pull_request"]["merged_at"].is_string() {
                        "merged".into()
                    } else {
                        issue.state
                    },
                    draft: it["draft"].as_bool().unwrap_or(false),
                    html_url: issue.html_url,
                    user: serde_json::from_value(it["user"].clone()).ok(),
                    labels: issue.labels,
                    updated_at: issue.updated_at,
                    comments: it["comments"].as_u64(),
                    ..Default::default()
                }
            })
            .collect())
    }

    pub async fn pull_request(&self, repo: &str, number: u64) -> Result<PullRequest> {
        let r = Self::repo(repo)?;
        let mut p: PullRequest = self.get(&format!("/repos/{r}/pulls/{number}"), &[]).await?;
        p.repository = Some(r.to_string());
        Ok(p)
    }

    pub async fn pr_reviews(&self, repo: &str, number: u64) -> Result<Vec<Value>> {
        self.get(
            &format!("/repos/{}/pulls/{number}/reviews", Self::repo(repo)?),
            &[],
        )
        .await
    }

    /// Fichiers modifiés d'une PR (avec le patch unifié de chacun).
    pub async fn pr_files(&self, repo: &str, number: u64) -> Result<Vec<Value>> {
        self.get(
            &format!("/repos/{}/pulls/{number}/files", Self::repo(repo)?),
            &[("per_page", "100".into())],
        )
        .await
    }

    /// Commentaires de conversation d'une PR ou d'un ticket.
    pub async fn comments(&self, repo: &str, number: u64) -> Result<Vec<Value>> {
        self.get(
            &format!("/repos/{}/issues/{number}/comments", Self::repo(repo)?),
            &[("per_page", "100".into())],
        )
        .await
    }

    pub async fn create_pull_request(
        &self,
        repo: &str,
        head: &str,
        base: &str,
        title: &str,
        body: &str,
        draft: bool,
    ) -> Result<PullRequest> {
        self.send(
            Method::POST,
            &format!("/repos/{}/pulls", Self::repo(repo)?),
            Some(
                json!({ "title": title, "head": head, "base": base, "body": body, "draft": draft }),
            ),
        )
        .await
    }

    pub async fn approve(&self, repo: &str, number: u64) -> Result<Value> {
        self.send(
            Method::POST,
            &format!("/repos/{}/pulls/{number}/reviews", Self::repo(repo)?),
            Some(json!({ "event": "APPROVE" })),
        )
        .await
    }

    pub async fn comment(&self, repo: &str, number: u64, body: &str) -> Result<Value> {
        self.send(
            Method::POST,
            &format!("/repos/{}/issues/{number}/comments", Self::repo(repo)?),
            Some(json!({ "body": body })),
        )
        .await
    }

    /// Fusion : confirmation explicite ; GitHub applique ses règles de protection.
    pub async fn merge(
        &self,
        repo: &str,
        number: u64,
        method: &str,
        confirmed: bool,
    ) -> Result<Value> {
        require_confirmation(
            Risk::Destructive,
            confirmed,
            &format!("fusionner la PR #{number}"),
        )?;
        if !["merge", "squash", "rebase"].contains(&method) {
            return Err(DevPilotError::Forbidden(format!(
                "méthode de fusion inconnue : {method}"
            )));
        }
        self.send(
            Method::PUT,
            &format!("/repos/{}/pulls/{number}/merge", Self::repo(repo)?),
            Some(json!({ "merge_method": method })),
        )
        .await
    }

    /// Recherche brute (`/search/issues`) : renvoie `(dépôt, numéro, titre)`.
    pub async fn search(&self, q: &str) -> Result<Vec<(String, u64, String)>> {
        let res: Value = self
            .get(
                "/search/issues",
                &[("q", q.to_string()), ("per_page", "50".into())],
            )
            .await?;
        Ok(res["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|it| {
                let i: Issue = serde_json::from_value(it.clone()).ok()?;
                Some((i.repository().unwrap_or_default(), i.number, i.title))
            })
            .collect())
    }

    // ------------------------------------------------------------- Actions

    pub async fn workflow_runs(
        &self,
        repo: &str,
        branch: Option<&str>,
    ) -> Result<Vec<WorkflowRun>> {
        let mut q = vec![("per_page", "30".to_string())];
        if let Some(b) = branch {
            q.push(("branch", b.into()));
        }
        let v: Value = self
            .get(&format!("/repos/{}/actions/runs", Self::repo(repo)?), &q)
            .await?;
        Ok(serde_json::from_value(v["workflow_runs"].clone()).unwrap_or_default())
    }

    pub async fn workflow_run(&self, repo: &str, id: u64) -> Result<WorkflowRun> {
        self.get(
            &format!("/repos/{}/actions/runs/{id}", Self::repo(repo)?),
            &[],
        )
        .await
    }

    pub async fn run_jobs(&self, repo: &str, id: u64) -> Result<Vec<Job>> {
        let v: Value = self
            .get(
                &format!("/repos/{}/actions/runs/{id}/jobs", Self::repo(repo)?),
                &[("per_page", "100".into())],
            )
            .await?;
        Ok(serde_json::from_value(v["jobs"].clone()).unwrap_or_default())
    }

    /// Logs d'un job (GitHub redirige vers un stockage signé ; le token n'est
    /// pas transmis à l'hôte de redirection).
    pub async fn job_log(&self, repo: &str, job: u64) -> Result<String> {
        let r = self
            .request(
                Method::GET,
                &format!("/repos/{}/actions/jobs/{job}/logs", Self::repo(repo)?),
                &[],
                None,
            )
            .await?;
        r.text()
            .await
            .map_err(|e| DevPilotError::Network(e.to_string()))
    }

    pub async fn rerun(
        &self,
        repo: &str,
        id: u64,
        failed_only: bool,
        confirmed: bool,
    ) -> Result<()> {
        require_confirmation(
            Risk::Sensitive,
            confirmed,
            &format!("relancer l'exécution #{id}"),
        )?;
        let path = if failed_only {
            "rerun-failed-jobs"
        } else {
            "rerun"
        };
        self.send_empty(
            Method::POST,
            &format!("/repos/{}/actions/runs/{id}/{path}", Self::repo(repo)?),
            None,
        )
        .await
    }

    pub async fn cancel_run(&self, repo: &str, id: u64, confirmed: bool) -> Result<()> {
        require_confirmation(
            Risk::Sensitive,
            confirmed,
            &format!("annuler l'exécution #{id}"),
        )?;
        self.send_empty(
            Method::POST,
            &format!("/repos/{}/actions/runs/{id}/cancel", Self::repo(repo)?),
            None,
        )
        .await
    }

    // -------------------------------------------------------------- issues

    /// Tickets (hors PR). Sans dépôt : tickets qui me sont assignés, tous dépôts.
    pub async fn issues(
        &self,
        repo: Option<&str>,
        assigned_to_me: bool,
        state: &str,
    ) -> Result<Vec<Issue>> {
        let state = match state {
            "opened" => "open",
            s => s,
        };
        let mut q = vec![
            ("state", state.to_string()),
            ("per_page", "50".into()),
            ("sort", "updated".into()),
        ];
        let list: Vec<Issue> = match repo {
            Some(r) => {
                if assigned_to_me {
                    let me = self.current_user().await?;
                    q.push(("assignee", me.login));
                }
                self.get(&format!("/repos/{}/issues", Self::repo(r)?), &q)
                    .await?
            }
            None => {
                q.push(("filter", "assigned".into()));
                self.get("/issues", &q).await?
            }
        };
        Ok(list
            .into_iter()
            .filter(|i| i.pull_request.is_none())
            .collect())
    }

    pub async fn issue(&self, repo: &str, number: u64) -> Result<Issue> {
        self.get(
            &format!("/repos/{}/issues/{number}", Self::repo(repo)?),
            &[],
        )
        .await
    }

    pub async fn create_issue(&self, repo: &str, title: &str, body: &str) -> Result<Issue> {
        self.send(
            Method::POST,
            &format!("/repos/{}/issues", Self::repo(repo)?),
            Some(json!({ "title": title, "body": body })),
        )
        .await
    }

    pub async fn set_issue_state(&self, repo: &str, number: u64, open: bool) -> Result<Issue> {
        self.send(
            Method::PATCH,
            &format!("/repos/{}/issues/{number}", Self::repo(repo)?),
            Some(json!({ "state": if open { "open" } else { "closed" } })),
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_urls() {
        assert_eq!(
            GitHub::new("github.com", "t").unwrap().api,
            "https://api.github.com"
        );
        let e = GitHub::new("https://github.entreprise.fr/", "t").unwrap();
        assert_eq!(e.api, "https://github.entreprise.fr/api/v3");
        assert_eq!(e.web_url(), "https://github.entreprise.fr");
        assert!(GitHub::new("a b", "t").is_err());
    }

    #[test]
    fn repo_validation() {
        assert!(GitHub::repo("ErbLoic/hub_perso").is_ok());
        assert!(GitHub::repo("owner").is_err());
        assert!(GitHub::repo("o/r?x=1").is_err());
    }

    #[test]
    fn run_status() {
        let r = WorkflowRun {
            status: "completed".into(),
            conclusion: Some("failure".into()),
            ..Default::default()
        };
        assert_eq!(r.effective_status(), "failure");
        let r = WorkflowRun {
            status: "in_progress".into(),
            ..Default::default()
        };
        assert_eq!(r.effective_status(), "in_progress");
        let i = Issue {
            repository_url: Some("https://api.github.com/repos/ErbLoic/hub_perso".into()),
            ..Default::default()
        };
        assert_eq!(i.repository().as_deref(), Some("ErbLoic/hub_perso"));
    }

    #[tokio::test]
    async fn merge_requires_confirmation() {
        let g = GitHub::new("github.com", "t").unwrap();
        assert!(matches!(
            g.merge("o/r", 1, "squash", false).await,
            Err(DevPilotError::ConfirmationRequired(_))
        ));
    }
}
