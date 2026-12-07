//! Opérations Git locales.

use crate::remote::{parse_remote, RemoteRef};
use devpilot_core::{DevPilotError, NullSink, Result};
use devpilot_executor::{CancellationToken, CommandExecutor, CommandOutput, CommandSpec};
use devpilot_security::{require_confirmation, Risk};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RepoStatus {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub detached: bool,
    pub upstream: Option<String>,
    pub default_branch: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub staged: u32,
    pub modified: u32,
    pub untracked: u32,
    pub conflicts: u32,
    pub stashes: u32,
    pub clean: bool,
    pub last_commit: Option<CommitInfo>,
    pub remote_url: Option<String>,
    pub remote: Option<RemoteRef>,
    pub files: Vec<FileChange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileChange {
    pub path: String,
    /// Code XY de `git status` (ex. `M.`, `.M`, `??`, `UU`).
    pub code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitInfo {
    pub hash: String,
    pub author: String,
    pub date: String,
    pub subject: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphRef {
    pub name: String,
    /// `head`, `local`, `remote` ou `tag`.
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphCommit {
    pub hash: String,
    pub parents: Vec<String>,
    pub refs: Vec<GraphRef>,
    pub author: String,
    pub date: String,
    pub subject: String,
}

/// Analyse la sortie de `git log --format=%H␟%P␟%D␟%an␟%aI␟%s`.
/// `remotes` : noms des remotes (`origin`…) pour distinguer branches locales et distantes.
pub fn parse_graph(text: &str, remotes: &[String]) -> Vec<GraphCommit> {
    text.lines()
        .filter_map(|l| {
            let p: Vec<&str> = l.splitn(6, SEP).collect();
            if p.len() < 6 {
                return None;
            }
            let mut refs = Vec::new();
            for r in p[2].split(", ").map(str::trim).filter(|r| !r.is_empty()) {
                if let Some(b) = r.strip_prefix("HEAD -> ") {
                    refs.push(GraphRef {
                        name: b.into(),
                        kind: "head".into(),
                    });
                } else if r == "HEAD" {
                    refs.push(GraphRef {
                        name: "HEAD".into(),
                        kind: "head".into(),
                    });
                } else if let Some(t) = r.strip_prefix("tag: ") {
                    refs.push(GraphRef {
                        name: t.into(),
                        kind: "tag".into(),
                    });
                } else if r.ends_with("/HEAD") {
                    continue;
                } else if remotes.iter().any(|rm| r.starts_with(&format!("{rm}/"))) {
                    refs.push(GraphRef {
                        name: r.into(),
                        kind: "remote".into(),
                    });
                } else {
                    refs.push(GraphRef {
                        name: r.into(),
                        kind: "local".into(),
                    });
                }
            }
            Some(GraphCommit {
                hash: p[0].into(),
                parents: p[1].split_whitespace().map(String::from).collect(),
                refs,
                author: p[3].into(),
                date: p[4].into(),
                subject: p[5].into(),
            })
        })
        .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BranchInfo {
    pub name: String,
    pub current: bool,
    pub remote: bool,
    pub upstream: Option<String>,
    pub last_commit_date: String,
}

/// Dépôt Git manipulé via le `git` de l'environnement du projet.
#[derive(Clone)]
pub struct Git {
    exec: Arc<dyn CommandExecutor>,
    dir: String,
}

const SEP: char = '\u{1f}';

impl Git {
    pub fn new(exec: Arc<dyn CommandExecutor>, dir: impl Into<String>) -> Self {
        Self {
            exec,
            dir: dir.into(),
        }
    }

    pub fn dir(&self) -> &str {
        &self.dir
    }

    pub fn spec<I, S>(&self, args: I) -> CommandSpec
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        CommandSpec::new("git")
            .args(["-c", "core.quotepath=off", "-c", "color.ui=never"])
            .args(args)
            .cwd(self.dir.clone())
            .env("GIT_TERMINAL_PROMPT", "0")
            .timeout(Duration::from_secs(120))
            .label("git")
    }

    async fn run(&self, spec: CommandSpec) -> Result<CommandOutput> {
        self.exec
            .run(&spec, &NullSink, &CancellationToken::new())
            .await
    }

    async fn ok<I, S>(&self, args: I) -> Result<String>
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        Ok(self.run(self.spec(args)).await?.into_result()?.stdout)
    }

    pub async fn status(&self) -> Result<RepoStatus> {
        let out = self
            .run(self.spec(["status", "--porcelain=v2", "--branch"]))
            .await?;
        if !out.success() {
            if out.stderr.contains("not a git repository") {
                return Ok(RepoStatus::default());
            }
            return Err(out.into_result().unwrap_err());
        }
        let mut st = parse_status(&out.stdout);
        st.is_repo = true;

        let (stash, last, remote, head) = tokio::join!(
            self.run(self.spec(["stash", "list"])),
            self.run(self.spec(["log", "-1", &format!("--format=%H{SEP}%an{SEP}%aI{SEP}%s")])),
            self.run(self.spec(["remote", "get-url", "origin"])),
            self.run(self.spec(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])),
        );
        if let Ok(o) = stash {
            st.stashes = o.stdout.lines().filter(|l| !l.is_empty()).count() as u32;
        }
        if let Ok(o) = last {
            st.last_commit = parse_commits(&o.stdout).into_iter().next();
        }
        if let Ok(o) = remote {
            if o.success() {
                let url = o.stdout.trim().to_string();
                st.remote = parse_remote(&url);
                st.remote_url = Some(devpilot_security::redact(&url));
            }
        }
        if let Ok(o) = head {
            if o.success() {
                st.default_branch = Some(o.stdout.trim().trim_start_matches("origin/").to_string());
            }
        }
        Ok(st)
    }

    pub async fn fetch(&self) -> Result<String> {
        let out = self
            .run(
                self.spec(["fetch", "--all", "--tags"])
                    .timeout(Duration::from_secs(300)),
            )
            .await?
            .into_result()?;
        Ok(out.stderr)
    }

    /// `pull --ff-only` : jamais de merge implicite.
    pub async fn pull(&self) -> Result<String> {
        let out = self
            .run(
                self.spec(["pull", "--ff-only"])
                    .timeout(Duration::from_secs(300)),
            )
            .await?
            .into_result()?;
        Ok(out.stdout + &out.stderr)
    }

    /// Push sans force. Publie du code : confirmation requise.
    pub async fn push(&self, set_upstream: bool, confirmed: bool) -> Result<String> {
        require_confirmation(
            Risk::Sensitive,
            confirmed,
            "pousser la branche vers le remote",
        )?;
        let mut args = vec!["push"];
        if set_upstream {
            args.extend(["--set-upstream", "origin", "HEAD"]);
        }
        let out = self
            .run(self.spec(args).timeout(Duration::from_secs(300)))
            .await?
            .into_result()?;
        Ok(out.stdout + &out.stderr)
    }

    pub async fn branches(&self) -> Result<Vec<BranchInfo>> {
        let fmt = format!(
            "--format=%(HEAD){SEP}%(refname){SEP}%(upstream:short){SEP}%(committerdate:iso8601)"
        );
        let out = self
            .ok([
                "for-each-ref",
                "--sort=-committerdate",
                &fmt,
                "refs/heads",
                "refs/remotes",
            ])
            .await?;
        Ok(out
            .lines()
            .filter_map(|l| {
                let p: Vec<&str> = l.split(SEP).collect();
                if p.len() < 4 || p[1].ends_with("/HEAD") {
                    return None;
                }
                let remote = p[1].starts_with("refs/remotes/");
                Some(BranchInfo {
                    current: p[0] == "*",
                    name: p[1]
                        .trim_start_matches("refs/heads/")
                        .trim_start_matches("refs/remotes/")
                        .to_string(),
                    remote,
                    upstream: (!p[2].is_empty()).then(|| p[2].to_string()),
                    last_commit_date: p[3].to_string(),
                })
            })
            .collect())
    }

    pub async fn log(&self, limit: usize) -> Result<Vec<CommitInfo>> {
        let out = self
            .ok([
                "log",
                &format!("-{limit}"),
                &format!("--format=%H{SEP}%an{SEP}%aI{SEP}%s"),
            ])
            .await?;
        Ok(parse_commits(&out))
    }

    /// Commits de l'auteur configuré depuis une date (rapport quotidien).
    pub async fn my_commits_since(&self, since_iso: &str) -> Result<Vec<CommitInfo>> {
        let email = self.ok(["config", "user.email"]).await.unwrap_or_default();
        let email = email.trim();
        let mut args = vec![
            "log".to_string(),
            "--all".into(),
            format!("--since={since_iso}"),
            format!("--format=%H{SEP}%an{SEP}%aI{SEP}%s"),
        ];
        if !email.is_empty() {
            args.push(format!("--author={email}"));
        }
        Ok(parse_commits(&self.ok(args).await?))
    }

    /// Historique de toutes les branches (locales et distantes) pour le graphe.
    pub async fn graph(&self, limit: usize) -> Result<Vec<GraphCommit>> {
        let out = self
            .ok([
                "log".to_string(),
                "--all".into(),
                "--topo-order".into(),
                format!("-{}", limit.clamp(1, 2000)),
                format!("--format=%H{SEP}%P{SEP}%D{SEP}%an{SEP}%aI{SEP}%s"),
            ])
            .await?;
        let remotes: Vec<String> = self
            .ok(["remote"])
            .await
            .unwrap_or_default()
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        Ok(parse_graph(&out, &remotes))
    }

    /// Détail d'un commit : métadonnées et fichiers modifiés (`--stat`).
    pub async fn show(&self, hash: &str) -> Result<String> {
        if hash.len() < 4 || hash.len() > 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(DevPilotError::InvalidConfig(format!(
                "hash de commit invalide : {hash}"
            )));
        }
        self.ok(["show", "--stat", "--format=fuller", "--no-color", hash])
            .await
    }

    pub async fn tags(&self) -> Result<Vec<String>> {
        Ok(self
            .ok(["tag", "--sort=-creatordate"])
            .await?
            .lines()
            .map(String::from)
            .collect())
    }

    pub async fn remotes(&self) -> Result<Vec<(String, String)>> {
        Ok(self
            .ok(["remote", "-v"])
            .await?
            .lines()
            .filter(|l| l.ends_with("(fetch)"))
            .filter_map(|l| {
                let mut it = l.split_whitespace();
                Some((
                    it.next()?.to_string(),
                    devpilot_security::redact(it.next()?),
                ))
            })
            .collect())
    }

    pub async fn diff(&self, staged: bool, path: Option<&str>) -> Result<String> {
        let mut args = vec!["diff".to_string(), "--no-ext-diff".into()];
        if staged {
            args.push("--cached".into());
        }
        if let Some(p) = path {
            args.push("--".into());
            args.push(p.into());
        }
        self.ok(args).await
    }

    pub async fn switch(&self, branch: &str) -> Result<()> {
        validate_branch(branch)?;
        self.ok(["switch", branch]).await.map(|_| ())
    }

    pub async fn create_branch(&self, name: &str, from: Option<&str>) -> Result<()> {
        validate_branch(name)?;
        let mut args = vec!["switch", "--no-track", "--create", name];
        if let Some(f) = from {
            validate_branch(f)?;
            args.push(f);
        }
        self.ok(args).await.map(|_| ())
    }

    /// Suppression avec `-d` (refuse si la branche n'est pas fusionnée).
    pub async fn delete_branch(&self, name: &str, confirmed: bool) -> Result<()> {
        validate_branch(name)?;
        require_confirmation(
            Risk::Sensitive,
            confirmed,
            &format!("supprimer la branche {name}"),
        )?;
        self.ok(["branch", "-d", name]).await.map(|_| ())
    }

    pub async fn stage(&self, paths: &[String]) -> Result<()> {
        let mut args = vec!["add".to_string(), "--".into()];
        args.extend(paths.iter().cloned());
        self.ok(args).await.map(|_| ())
    }

    pub async fn unstage(&self, paths: &[String]) -> Result<()> {
        let mut args = vec!["restore".to_string(), "--staged".into(), "--".into()];
        args.extend(paths.iter().cloned());
        self.ok(args).await.map(|_| ())
    }

    pub async fn commit(&self, message: &str, amend: bool, confirmed: bool) -> Result<String> {
        if message.trim().is_empty() {
            return Err(DevPilotError::InvalidConfig(
                "message de commit vide".into(),
            ));
        }
        let mut args = vec!["commit".to_string(), "-m".into(), message.into()];
        if amend {
            require_confirmation(
                Risk::Sensitive,
                confirmed,
                "réécrire le dernier commit (amend)",
            )?;
            args.push("--amend".into());
        }
        self.ok(args).await
    }

    pub async fn stash(&self, op: &str, message: Option<&str>) -> Result<String> {
        let args: Vec<String> = match op {
            "push" => {
                let mut a = vec![
                    "stash".to_string(),
                    "push".into(),
                    "--include-untracked".into(),
                ];
                if let Some(m) = message {
                    a.extend(["-m".into(), m.into()]);
                }
                a
            }
            "pop" | "apply" | "list" => vec!["stash".into(), op.into()],
            _ => {
                return Err(DevPilotError::Forbidden(format!(
                    "opération stash inconnue : {op}"
                )))
            }
        };
        self.ok(args).await
    }

    /// Merge, rebase, cherry-pick : modifient l'historique local, confirmation requise.
    pub async fn integrate(&self, op: &str, target: &str, confirmed: bool) -> Result<String> {
        if !["merge", "rebase", "cherry-pick"].contains(&op) {
            return Err(DevPilotError::Forbidden(op.into()));
        }
        validate_branch(target)?;
        require_confirmation(Risk::Sensitive, confirmed, &format!("{op} {target}"))?;
        let out = self.run(self.spec([op, target])).await?;
        out.into_result().map(|o| o.stdout)
    }

    /// Opération en cours (`merge`, `rebase`, `cherry-pick`), p. ex. après un conflit.
    pub async fn operation_in_progress(&self) -> Result<Option<String>> {
        for (marker, op) in [
            ("rebase-merge", "rebase"),
            ("rebase-apply", "rebase"),
            ("MERGE_HEAD", "merge"),
            ("CHERRY_PICK_HEAD", "cherry-pick"),
        ] {
            let p = self.ok(["rev-parse", "--git-path", marker]).await?;
            let path = std::path::Path::new(&self.dir).join(p.trim());
            if path.exists() {
                return Ok(Some(op.to_string()));
            }
        }
        Ok(None)
    }

    /// Annule (`abort`) ou poursuit (`continue`) l'opération en cours.
    pub async fn finish_operation(&self, how: &str) -> Result<String> {
        if !["abort", "continue"].contains(&how) {
            return Err(DevPilotError::Forbidden(how.into()));
        }
        let op = self.operation_in_progress().await?.ok_or_else(|| {
            DevPilotError::InvalidConfig("aucun merge, rebase ou cherry-pick en cours".into())
        })?;
        // core.editor=true : garde le message proposé sans ouvrir d'éditeur.
        self.ok([
            "-c".to_string(),
            "core.editor=true".into(),
            op,
            format!("--{how}"),
        ])
        .await
    }

    pub async fn clone_into(exec: Arc<dyn CommandExecutor>, url: &str, dest: &str) -> Result<()> {
        if url.starts_with('-') || dest.starts_with('-') {
            return Err(DevPilotError::Forbidden("argument invalide".into()));
        }
        let spec = CommandSpec::new("git")
            .args(["clone", "--", url, dest])
            .env("GIT_TERMINAL_PROMPT", "0")
            .timeout(Duration::from_secs(1800));
        exec.run(&spec, &NullSink, &CancellationToken::new())
            .await?
            .into_result()
            .map(|_| ())
    }
}

fn validate_branch(b: &str) -> Result<()> {
    let bad = b.is_empty()
        || b.starts_with('-')
        || b.contains("..")
        || b.ends_with('/')
        || b.ends_with(".lock")
        || b.chars()
            .any(|c| c.is_whitespace() || c.is_control() || "~^:?*[\\".contains(c));
    if bad {
        Err(DevPilotError::InvalidConfig(format!(
            "nom de branche invalide : `{b}`"
        )))
    } else {
        Ok(())
    }
}

pub fn parse_status(text: &str) -> RepoStatus {
    let mut st = RepoStatus::default();
    for line in text.lines() {
        if let Some(h) = line.strip_prefix("# branch.head ") {
            if h == "(detached)" {
                st.detached = true;
            } else {
                st.branch = Some(h.to_string());
            }
        } else if let Some(u) = line.strip_prefix("# branch.upstream ") {
            st.upstream = Some(u.to_string());
        } else if let Some(ab) = line.strip_prefix("# branch.ab ") {
            for part in ab.split_whitespace() {
                if let Some(a) = part.strip_prefix('+') {
                    st.ahead = a.parse().unwrap_or(0);
                } else if let Some(b) = part.strip_prefix('-') {
                    st.behind = b.parse().unwrap_or(0);
                }
            }
        } else if line.starts_with("1 ") || line.starts_with("2 ") {
            let parts: Vec<&str> = line
                .splitn(if line.starts_with('1') { 9 } else { 10 }, ' ')
                .collect();
            let xy = parts.get(1).copied().unwrap_or("..");
            let path = parts
                .last()
                .copied()
                .unwrap_or("")
                .split('\t')
                .next()
                .unwrap_or("")
                .to_string();
            let mut c = xy.chars();
            if c.next().is_some_and(|x| x != '.') {
                st.staged += 1;
            }
            if c.next().is_some_and(|y| y != '.') {
                st.modified += 1;
            }
            st.files.push(FileChange {
                path,
                code: xy.to_string(),
            });
        } else if line.starts_with("u ") {
            st.conflicts += 1;
            let path = line.splitn(11, ' ').last().unwrap_or("").to_string();
            st.files.push(FileChange {
                path,
                code: "UU".into(),
            });
        } else if let Some(p) = line.strip_prefix("? ") {
            st.untracked += 1;
            st.files.push(FileChange {
                path: p.to_string(),
                code: "??".into(),
            });
        }
    }
    st.clean = st.staged + st.modified + st.untracked + st.conflicts == 0;
    st
}

fn parse_commits(text: &str) -> Vec<CommitInfo> {
    text.lines()
        .filter_map(|l| {
            let p: Vec<&str> = l.splitn(4, SEP).collect();
            (p.len() == 4).then(|| CommitInfo {
                hash: p[0].to_string(),
                author: p[1].to_string(),
                date: p[2].to_string(),
                subject: p[3].to_string(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use devpilot_executor::WindowsExecutor;

    #[test]
    fn parses_porcelain_v2() {
        let text = "# branch.oid abc\n# branch.head feature/1-x\n# branch.upstream origin/feature/1-x\n# branch.ab +2 -3\n1 .M N... 100644 100644 100644 a b src/Kernel.php\n1 M. N... 100644 100644 100644 a b config/services.yaml\n2 R. N... 100644 100644 100644 a b R100 new name.php\told.php\n? notes été.txt\n";
        let st = parse_status(text);
        assert_eq!(st.branch.as_deref(), Some("feature/1-x"));
        assert_eq!((st.ahead, st.behind), (2, 3));
        assert_eq!((st.staged, st.modified, st.untracked), (2, 1, 1));
        assert!(st.files.iter().any(|f| f.path == "new name.php"));
        assert!(st.files.iter().any(|f| f.path == "notes été.txt"));
        assert!(!st.clean);
    }

    #[test]
    fn graph_parsing() {
        let t = format!("a1{SEP}b2 c3{SEP}HEAD -> features/orga, origin/features/orga, tag: v1{SEP}Loïc{SEP}2026-11-24T22:00:00+01:00{SEP}Merge
b2{SEP}{SEP}origin/HEAD, origin/main{SEP}Loïc{SEP}2026-11-24{SEP}Init
");
        let g = parse_graph(&t, &["origin".into()]);
        assert_eq!(g[0].parents, ["b2", "c3"]);
        let kinds: Vec<(&str, &str)> = g[0]
            .refs
            .iter()
            .map(|r| (r.name.as_str(), r.kind.as_str()))
            .collect();
        assert_eq!(
            kinds,
            [
                ("features/orga", "head"),
                ("origin/features/orga", "remote"),
                ("v1", "tag")
            ]
        );
        assert_eq!(g[1].refs.len(), 1);
        assert!(g[1].parents.is_empty());
    }

    #[test]
    fn branch_validation() {
        assert!(validate_branch("feature/123-x").is_ok());
        assert!(validate_branch("--force").is_err());
        assert!(validate_branch("a b").is_err());
    }

    #[tokio::test]
    async fn real_repository_roundtrip() {
        if which_git().is_none() {
            eprintln!("git absent : test ignoré");
            return;
        }
        let dir = tempfile::Builder::new()
            .prefix("dépôt test ")
            .tempdir()
            .unwrap();
        let d = dir.path().to_string_lossy().into_owned();
        let git = Git::new(Arc::new(WindowsExecutor::default()), d.clone());
        git.ok(["init", "-q", "-b", "main"]).await.unwrap();
        git.ok(["config", "user.email", "test@example.invalid"])
            .await
            .unwrap();
        git.ok(["config", "user.name", "Test"]).await.unwrap();
        git.ok(["config", "commit.gpgsign", "false"]).await.unwrap();
        std::fs::write(dir.path().join("fichier é.txt"), "x").unwrap();
        let st = git.status().await.unwrap();
        assert!(st.is_repo && st.untracked == 1);
        git.stage(&["fichier é.txt".into()]).await.unwrap();
        git.commit("premier commit", false, false).await.unwrap();
        assert!(
            git.commit("x", true, false).await.is_err(),
            "amend sans confirmation"
        );
        git.create_branch("feature/1-test", None).await.unwrap();
        let st = git.status().await.unwrap();
        assert!(st.clean);
        assert_eq!(st.branch.as_deref(), Some("feature/1-test"));
        assert_eq!(st.last_commit.unwrap().subject, "premier commit");
        assert_eq!(git.branches().await.unwrap().len(), 2);
        let not_repo = tempfile::tempdir().unwrap();
        let g2 = Git::new(
            Arc::new(WindowsExecutor::default()),
            not_repo.path().to_string_lossy(),
        );
        assert!(!g2.status().await.unwrap().is_repo);
    }

    #[tokio::test]
    async fn merge_conflict_can_be_aborted() {
        if which_git().is_none() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let git = Git::new(
            Arc::new(WindowsExecutor::default()),
            dir.path().to_string_lossy(),
        );
        for a in [
            vec!["init", "-q", "-b", "main"],
            vec!["config", "user.email", "test@example.invalid"],
            vec!["config", "user.name", "Test"],
            vec!["config", "commit.gpgsign", "false"],
        ] {
            git.ok(a).await.unwrap();
        }
        let f = dir.path().join("a.txt");
        std::fs::write(&f, "base").unwrap();
        git.stage(&["a.txt".into()]).await.unwrap();
        git.commit("base", false, false).await.unwrap();
        git.create_branch("feature/x", None).await.unwrap();
        std::fs::write(&f, "feature").unwrap();
        git.stage(&["a.txt".into()]).await.unwrap();
        git.commit("feature", false, false).await.unwrap();
        git.switch("main").await.unwrap();
        std::fs::write(&f, "main").unwrap();
        git.stage(&["a.txt".into()]).await.unwrap();
        git.commit("main", false, false).await.unwrap();

        assert!(
            git.integrate("merge", "feature/x", false).await.is_err(),
            "sans confirmation"
        );
        assert!(
            git.integrate("merge", "feature/x", true).await.is_err(),
            "conflit"
        );
        assert_eq!(
            git.operation_in_progress().await.unwrap().as_deref(),
            Some("merge")
        );
        git.finish_operation("abort").await.unwrap();
        assert_eq!(git.operation_in_progress().await.unwrap(), None);
        assert!(git.status().await.unwrap().clean);
    }

    fn which_git() -> Option<()> {
        std::process::Command::new("git")
            .arg("--version")
            .output()
            .ok()
            .map(|_| ())
    }
}
