//! Stockage SQLite.
//!
//! - Mode WAL + `busy_timeout` : la CLI et la GUI peuvent écrire simultanément
//!   sans corrompre la base.
//! - Migrations versionnées (`PRAGMA user_version`).
//! - Aucun secret : les commandes sont masquées avant enregistrement et les
//!   tokens vivent dans le Gestionnaire d'identifiants Windows.

use chrono::{DateTime, Utc};
use devpilot_config::ProjectConfig;
use devpilot_core::{DevPilotError, Result};
use devpilot_security::redact;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

const MIGRATIONS: &[&str] = &[
    // v1
    r#"
    CREATE TABLE projects (
        slug        TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        config_toml TEXT NOT NULL,
        archived    INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
    );
    CREATE TABLE command_history (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id      TEXT NOT NULL,
        project     TEXT,
        command     TEXT NOT NULL,
        environment TEXT NOT NULL,
        exit_code   INTEGER,
        duration_ms INTEGER NOT NULL,
        at          TEXT NOT NULL
    );
    CREATE INDEX idx_history_at ON command_history(at);
    CREATE TABLE processes (
        id          TEXT PRIMARY KEY,
        project     TEXT,
        name        TEXT NOT NULL,
        pid         INTEGER,
        command     TEXT NOT NULL,
        environment TEXT NOT NULL,
        owner_pid   INTEGER NOT NULL,
        started_at  TEXT NOT NULL,
        stopped_at  TEXT
    );
    CREATE TABLE notifications (
        id      INTEGER PRIMARY KEY AUTOINCREMENT,
        level   TEXT NOT NULL,
        source  TEXT NOT NULL,
        title   TEXT NOT NULL,
        body    TEXT NOT NULL DEFAULT '',
        url     TEXT,
        at      TEXT NOT NULL,
        read    INTEGER NOT NULL DEFAULT 0,
        dedup   TEXT UNIQUE
    );
    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    CREATE TABLE workday_sessions (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        profile     TEXT NOT NULL,
        projects    TEXT NOT NULL,
        started_at  TEXT NOT NULL,
        ended_at    TEXT,
        summary     TEXT
    );
    CREATE TABLE notes (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        text TEXT NOT NULL,
        at   TEXT NOT NULL
    );
    CREATE TABLE gitlab_accounts (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        url        TEXT NOT NULL,
        username   TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        UNIQUE(url, username)
    );
    CREATE TABLE gitlab_cache (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        fetched_at TEXT NOT NULL
    );
    "#,
    // v2 : comptes GitHub dans la même table (colonne provider).
    r#"
    ALTER TABLE gitlab_accounts ADD COLUMN provider TEXT NOT NULL DEFAULT 'gitlab';
    "#,
];

fn db_err(e: rusqlite::Error) -> DevPilotError {
    DevPilotError::Storage(e.to_string())
}

pub struct Store {
    conn: Mutex<Connection>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectRecord {
    pub slug: String,
    pub name: String,
    pub archived: bool,
    pub updated_at: DateTime<Utc>,
    pub config: ProjectConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub run_id: String,
    pub project: Option<String>,
    pub command: String,
    pub environment: String,
    pub exit_code: Option<i32>,
    pub duration_ms: i64,
    pub at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessRecord {
    pub id: String,
    pub project: Option<String>,
    pub name: String,
    pub pid: Option<u32>,
    pub command: String,
    pub environment: String,
    pub owner_pid: u32,
    pub started_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Notification {
    pub id: i64,
    pub level: String,
    pub source: String,
    pub title: String,
    pub body: String,
    pub url: Option<String>,
    pub at: DateTime<Utc>,
    pub read: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitLabAccount {
    pub id: i64,
    pub provider: String,
    pub url: String,
    pub username: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Note {
    pub id: i64,
    pub text: String,
    pub at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkdaySession {
    pub id: i64,
    pub profile: String,
    pub projects: Vec<String>,
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
    pub summary: Option<serde_json::Value>,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path).map_err(db_err)?;
        Self::init(conn)
    }

    pub fn in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory().map_err(db_err)?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.busy_timeout(Duration::from_secs(10)).map_err(db_err)?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(db_err)?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(db_err)?;
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.migrate()?;
        Ok(store)
    }

    fn migrate(&self) -> Result<()> {
        let mut conn = self.conn.lock().unwrap();
        let current: usize = conn
            .query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .map_err(db_err)? as usize;
        if current > MIGRATIONS.len() {
            return Err(DevPilotError::Storage(format!(
                "base créée par une version plus récente de DevPilot (schéma {current})"
            )));
        }
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(current) {
            let tx = conn.transaction().map_err(db_err)?;
            tx.execute_batch(sql).map_err(db_err)?;
            tx.pragma_update(None, "user_version", (i + 1) as i64)
                .map_err(db_err)?;
            tx.commit().map_err(db_err)?;
            tracing::info!(version = i + 1, "migration SQLite appliquée");
        }
        Ok(())
    }

    pub fn schema_version(&self) -> Result<i64> {
        self.conn
            .lock()
            .unwrap()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(db_err)
    }

    fn with<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T> {
        let conn = self.conn.lock().unwrap();
        f(&conn).map_err(db_err)
    }

    // ---------------------------------------------------------------- projets

    pub fn save_project(&self, cfg: &ProjectConfig) -> Result<()> {
        cfg.validate()?;
        let toml = cfg.to_toml()?;
        let now = Utc::now();
        self.with(|c| {
            c.execute(
                "INSERT INTO projects (slug, name, config_toml, archived, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 0, ?4, ?4)
                 ON CONFLICT(slug) DO UPDATE SET name = ?2, config_toml = ?3, updated_at = ?4",
                params![cfg.slug(), cfg.project.name, toml, now],
            )
        })?;
        Ok(())
    }

    pub fn project_exists(&self, slug: &str) -> Result<bool> {
        self.with(|c| {
            c.query_row("SELECT 1 FROM projects WHERE slug = ?1", [slug], |_| Ok(()))
                .optional()
                .map(|o| o.is_some())
        })
    }

    pub fn get_project(&self, slug: &str) -> Result<ProjectRecord> {
        let row = self.with(|c| {
            c.query_row(
                "SELECT slug, name, archived, updated_at, config_toml FROM projects WHERE slug = ?1",
                [slug],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, bool>(2)?,
                        r.get::<_, DateTime<Utc>>(3)?,
                        r.get::<_, String>(4)?,
                    ))
                },
            )
            .optional()
        })?;
        let (slug, name, archived, updated_at, toml) =
            row.ok_or_else(|| DevPilotError::ProjectNotFound(slug.to_string()))?;
        Ok(ProjectRecord {
            slug,
            name,
            archived,
            updated_at,
            config: ProjectConfig::from_toml(&toml)?,
        })
    }

    pub fn list_projects(&self, include_archived: bool) -> Result<Vec<ProjectRecord>> {
        let rows = self.with(|c| {
            let mut st = c.prepare(
                "SELECT slug, name, archived, updated_at, config_toml FROM projects
                 WHERE archived = 0 OR ?1 ORDER BY name COLLATE NOCASE",
            )?;
            let it = st.query_map([include_archived], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, bool>(2)?,
                    r.get::<_, DateTime<Utc>>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })?;
            it.collect::<rusqlite::Result<Vec<_>>>()
        })?;
        let mut out = Vec::new();
        for (slug, name, archived, updated_at, toml) in rows {
            match ProjectConfig::from_toml(&toml) {
                Ok(config) => out.push(ProjectRecord {
                    slug,
                    name,
                    archived,
                    updated_at,
                    config,
                }),
                Err(e) => {
                    tracing::warn!(slug, error = %e, "configuration de projet illisible ignorée")
                }
            }
        }
        Ok(out)
    }

    pub fn set_archived(&self, slug: &str, archived: bool) -> Result<()> {
        let n = self.with(|c| {
            c.execute(
                "UPDATE projects SET archived = ?2 WHERE slug = ?1",
                params![slug, archived],
            )
        })?;
        if n == 0 {
            return Err(DevPilotError::ProjectNotFound(slug.into()));
        }
        Ok(())
    }

    /// Supprime la **configuration** uniquement ; les fichiers du projet ne sont
    /// jamais touchés.
    pub fn delete_project(&self, slug: &str) -> Result<()> {
        let n = self.with(|c| c.execute("DELETE FROM projects WHERE slug = ?1", [slug]))?;
        if n == 0 {
            return Err(DevPilotError::ProjectNotFound(slug.into()));
        }
        Ok(())
    }

    // ------------------------------------------------------------- historique

    pub fn record_command(
        &self,
        run_id: &str,
        project: Option<&str>,
        command: &str,
        environment: &str,
        exit_code: Option<i32>,
        duration_ms: u128,
    ) -> Result<()> {
        let cmd = redact(command);
        self.with(|c| {
            c.execute(
                "INSERT INTO command_history (run_id, project, command, environment, exit_code, duration_ms, at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![run_id, project, cmd, environment, exit_code, duration_ms as i64, Utc::now()],
            )?;
            // Rotation : conserver les 20 000 dernières entrées.
            c.execute(
                "DELETE FROM command_history WHERE id <= (SELECT MAX(id) - 20000 FROM command_history)",
                [],
            )
        })?;
        Ok(())
    }

    pub fn recent_commands(
        &self,
        limit: usize,
        since: Option<DateTime<Utc>>,
    ) -> Result<Vec<HistoryEntry>> {
        let since = since.unwrap_or(DateTime::<Utc>::MIN_UTC);
        self.with(|c| {
            let mut st = c.prepare(
                "SELECT run_id, project, command, environment, exit_code, duration_ms, at
                 FROM command_history WHERE at >= ?1 ORDER BY id DESC LIMIT ?2",
            )?;
            let it = st.query_map(params![since, limit as i64], |r| {
                Ok(HistoryEntry {
                    run_id: r.get(0)?,
                    project: r.get(1)?,
                    command: r.get(2)?,
                    environment: r.get(3)?,
                    exit_code: r.get(4)?,
                    duration_ms: r.get(5)?,
                    at: r.get(6)?,
                })
            })?;
            it.collect()
        })
    }

    // -------------------------------------------------------------- processus

    pub fn record_process(&self, p: &ProcessRecord) -> Result<()> {
        let cmd = redact(&p.command);
        self.with(|c| {
            c.execute(
                "INSERT OR REPLACE INTO processes (id, project, name, pid, command, environment, owner_pid, started_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![p.id, p.project, p.name, p.pid, cmd, p.environment, p.owner_pid, p.started_at],
            )
        })?;
        Ok(())
    }

    pub fn mark_process_stopped(&self, id: &str) -> Result<()> {
        self.with(|c| {
            c.execute(
                "UPDATE processes SET stopped_at = ?2 WHERE id = ?1",
                params![id, Utc::now()],
            )
        })?;
        Ok(())
    }

    /// Processus démarrés par DevPilot (GUI ou CLI) non marqués comme arrêtés.
    pub fn active_processes(&self) -> Result<Vec<ProcessRecord>> {
        self.with(|c| {
            let mut st = c.prepare(
                "SELECT id, project, name, pid, command, environment, owner_pid, started_at
                 FROM processes WHERE stopped_at IS NULL ORDER BY started_at",
            )?;
            let it = st.query_map([], |r| {
                Ok(ProcessRecord {
                    id: r.get(0)?,
                    project: r.get(1)?,
                    name: r.get(2)?,
                    pid: r.get(3)?,
                    command: r.get(4)?,
                    environment: r.get(5)?,
                    owner_pid: r.get(6)?,
                    started_at: r.get(7)?,
                })
            })?;
            it.collect()
        })
    }

    // ---------------------------------------------------------- notifications

    /// Ajoute une notification. `dedup` évite les doublons (ex. `pipeline:123:failed`).
    pub fn notify(
        &self,
        level: &str,
        source: &str,
        title: &str,
        body: &str,
        url: Option<&str>,
        dedup: Option<&str>,
    ) -> Result<bool> {
        let n = self.with(|c| {
            c.execute(
                "INSERT OR IGNORE INTO notifications (level, source, title, body, url, at, dedup)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![level, source, title, redact(body), url, Utc::now(), dedup],
            )
        })?;
        Ok(n > 0)
    }

    pub fn notifications(&self, limit: usize, unread_only: bool) -> Result<Vec<Notification>> {
        self.with(|c| {
            let mut st = c.prepare(
                "SELECT id, level, source, title, body, url, at, read FROM notifications
                 WHERE read = 0 OR ?1 = 0 ORDER BY id DESC LIMIT ?2",
            )?;
            let it = st.query_map(params![unread_only as i64, limit as i64], |r| {
                Ok(Notification {
                    id: r.get(0)?,
                    level: r.get(1)?,
                    source: r.get(2)?,
                    title: r.get(3)?,
                    body: r.get(4)?,
                    url: r.get(5)?,
                    at: r.get(6)?,
                    read: r.get(7)?,
                })
            })?;
            it.collect()
        })
    }

    pub fn mark_notifications_read(&self, id: Option<i64>) -> Result<()> {
        self.with(|c| match id {
            Some(id) => c.execute("UPDATE notifications SET read = 1 WHERE id = ?1", [id]),
            None => c.execute("UPDATE notifications SET read = 1", []),
        })?;
        Ok(())
    }

    // ------------------------------------------------------------ préférences

    pub fn get_setting<T: serde::de::DeserializeOwned>(&self, key: &str) -> Result<Option<T>> {
        let v: Option<String> = self.with(|c| {
            c.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .optional()
        })?;
        Ok(match v {
            Some(s) => Some(serde_json::from_str(&s)?),
            None => None,
        })
    }

    pub fn set_setting<T: Serialize>(&self, key: &str, value: &T) -> Result<()> {
        let s = serde_json::to_string(value)?;
        self.with(|c| {
            c.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = ?2",
                params![key, s],
            )
        })?;
        Ok(())
    }

    pub fn reset_settings(&self) -> Result<()> {
        self.with(|c| c.execute("DELETE FROM settings", []))?;
        Ok(())
    }

    // --------------------------------------------------------------- workday

    pub fn start_workday(&self, profile: &str, projects: &[String]) -> Result<i64> {
        let p = serde_json::to_string(projects)?;
        self.with(|c| {
            c.execute(
                "INSERT INTO workday_sessions (profile, projects, started_at) VALUES (?1, ?2, ?3)",
                params![profile, p, Utc::now()],
            )?;
            Ok(c.last_insert_rowid())
        })
    }

    pub fn current_workday(&self) -> Result<Option<WorkdaySession>> {
        Ok(self.workdays(1, true)?.into_iter().next())
    }

    pub fn workdays(&self, limit: usize, open_only: bool) -> Result<Vec<WorkdaySession>> {
        self.with(|c| {
            let mut st = c.prepare(
                "SELECT id, profile, projects, started_at, ended_at, summary FROM workday_sessions
                 WHERE ended_at IS NULL OR ?1 = 0 ORDER BY id DESC LIMIT ?2",
            )?;
            let it = st.query_map(params![open_only as i64, limit as i64], |r| {
                let projects: String = r.get(2)?;
                let summary: Option<String> = r.get(5)?;
                Ok(WorkdaySession {
                    id: r.get(0)?,
                    profile: r.get(1)?,
                    projects: serde_json::from_str(&projects).unwrap_or_default(),
                    started_at: r.get(3)?,
                    ended_at: r.get(4)?,
                    summary: summary.and_then(|s| serde_json::from_str(&s).ok()),
                })
            })?;
            it.collect()
        })
    }

    pub fn finish_workday(&self, id: i64, summary: &serde_json::Value) -> Result<()> {
        let s = serde_json::to_string(summary)?;
        self.with(|c| {
            c.execute(
                "UPDATE workday_sessions SET ended_at = ?2, summary = ?3 WHERE id = ?1",
                params![id, Utc::now(), s],
            )
        })?;
        Ok(())
    }

    // ----------------------------------------------------------------- notes

    pub fn add_note(&self, text: &str) -> Result<()> {
        self.with(|c| {
            c.execute(
                "INSERT INTO notes (text, at) VALUES (?1, ?2)",
                params![text, Utc::now()],
            )
        })?;
        Ok(())
    }

    pub fn notes_since(&self, since: DateTime<Utc>) -> Result<Vec<Note>> {
        self.with(|c| {
            let mut st = c.prepare("SELECT id, text, at FROM notes WHERE at >= ?1 ORDER BY id")?;
            let it = st.query_map([since], |r| {
                Ok(Note {
                    id: r.get(0)?,
                    text: r.get(1)?,
                    at: r.get(2)?,
                })
            })?;
            it.collect()
        })
    }

    // ------------------------------------------- comptes GitLab / GitHub

    pub fn add_gitlab_account(&self, url: &str, username: &str, make_default: bool) -> Result<()> {
        self.add_forge_account("gitlab", url, username, make_default)
    }

    pub fn gitlab_accounts(&self) -> Result<Vec<GitLabAccount>> {
        self.forge_accounts("gitlab")
    }

    pub fn remove_gitlab_account(&self, url: &str, username: &str) -> Result<()> {
        self.remove_forge_account("gitlab", url, username)
    }

    /// Compte d'une forge (`gitlab` ou `github`). Aucun token n'est stocké ici.
    pub fn add_forge_account(
        &self,
        provider: &str,
        url: &str,
        username: &str,
        make_default: bool,
    ) -> Result<()> {
        self.with(|c| {
            if make_default {
                c.execute("UPDATE gitlab_accounts SET is_default = 0 WHERE provider = ?1", [provider])?;
            }
            c.execute(
                "INSERT INTO gitlab_accounts (url, username, is_default, provider) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(url, username) DO UPDATE SET is_default = ?3, provider = ?4",
                params![url, username, make_default, provider],
            )
        })?;
        Ok(())
    }

    pub fn forge_accounts(&self, provider: &str) -> Result<Vec<GitLabAccount>> {
        self.with(|c| {
            let mut st = c.prepare(
                "SELECT id, url, username, is_default, provider FROM gitlab_accounts
                 WHERE provider = ?1 ORDER BY is_default DESC, id",
            )?;
            let it = st.query_map([provider], |r| {
                Ok(GitLabAccount {
                    id: r.get(0)?,
                    url: r.get(1)?,
                    username: r.get(2)?,
                    is_default: r.get(3)?,
                    provider: r.get(4)?,
                })
            })?;
            it.collect()
        })
    }

    pub fn remove_forge_account(&self, provider: &str, url: &str, username: &str) -> Result<()> {
        self.with(|c| {
            c.execute(
                "DELETE FROM gitlab_accounts WHERE provider = ?1 AND url = ?2 AND username = ?3",
                params![provider, url, username],
            )
        })?;
        Ok(())
    }

    // ------------------------------------------------------------- cache API

    pub fn cache_get(&self, key: &str, max_age: Duration) -> Result<Option<serde_json::Value>> {
        let row: Option<(String, DateTime<Utc>)> = self.with(|c| {
            c.query_row(
                "SELECT value, fetched_at FROM gitlab_cache WHERE key = ?1",
                [key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
        })?;
        Ok(row.and_then(|(v, at)| {
            let age = (Utc::now() - at).to_std().unwrap_or_default();
            (age <= max_age)
                .then(|| serde_json::from_str(&v).ok())
                .flatten()
        }))
    }

    pub fn cache_put(&self, key: &str, value: &serde_json::Value) -> Result<()> {
        let s = serde_json::to_string(value)?;
        self.with(|c| {
            c.execute(
                "INSERT INTO gitlab_cache (key, value, fetched_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value = ?2, fetched_at = ?3",
                params![key, s, Utc::now()],
            )
        })?;
        Ok(())
    }

    // ------------------------------------------------------------ sauvegarde

    /// Copie cohérente de la base (fonctionne pendant que la GUI tourne).
    pub fn backup_to(&self, dest: &Path) -> Result<()> {
        if dest.exists() {
            return Err(DevPilotError::Storage(format!(
                "{} existe déjà",
                dest.display()
            )));
        }
        let d = dest.to_string_lossy().into_owned();
        self.with(|c| c.execute("VACUUM INTO ?1", [d]))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(name: &str) -> ProjectConfig {
        ProjectConfig::new(name, r"C:\Dev\projet avec espaces")
    }

    #[test]
    fn projects_crud() {
        let s = Store::in_memory().unwrap();
        s.save_project(&cfg("Alpha")).unwrap();
        s.save_project(&cfg("Bêta")).unwrap();
        assert_eq!(s.list_projects(false).unwrap().len(), 2);
        assert_eq!(s.get_project("beta").unwrap().config.project.name, "Bêta");
        s.set_archived("alpha", true).unwrap();
        assert_eq!(s.list_projects(false).unwrap().len(), 1);
        assert_eq!(s.list_projects(true).unwrap().len(), 2);
        s.delete_project("alpha").unwrap();
        assert!(matches!(
            s.get_project("alpha"),
            Err(DevPilotError::ProjectNotFound(_))
        ));
    }

    #[test]
    fn history_is_redacted() {
        let s = Store::in_memory().unwrap();
        s.record_command(
            "r1",
            None,
            "curl -H 'PRIVATE-TOKEN: glpat-aaaaaaaaaaaaaaaa'",
            "Windows",
            Some(0),
            12,
        )
        .unwrap();
        let h = s.recent_commands(10, None).unwrap();
        assert!(!h[0].command.contains("aaaaaaaaaaaaaaaa"));
    }

    #[test]
    fn notifications_dedup() {
        let s = Store::in_memory().unwrap();
        assert!(s
            .notify("error", "gitlab", "Pipeline échoué", "", None, Some("p:1"))
            .unwrap());
        assert!(!s
            .notify("error", "gitlab", "Pipeline échoué", "", None, Some("p:1"))
            .unwrap());
        assert_eq!(s.notifications(10, true).unwrap().len(), 1);
        s.mark_notifications_read(None).unwrap();
        assert_eq!(s.notifications(10, true).unwrap().len(), 0);
    }

    #[test]
    fn concurrent_connections_on_same_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("db.sqlite");
        let a = Store::open(&path).unwrap();
        let b = Store::open(&path).unwrap();
        let ta = std::thread::spawn(move || {
            for i in 0..50 {
                a.record_command(&format!("a{i}"), None, "x", "w", Some(0), 1)
                    .unwrap();
            }
        });
        for i in 0..50 {
            b.record_command(&format!("b{i}"), None, "x", "w", Some(0), 1)
                .unwrap();
        }
        ta.join().unwrap();
        assert_eq!(b.recent_commands(1000, None).unwrap().len(), 100);
        assert_eq!(b.schema_version().unwrap(), MIGRATIONS.len() as i64);
    }

    #[test]
    fn workday_and_settings() {
        let s = Store::in_memory().unwrap();
        let id = s.start_workday("classique", &["alpha".into()]).unwrap();
        assert_eq!(s.current_workday().unwrap().unwrap().id, id);
        s.finish_workday(id, &serde_json::json!({"ok": true}))
            .unwrap();
        assert!(s.current_workday().unwrap().is_none());
        s.set_setting("theme", &"dark").unwrap();
        assert_eq!(
            s.get_setting::<String>("theme").unwrap().as_deref(),
            Some("dark")
        );
    }
}
