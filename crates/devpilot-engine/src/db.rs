//! Database Manager : MySQL / MariaDB, PostgreSQL (sqlx) et SQLite (rusqlite).
//!
//! - Mots de passe dans le Gestionnaire d'identifiants Windows uniquement.
//! - Lecture seule activée par défaut pour toute connexion non locale.
//! - Requêtes destructives soumises à confirmation explicite.

use crate::Engine;
use devpilot_core::{DevPilotError, Result};
use devpilot_security::{require_confirmation, Risk, SecretStore};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Column, Row};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DbKind {
    Mysql,
    Postgres,
    Sqlite,
    /// Microsoft SQL Server (Azure SQL compatible).
    Mssql,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbConnection {
    pub name: String,
    pub kind: DbKind,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub user: String,
    /// Chemin du fichier pour SQLite.
    #[serde(default)]
    pub path: Option<String>,
    pub read_only: bool,
    /// Environnement affiché (local, docker, recette, production…).
    #[serde(default)]
    pub environment: String,
    #[serde(default)]
    pub project: Option<String>,
    /// SQL Server : authentification Windows intégrée (sans mot de passe).
    #[serde(default)]
    pub windows_auth: bool,
    /// SQL Server : accepter un certificat auto-signé. Refusé pour une base non locale.
    #[serde(default)]
    pub trust_server_certificate: bool,
}

impl DbConnection {
    pub fn is_local(&self) -> bool {
        self.kind == DbKind::Sqlite
            || matches!(
                self.host.as_str(),
                "localhost" | "127.0.0.1" | "::1" | "host.docker.internal"
            )
    }
    fn secret_key(&self) -> String {
        format!("db:{}", self.name)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueryResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    pub affected: Option<u64>,
    pub truncated: bool,
    pub duration_ms: u128,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnInfo {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub key: String,
    pub default: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbSuggestion {
    pub name: String,
    pub kind: DbKind,
    pub host: String,
    pub port: u16,
    pub container: String,
}

const MAX_ROWS: usize = 5_000;
const KEY: &str = "db_connections";
const HISTORY: &str = "db_history";

/// Première instruction significative d'une requête (sans commentaires).
fn first_keyword(sql: &str) -> String {
    let mut s = sql.trim_start();
    loop {
        if let Some(r) = s.strip_prefix("--") {
            s = r.split_once('\n').map(|x| x.1).unwrap_or("").trim_start();
        } else if let Some(r) = s.strip_prefix("/*") {
            s = r.split_once("*/").map(|x| x.1).unwrap_or("").trim_start();
        } else {
            break;
        }
    }
    s.split(|c: char| c.is_whitespace() || c == '(' || c == ';')
        .next()
        .unwrap_or("")
        .to_ascii_uppercase()
}

/// Requête de lecture seule ?
pub fn is_read_query(sql: &str) -> bool {
    let k = first_keyword(sql);
    let upper = sql.to_ascii_uppercase();
    matches!(
        k.as_str(),
        "SELECT" | "SHOW" | "DESCRIBE" | "DESC" | "EXPLAIN" | "PRAGMA" | "VALUES"
    ) || (k == "WITH"
        && !["INSERT", "UPDATE", "DELETE", "MERGE"]
            .iter()
            .any(|w| upper.contains(w)))
}

/// Niveau de risque d'une requête d'écriture.
pub fn query_risk(sql: &str) -> Risk {
    let k = first_keyword(sql);
    let u = sql.to_ascii_uppercase();
    if matches!(k.as_str(), "DROP" | "TRUNCATE" | "ALTER")
        || (matches!(k.as_str(), "DELETE" | "UPDATE") && !u.contains(" WHERE "))
    {
        Risk::Destructive
    } else if is_read_query(sql) {
        Risk::Safe
    } else {
        Risk::Sensitive
    }
}

/// Une seule instruction par exécution (évite les injections en cascade).
fn single_statement(sql: &str) -> Result<&str> {
    let t = sql.trim().trim_end_matches(';').trim();
    let mut in_s = false;
    let mut in_d = false;
    for ch in t.chars() {
        match ch {
            '\'' if !in_d => in_s = !in_s,
            '"' if !in_s => in_d = !in_d,
            ';' if !in_s && !in_d => {
                return Err(DevPilotError::InvalidConfig(
                    "une seule instruction SQL à la fois".into(),
                ))
            }
            _ => {}
        }
    }
    if t.is_empty() {
        return Err(DevPilotError::InvalidConfig("requête vide".into()));
    }
    Ok(t)
}

fn quote_ident(kind: DbKind, name: &str) -> Result<String> {
    if name.is_empty() || name.len() > 128 || name.chars().any(|c| c.is_control()) {
        return Err(DevPilotError::InvalidConfig(format!(
            "nom invalide : {name}"
        )));
    }
    Ok(match kind {
        DbKind::Mysql => format!("`{}`", name.replace('`', "``")),
        DbKind::Mssql => format!("[{}]", name.replace(']', "]]")),
        _ => format!("\"{}\"", name.replace('"', "\"\"")),
    })
}

fn db_err(e: impl std::fmt::Display) -> DevPilotError {
    DevPilotError::Other(format!(
        "base de données : {}",
        devpilot_security::redact(&e.to_string())
    ))
}

macro_rules! cell {
    ($row:expr, $i:expr, $($t:ty => $f:expr),+ $(,)?) => {{
        let mut v = Value::Null;
        let mut found = false;
        $(
            if !found {
                if let Ok(x) = $row.try_get::<Option<$t>, _>($i) {
                    v = x.map($f).unwrap_or(Value::Null);
                    found = true;
                }
            }
        )+
        if !found { v = Value::String("<type non pris en charge>".into()); }
        v
    }};
}

fn mysql_cell(row: &sqlx::mysql::MySqlRow, i: usize) -> Value {
    cell!(row, i,
        String => Value::String,
        i64 => Value::from,
        u64 => Value::from,
        f64 => Value::from,
        bool => Value::Bool,
        sqlx::types::chrono::NaiveDateTime => |x| Value::String(x.to_string()),
        sqlx::types::chrono::NaiveDate => |x| Value::String(x.to_string()),
        sqlx::types::chrono::NaiveTime => |x| Value::String(x.to_string()),
        sqlx::types::chrono::DateTime<sqlx::types::chrono::Utc> => |x| Value::String(x.to_rfc3339()),
        sqlx::types::JsonValue => |x| x,
        Vec<u8> => |x| Value::String(String::from_utf8(x.clone()).unwrap_or_else(|_| format!("<{} octets>", x.len()))),
    )
}

fn pg_cell(row: &sqlx::postgres::PgRow, i: usize) -> Value {
    cell!(row, i,
        String => Value::String,
        i64 => Value::from,
        i32 => Value::from,
        i16 => Value::from,
        f64 => Value::from,
        f32 => Value::from,
        bool => Value::Bool,
        sqlx::types::Uuid => |x| Value::String(x.to_string()),
        sqlx::types::chrono::NaiveDateTime => |x| Value::String(x.to_string()),
        sqlx::types::chrono::DateTime<sqlx::types::chrono::Utc> => |x| Value::String(x.to_rfc3339()),
        sqlx::types::chrono::NaiveDate => |x| Value::String(x.to_string()),
        sqlx::types::JsonValue => |x| x,
        Vec<String> => Value::from,
        Vec<u8> => |x| Value::String(format!("<{} octets>", x.len())),
    )
}

fn sqlite_cell(v: rusqlite::types::ValueRef<'_>) -> Value {
    use rusqlite::types::ValueRef::*;
    match v {
        Null => Value::Null,
        Integer(i) => Value::from(i),
        Real(f) => Value::from(f),
        Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        Blob(b) => Value::String(format!("<{} octets>", b.len())),
    }
}

impl Engine {
    pub fn db_connections(&self) -> Result<Vec<DbConnection>> {
        Ok(self.store().get_setting(KEY)?.unwrap_or_default())
    }

    /// Enregistre une connexion. Mot de passe : coffre Windows (jamais en base).
    pub fn save_db_connection(&self, mut c: DbConnection, password: Option<&str>) -> Result<()> {
        if c.name.trim().is_empty() {
            return Err(DevPilotError::InvalidConfig(
                "nom de connexion requis".into(),
            ));
        }
        if c.trust_server_certificate && !c.is_local() {
            // Jamais de contournement TLS vers une base distante.
            return Err(DevPilotError::Forbidden(
                "« faire confiance au certificat » n'est autorisé que pour une base locale".into(),
            ));
        }
        if c.kind == DbKind::Sqlite && c.path.as_deref().unwrap_or("").is_empty() {
            return Err(DevPilotError::InvalidConfig(
                "chemin du fichier SQLite requis".into(),
            ));
        }
        if !c.is_local() && !c.read_only && c.environment.is_empty() {
            c.environment = "distant".into();
        }
        if let Some(p) = password {
            if p.is_empty() {
                SecretStore::delete(&c.secret_key())?;
            } else {
                SecretStore::set(&c.secret_key(), p)?;
            }
        }
        let mut list = self.db_connections()?;
        list.retain(|x| x.name != c.name);
        list.push(c);
        list.sort_by(|a, b| a.name.cmp(&b.name));
        self.store().set_setting(KEY, &list)
    }

    pub fn remove_db_connection(&self, name: &str) -> Result<()> {
        let mut list = self.db_connections()?;
        if let Some(c) = list.iter().find(|c| c.name == name) {
            SecretStore::delete(&c.secret_key())?;
        }
        list.retain(|c| c.name != name);
        self.store().set_setting(KEY, &list)
    }

    fn db_connection(&self, name: &str) -> Result<DbConnection> {
        self.db_connections()?
            .into_iter()
            .find(|c| c.name == name)
            .ok_or_else(|| DevPilotError::InvalidConfig(format!("connexion inconnue : {name}")))
    }

    fn db_url(&self, c: &DbConnection, database: Option<&str>) -> Result<String> {
        let pw = SecretStore::get(&c.secret_key())?.unwrap_or_default();
        let enc = |s: &str| url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>();
        let db = database.unwrap_or(&c.database);
        Ok(match c.kind {
            DbKind::Mysql => format!(
                "mysql://{}:{}@{}:{}/{}",
                enc(&c.user),
                enc(&pw),
                c.host,
                if c.port == 0 { 3306 } else { c.port },
                enc(db)
            ),
            DbKind::Postgres => format!(
                "postgres://{}:{}@{}:{}/{}",
                enc(&c.user),
                enc(&pw),
                c.host,
                if c.port == 0 { 5432 } else { c.port },
                enc(if db.is_empty() { "postgres" } else { db })
            ),
            DbKind::Sqlite | DbKind::Mssql => String::new(),
        })
    }

    /// Exécute une requête (lecture seule respectée, risques confirmés).
    pub async fn db_query(
        &self,
        name: &str,
        database: Option<&str>,
        sql: &str,
        confirmed: bool,
    ) -> Result<QueryResult> {
        let c = self.db_connection(name)?;
        let sql = single_statement(sql)?;
        let read = is_read_query(sql);
        if c.read_only && !read {
            return Err(DevPilotError::Forbidden(format!("connexion « {} » en lecture seule : seules les requêtes de lecture sont autorisées", c.name)));
        }
        require_confirmation(
            query_risk(sql),
            confirmed,
            &format!(
                "exécuter cette requête sur « {} » ({})",
                c.name,
                if c.environment.is_empty() {
                    "local"
                } else {
                    &c.environment
                }
            ),
        )?;
        let start = Instant::now();
        let res = match c.kind {
            DbKind::Sqlite => {
                let path = c.path.clone().unwrap_or_default();
                let sql = sql.to_string();
                let ro = c.read_only;
                tokio::task::spawn_blocking(move || -> Result<QueryResult> {
                    let flags = if ro {
                        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
                    } else {
                        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE
                    };
                    let conn =
                        rusqlite::Connection::open_with_flags(&path, flags).map_err(db_err)?;
                    let mut st = conn.prepare(&sql).map_err(db_err)?;
                    let columns: Vec<String> =
                        st.column_names().iter().map(|s| s.to_string()).collect();
                    if columns.is_empty() {
                        let n = st.execute([]).map_err(db_err)?;
                        return Ok(QueryResult {
                            columns,
                            rows: vec![],
                            affected: Some(n as u64),
                            truncated: false,
                            duration_ms: 0,
                        });
                    }
                    let mut rows = Vec::new();
                    let mut it = st.query([]).map_err(db_err)?;
                    let mut truncated = false;
                    while let Some(r) = it.next().map_err(db_err)? {
                        if rows.len() >= MAX_ROWS {
                            truncated = true;
                            break;
                        }
                        rows.push(
                            (0..columns.len())
                                .map(|i| r.get_ref(i).map(sqlite_cell).unwrap_or(Value::Null))
                                .collect(),
                        );
                    }
                    Ok(QueryResult {
                        columns,
                        rows,
                        affected: None,
                        truncated,
                        duration_ms: 0,
                    })
                })
                .await
                .map_err(db_err)??
            }
            DbKind::Mysql => {
                use sqlx::Connection as _;
                let mut conn = tokio::time::timeout(
                    Duration::from_secs(15),
                    sqlx::MySqlConnection::connect(&self.db_url(&c, database)?),
                )
                .await
                .map_err(|_| db_err("délai de connexion dépassé"))?
                .map_err(db_err)?;
                if c.read_only {
                    sqlx::query("SET SESSION TRANSACTION READ ONLY")
                        .execute(&mut conn)
                        .await
                        .map_err(db_err)?;
                }
                run_sqlx(
                    &mut conn,
                    sql,
                    read,
                    mysql_cell,
                    |r: &sqlx::mysql::MySqlQueryResult| r.rows_affected(),
                )
                .await?
            }
            DbKind::Mssql => mssql::run(&c, database, sql, read).await?,
            DbKind::Postgres => {
                use sqlx::Connection as _;
                let mut conn = tokio::time::timeout(
                    Duration::from_secs(15),
                    sqlx::PgConnection::connect(&self.db_url(&c, database)?),
                )
                .await
                .map_err(|_| db_err("délai de connexion dépassé"))?
                .map_err(db_err)?;
                if c.read_only {
                    sqlx::query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY")
                        .execute(&mut conn)
                        .await
                        .map_err(db_err)?;
                }
                run_sqlx(
                    &mut conn,
                    sql,
                    read,
                    pg_cell,
                    |r: &sqlx::postgres::PgQueryResult| r.rows_affected(),
                )
                .await?
            }
        };
        let res = QueryResult {
            duration_ms: start.elapsed().as_millis(),
            ..res
        };
        let mut hist: Vec<Value> = self.store().get_setting(HISTORY)?.unwrap_or_default();
        hist.insert(0, serde_json::json!({ "connection": name, "sql": devpilot_security::redact(sql), "at": chrono::Utc::now(), "ms": res.duration_ms }));
        hist.truncate(200);
        self.store().set_setting(HISTORY, &hist)?;
        Ok(res)
    }

    pub fn db_history(&self) -> Result<Vec<Value>> {
        Ok(self.store().get_setting(HISTORY)?.unwrap_or_default())
    }

    pub async fn db_test(&self, name: &str) -> Result<String> {
        let c = self.db_connection(name)?;
        let sql = match c.kind {
            DbKind::Mysql => "SELECT VERSION() AS version",
            DbKind::Postgres => "SELECT version() AS version",
            DbKind::Sqlite => "SELECT sqlite_version() AS version",
            DbKind::Mssql => "SELECT @@VERSION AS version",
        };
        let r = self.db_query(name, None, sql, false).await?;
        Ok(r.rows
            .first()
            .and_then(|r| r.first())
            .map(|v| v.as_str().unwrap_or_default().to_string())
            .unwrap_or_default())
    }

    pub async fn db_databases(&self, name: &str) -> Result<Vec<String>> {
        let c = self.db_connection(name)?;
        let sql = match c.kind {
            DbKind::Mysql => "SHOW DATABASES",
            DbKind::Postgres => {
                "SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY 1"
            }
            DbKind::Sqlite => return Ok(vec!["main".into()]),
            DbKind::Mssql => {
                "SELECT name FROM sys.databases WHERE HAS_DBACCESS(name) = 1 ORDER BY name"
            }
        };
        Ok(first_column(self.db_query(name, None, sql, false).await?))
    }

    pub async fn db_tables(&self, name: &str, database: Option<&str>) -> Result<Vec<String>> {
        let c = self.db_connection(name)?;
        let sql = match c.kind {
            DbKind::Mysql => "SHOW FULL TABLES WHERE Table_type = 'BASE TABLE' OR Table_type = 'VIEW'",
            DbKind::Postgres => "SELECT CASE WHEN table_schema = 'public' THEN table_name ELSE table_schema || '.' || table_name END FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema <> 'public', 1",
            DbKind::Sqlite => "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
            DbKind::Mssql => "SELECT CASE WHEN TABLE_SCHEMA = 'dbo' THEN TABLE_NAME ELSE TABLE_SCHEMA + '.' + TABLE_NAME END FROM INFORMATION_SCHEMA.TABLES ORDER BY CASE WHEN TABLE_SCHEMA = 'dbo' THEN 0 ELSE 1 END, 1",
        };
        Ok(first_column(
            self.db_query(name, database, sql, false).await?,
        ))
    }

    pub async fn db_columns(
        &self,
        name: &str,
        database: Option<&str>,
        table: &str,
    ) -> Result<Vec<ColumnInfo>> {
        let c = self.db_connection(name)?;
        match c.kind {
            DbKind::Mysql => {
                let r = self
                    .db_query(
                        name,
                        database,
                        &format!("SHOW COLUMNS FROM {}", quote_ident(c.kind, table)?),
                        false,
                    )
                    .await?;
                Ok(r.rows
                    .iter()
                    .map(|x| ColumnInfo {
                        name: s(&x[0]),
                        data_type: s(&x[1]),
                        nullable: s(&x[2]) == "YES",
                        key: s(&x[3]),
                        default: x.get(4).filter(|v| !v.is_null()).map(s),
                    })
                    .collect())
            }
            DbKind::Mssql => {
                let (schema, t) = table.split_once('.').unwrap_or(("dbo", table));
                let sql = format!(
                    "SELECT c.COLUMN_NAME, c.DATA_TYPE, c.IS_NULLABLE, CASE WHEN k.COLUMN_NAME IS NULL THEN '' ELSE 'PRI' END, c.COLUMN_DEFAULT                      FROM INFORMATION_SCHEMA.COLUMNS c LEFT JOIN (SELECT ku.TABLE_SCHEMA, ku.TABLE_NAME, ku.COLUMN_NAME FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc                      JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE ku ON tc.CONSTRAINT_NAME = ku.CONSTRAINT_NAME AND tc.TABLE_SCHEMA = ku.TABLE_SCHEMA WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY') k                      ON k.TABLE_SCHEMA = c.TABLE_SCHEMA AND k.TABLE_NAME = c.TABLE_NAME AND k.COLUMN_NAME = c.COLUMN_NAME                      WHERE c.TABLE_SCHEMA = N'{}' AND c.TABLE_NAME = N'{}' ORDER BY c.ORDINAL_POSITION",
                    schema.replace('\'', "''"),
                    t.replace('\'', "''")
                );
                let r = self.db_query(name, database, &sql, false).await?;
                Ok(r.rows
                    .iter()
                    .map(|x| ColumnInfo {
                        name: s(&x[0]),
                        data_type: s(&x[1]),
                        nullable: s(&x[2]) == "YES",
                        key: s(&x[3]),
                        default: x.get(4).filter(|v| !v.is_null()).map(s),
                    })
                    .collect())
            }
            DbKind::Postgres => {
                let (schema, t) = table.split_once('.').unwrap_or(("public", table));
                let sql = format!(
                    "SELECT column_name, data_type, is_nullable, '' AS key, column_default FROM information_schema.columns WHERE table_schema = '{}' AND table_name = '{}' ORDER BY ordinal_position",
                    schema.replace('\'', "''"),
                    t.replace('\'', "''")
                );
                let r = self.db_query(name, database, &sql, false).await?;
                Ok(r.rows
                    .iter()
                    .map(|x| ColumnInfo {
                        name: s(&x[0]),
                        data_type: s(&x[1]),
                        nullable: s(&x[2]) == "YES",
                        key: String::new(),
                        default: x.get(4).filter(|v| !v.is_null()).map(s),
                    })
                    .collect())
            }
            DbKind::Sqlite => {
                let r = self
                    .db_query(
                        name,
                        None,
                        &format!("PRAGMA table_info({})", quote_ident(c.kind, table)?),
                        false,
                    )
                    .await?;
                Ok(r.rows
                    .iter()
                    .map(|x| ColumnInfo {
                        name: s(&x[1]),
                        data_type: s(&x[2]),
                        nullable: x[3].as_i64() == Some(0),
                        key: if x[5].as_i64().unwrap_or(0) > 0 {
                            "PRI".into()
                        } else {
                            String::new()
                        },
                        default: x.get(4).filter(|v| !v.is_null()).map(s),
                    })
                    .collect())
            }
        }
    }

    /// Consultation paginée d'une table.
    pub async fn db_browse(
        &self,
        name: &str,
        database: Option<&str>,
        table: &str,
        limit: u32,
        offset: u32,
    ) -> Result<QueryResult> {
        let c = self.db_connection(name)?;
        let ident = match (c.kind, table.split_once('.')) {
            (DbKind::Postgres | DbKind::Mssql, Some((sc, t))) => {
                format!("{}.{}", quote_ident(c.kind, sc)?, quote_ident(c.kind, t)?)
            }
            _ => quote_ident(c.kind, table)?,
        };
        if c.kind == DbKind::Mssql {
            // SQL Server : pagination OFFSET … FETCH (pas de LIMIT).
            return self
                .db_query(
                    name,
                    database,
                    &format!(
                        "SELECT * FROM {ident} ORDER BY (SELECT NULL) OFFSET {offset} ROWS FETCH NEXT {} ROWS ONLY",
                        limit.clamp(1, 1000)
                    ),
                    false,
                )
                .await;
        }
        self.db_query(
            name,
            database,
            &format!(
                "SELECT * FROM {ident} LIMIT {} OFFSET {}",
                limit.clamp(1, 1000),
                offset
            ),
            false,
        )
        .await
    }

    /// Bases de données lancées dans Docker (images mysql/mariadb/postgres avec port publié).
    pub async fn db_suggestions(&self) -> Result<Vec<DbSuggestion>> {
        let d = self.docker_default();
        if !d.status().await.daemon_running {
            return Ok(vec![]);
        }
        let mut out = Vec::new();
        for c in d.containers(false).await.unwrap_or_default() {
            let img = c.image.to_ascii_lowercase();
            let (kind, inner) = if img.contains("mysql") || img.contains("mariadb") {
                (DbKind::Mysql, 3306)
            } else if img.contains("postgres") || img.contains("postgis") {
                (DbKind::Postgres, 5432)
            } else if img.contains("mssql")
                || img.contains("sql-server")
                || img.contains("azure-sql-edge")
            {
                (DbKind::Mssql, 1433)
            } else {
                continue;
            };
            // Ports « 127.0.0.1:3306->3306/tcp, … »
            let port = c.ports.split(',').find_map(|p| {
                let (host, ctr) = p.trim().split_once("->")?;
                if !ctr.starts_with(&inner.to_string()) {
                    return None;
                }
                host.rsplit(':').next()?.parse::<u16>().ok()
            });
            if let Some(port) = port {
                out.push(DbSuggestion {
                    name: c
                        .compose_project
                        .clone()
                        .map(|p| format!("{p} ({})", c.compose_service.clone().unwrap_or_default()))
                        .unwrap_or_else(|| c.name.clone()),
                    kind,
                    host: "127.0.0.1".into(),
                    port,
                    container: c.name.clone(),
                });
            }
        }
        Ok(out)
    }

    /// Dump via `mysqldump` / `pg_dump` (PATH) ou `sqlite3 .dump` natif.
    pub async fn db_dump(
        &self,
        name: &str,
        database: Option<&str>,
        dest: &std::path::Path,
    ) -> Result<String> {
        let c = self.db_connection(name)?;
        if dest.exists() {
            return Err(DevPilotError::InvalidConfig(format!(
                "{} existe déjà",
                dest.display()
            )));
        }
        let db = database.unwrap_or(&c.database).to_string();
        let pw = SecretStore::get(&c.secret_key())?.unwrap_or_default();
        let out = match c.kind {
            DbKind::Mssql => {
                // Sauvegarde écrite par le serveur, dans son dossier de sauvegarde
                // par défaut (nom relatif). COPY_ONLY : ne perturbe pas la chaîne
                // de sauvegardes existante.
                let file = format!(
                    "{}.bak",
                    dest.file_stem().unwrap_or_default().to_string_lossy()
                );
                mssql::batch(&c, Some("master"), &mssql_backup_sql(&db, &file)?).await?;
                return Ok(format!(
                    "sauvegarde {file} écrite par le serveur SQL Server dans son dossier de sauvegarde par défaut"
                ));
            }
            DbKind::Sqlite => {
                let path = c.path.clone().unwrap_or_default();
                let d = dest.to_path_buf();
                tokio::task::spawn_blocking(move || -> Result<()> {
                    let conn = rusqlite::Connection::open_with_flags(
                        &path,
                        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
                    )
                    .map_err(db_err)?;
                    conn.execute("VACUUM INTO ?1", [d.to_string_lossy()])
                        .map_err(db_err)?;
                    Ok(())
                })
                .await
                .map_err(db_err)??;
                return Ok(format!("copie SQLite écrite dans {}", dest.display()));
            }
            DbKind::Mysql => {
                let tool = which::which("mysqldump").map_err(|_| DevPilotError::ToolNotFound {
                    tool: "mysqldump".into(),
                    env: "Windows".into(),
                })?;
                let mut cmd = tokio::process::Command::new(tool);
                cmd.args([
                    "--single-transaction",
                    "--routines",
                    "-h",
                    &c.host,
                    "-P",
                    &c.port.to_string(),
                    "-u",
                    &c.user,
                    &db,
                ])
                .env("MYSQL_PWD", &pw);
                cmd.output().await?
            }
            DbKind::Postgres => {
                let tool = which::which("pg_dump").map_err(|_| DevPilotError::ToolNotFound {
                    tool: "pg_dump".into(),
                    env: "Windows".into(),
                })?;
                let mut cmd = tokio::process::Command::new(tool);
                cmd.args([
                    "-h",
                    &c.host,
                    "-p",
                    &c.port.to_string(),
                    "-U",
                    &c.user,
                    "-d",
                    &db,
                ])
                .env("PGPASSWORD", &pw);
                cmd.output().await?
            }
        };
        if !out.status.success() {
            return Err(db_err(String::from_utf8_lossy(&out.stderr)));
        }
        std::fs::write(dest, &out.stdout)?;
        Ok(format!(
            "dump de {} octets écrit dans {}",
            out.stdout.len(),
            dest.display()
        ))
    }

    /// Dumps disponibles pour une connexion dans le dossier de sauvegardes
    /// (les plus récents d'abord).
    /// SQL Server : sauvegardes complètes connues de msdb (chemins côté serveur).
    pub async fn db_backups(&self, name: &str, database: Option<&str>) -> Result<Vec<DbBackup>> {
        let c = self.db_connection(name)?;
        if c.kind == DbKind::Mssql {
            let db = database.unwrap_or(&c.database);
            let r = mssql::read(&c, Some("msdb"), &mssql_backups_sql(db)).await?;
            return Ok(r
                .rows
                .into_iter()
                .map(|row| DbBackup {
                    file: row.first().map(s).unwrap_or_default(),
                    size: row
                        .get(1)
                        .and_then(|v| s(v).parse::<f64>().ok())
                        .unwrap_or(0.0) as u64,
                    modified: row.get(2).map(s).unwrap_or_default(),
                })
                .collect());
        }
        self.local_backups(name)
    }

    fn local_backups(&self, name: &str) -> Result<Vec<DbBackup>> {
        let prefix = format!("{}-", devpilot_core::slugify(name));
        let dir = self.paths().backups_dir();
        let mut out = Vec::new();
        let Ok(rd) = std::fs::read_dir(&dir) else {
            return Ok(out);
        };
        for f in rd.flatten() {
            let file = f.file_name().to_string_lossy().to_string();
            let meta = match f.metadata() {
                Ok(m) if m.is_file() => m,
                _ => continue,
            };
            if !file.starts_with(&prefix) || !(file.ends_with(".sql") || file.ends_with(".db")) {
                continue;
            }
            let modified = meta
                .modified()
                .ok()
                .map(|t| chrono::DateTime::<chrono::Local>::from(t).to_rfc3339())
                .unwrap_or_default();
            out.push(DbBackup {
                file,
                size: meta.len(),
                modified,
            });
        }
        out.sort_by(|a, b| b.modified.cmp(&a.modified));
        Ok(out)
    }

    /// Restaure (importe) un dump dans la base. Action destructive :
    /// interdite en lecture seule, confirmation explicite obligatoire.
    /// SQLite : fichier de base (copie via l'API backup) ou script SQL ;
    /// MySQL : client `mysql` ; PostgreSQL : `psql` en une transaction.
    pub async fn db_restore(
        &self,
        name: &str,
        database: Option<&str>,
        src: &std::path::Path,
        confirmed: bool,
    ) -> Result<String> {
        let c = self.db_connection(name)?;
        if c.read_only {
            return Err(DevPilotError::Forbidden(format!(
                "connexion « {} » en lecture seule : restauration impossible",
                c.name
            )));
        }
        if c.kind != DbKind::Mssql && !src.is_file() {
            return Err(DevPilotError::InvalidConfig(format!(
                "{} introuvable",
                src.display()
            )));
        }
        let db = database.unwrap_or(&c.database).to_string();
        require_confirmation(
            Risk::Destructive,
            confirmed,
            &format!(
                "restaurer {} dans « {} »{} ({}) : les données existantes peuvent être écrasées",
                src.file_name().unwrap_or_default().to_string_lossy(),
                c.name,
                if db.is_empty() {
                    String::new()
                } else {
                    format!(" / {db}")
                },
                if c.environment.is_empty() {
                    "local"
                } else {
                    &c.environment
                }
            ),
        )?;
        let pw = SecretStore::get(&c.secret_key())?.unwrap_or_default();
        let out = match c.kind {
            DbKind::Mssql => {
                // Chemin côté serveur, choisi dans l'historique msdb.
                let file = src.to_string_lossy().to_string();
                mssql::batch(&c, Some("master"), &mssql_restore_sql(&db, &file)?).await?;
                return Ok(format!("sauvegarde {file} restaurée dans « {db} »"));
            }
            DbKind::Sqlite => {
                let path = c.path.clone().unwrap_or_default();
                let src = src.to_path_buf();
                return tokio::task::spawn_blocking(move || -> Result<String> {
                    let mut conn = rusqlite::Connection::open(&path).map_err(db_err)?;
                    if is_sqlite_file(&src) {
                        conn.restore(
                            rusqlite::DatabaseName::Main,
                            &src,
                            None::<fn(rusqlite::backup::Progress)>,
                        )
                        .map_err(db_err)?;
                        Ok("base SQLite restaurée".into())
                    } else {
                        let sql = std::fs::read_to_string(&src)?;
                        let tx = conn.transaction().map_err(db_err)?;
                        tx.execute_batch(&sql).map_err(db_err)?;
                        tx.commit().map_err(db_err)?;
                        Ok("script SQL importé".into())
                    }
                })
                .await
                .map_err(db_err)?;
            }
            DbKind::Mysql => {
                let tool = which::which("mysql").map_err(|_| DevPilotError::ToolNotFound {
                    tool: "mysql".into(),
                    env: "Windows".into(),
                })?;
                let mut cmd = tokio::process::Command::new(tool);
                cmd.args(["-h", &c.host, "-P", &c.port.to_string(), "-u", &c.user, &db])
                    .env("MYSQL_PWD", &pw)
                    .stdin(std::fs::File::open(src)?);
                cmd.output().await?
            }
            DbKind::Postgres => {
                let tool = which::which("psql").map_err(|_| DevPilotError::ToolNotFound {
                    tool: "psql".into(),
                    env: "Windows".into(),
                })?;
                let mut cmd = tokio::process::Command::new(tool);
                cmd.args([
                    "-v",
                    "ON_ERROR_STOP=1",
                    "--single-transaction",
                    "-q",
                    "-h",
                    &c.host,
                    "-p",
                    &c.port.to_string(),
                    "-U",
                    &c.user,
                    "-d",
                    &db,
                    "-f",
                ])
                .arg(src)
                .env("PGPASSWORD", &pw);
                cmd.output().await?
            }
        };
        if !out.status.success() {
            return Err(db_err(String::from_utf8_lossy(&out.stderr)));
        }
        Ok(format!(
            "dump {} restauré dans « {} »",
            src.display(),
            c.name
        ))
    }
}

/// Dump présent dans le dossier de sauvegardes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbBackup {
    pub file: String,
    pub size: u64,
    pub modified: String,
}

fn mssql_str(v: &str) -> Result<String> {
    if v.is_empty() || v.chars().any(|c| c.is_control()) {
        return Err(DevPilotError::InvalidConfig(format!(
            "valeur invalide : {v}"
        )));
    }
    Ok(format!("N'{}'", v.replace('\'', "''")))
}

fn mssql_backup_sql(db: &str, file: &str) -> Result<String> {
    Ok(format!(
        "BACKUP DATABASE {} TO DISK = {} WITH COPY_ONLY, INIT, CHECKSUM",
        quote_ident(DbKind::Mssql, db)?,
        mssql_str(file)?
    ))
}

/// Base passée en utilisateur unique le temps de la restauration
/// (connexions actives annulées), puis remise en multi-utilisateur.
fn mssql_restore_sql(db: &str, file: &str) -> Result<String> {
    let d = quote_ident(DbKind::Mssql, db)?;
    let f = mssql_str(file)?;
    Ok(format!(
        "IF DB_ID({n}) IS NOT NULL ALTER DATABASE {d} SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
         BEGIN TRY RESTORE DATABASE {d} FROM DISK = {f} WITH REPLACE, CHECKSUM; END TRY
         BEGIN CATCH IF DB_ID({n}) IS NOT NULL ALTER DATABASE {d} SET MULTI_USER; THROW; END CATCH;
         ALTER DATABASE {d} SET MULTI_USER;",
        n = mssql_str(db)?
    ))
}

fn mssql_backups_sql(db: &str) -> String {
    format!(
        "SELECT TOP 50 m.physical_device_name, CAST(b.backup_size AS float), CONVERT(nvarchar(33), b.backup_finish_date, 126)          FROM dbo.backupset b JOIN dbo.backupmediafamily m ON m.media_set_id = b.media_set_id          WHERE b.database_name = N'{}' AND b.type = 'D' AND m.device_type IN (2, 102) ORDER BY b.backup_finish_date DESC",
        db.replace('\'', "''")
    )
}

fn is_sqlite_file(p: &std::path::Path) -> bool {
    use std::io::Read;
    let mut h = [0u8; 16];
    std::fs::File::open(p)
        .and_then(|mut f| f.read_exact(&mut h))
        .map(|_| &h == b"SQLite format 3\0")
        .unwrap_or(false)
}

async fn run_sqlx<'c, C, R>(
    conn: &'c mut C,
    sql: &str,
    read: bool,
    cell: fn(&R, usize) -> Value,
    aff: fn(&<R::Database as sqlx::Database>::QueryResult) -> u64,
) -> Result<QueryResult>
where
    for<'e> &'e mut C: sqlx::Executor<'e, Database = R::Database>,
    R: sqlx::Row,
    R::Database: sqlx::Database<Row = R>,
    for<'q> <R::Database as sqlx::Database>::Arguments<'q>: sqlx::IntoArguments<'q, R::Database>,
{
    use futures::TryStreamExt;
    if !read {
        let r = sqlx::query(sql).execute(&mut *conn).await.map_err(db_err)?;
        return Ok(QueryResult {
            columns: vec![],
            rows: vec![],
            affected: Some(aff(&r)),
            truncated: false,
            duration_ms: 0,
        });
    }
    let mut stream = sqlx::raw_sql(sql).fetch(&mut *conn);
    let mut columns: Vec<String> = Vec::new();
    let mut rows = Vec::new();
    let mut truncated = false;
    while let Some(r) = stream.try_next().await.map_err(db_err)? {
        if columns.is_empty() {
            columns = r.columns().iter().map(|c| c.name().to_string()).collect();
        }
        if rows.len() >= MAX_ROWS {
            truncated = true;
            break;
        }
        rows.push((0..r.len()).map(|i| cell(&r, i)).collect());
    }
    Ok(QueryResult {
        columns,
        rows,
        affected: None,
        truncated,
        duration_ms: 0,
    })
}

fn first_column(r: QueryResult) -> Vec<String> {
    r.rows
        .into_iter()
        .filter_map(|x| x.into_iter().next())
        .map(|v| s(&v))
        .collect()
}

fn s(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// Microsoft SQL Server via tiberius (TDS). TLS via le magasin de
/// certificats Windows (SChannel).
mod mssql {
    use super::*;
    use tiberius::{AuthMethod, Client, ColumnData, Config, EncryptionLevel, QueryItem};
    use tokio::net::TcpStream;
    use tokio_util::compat::TokioAsyncWriteCompatExt;

    type Conn = Client<tokio_util::compat::Compat<TcpStream>>;

    pub(super) async fn run(
        c: &DbConnection,
        database: Option<&str>,
        sql: &str,
        read: bool,
    ) -> Result<QueryResult> {
        let mut client = connect(c, database).await?;
        run_on(&mut client, c, sql, read).await
    }

    /// Exécute un lot T-SQL sans paramètres (BACKUP / RESTORE / ALTER DATABASE).
    pub(super) async fn batch(c: &DbConnection, database: Option<&str>, sql: &str) -> Result<()> {
        let mut client = connect(c, database).await?;
        client
            .simple_query(sql)
            .await
            .map_err(db_err)?
            .into_results()
            .await
            .map_err(db_err)?;
        Ok(())
    }

    /// Lecture sans transaction (requêtes de métadonnées sur msdb).
    pub(super) async fn read(
        c: &DbConnection,
        database: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult> {
        let mut client = connect(c, database).await?;
        collect(&mut client, sql).await
    }

    async fn connect(c: &DbConnection, database: Option<&str>) -> Result<Conn> {
        let mut cfg = Config::new();
        cfg.host(&c.host);
        cfg.port(if c.port == 0 { 1433 } else { c.port });
        let db = database.unwrap_or(&c.database);
        if !db.is_empty() {
            cfg.database(db);
        }
        cfg.application_name("DevPilot");
        cfg.encryption(EncryptionLevel::Required);
        if c.trust_server_certificate && c.is_local() {
            cfg.trust_cert();
        }
        if c.windows_auth {
            #[cfg(windows)]
            cfg.authentication(AuthMethod::Integrated);
            #[cfg(not(windows))]
            return Err(DevPilotError::Other(
                "authentification Windows indisponible".into(),
            ));
        } else {
            let pw = SecretStore::get(&c.secret_key())?.unwrap_or_default();
            cfg.authentication(AuthMethod::sql_server(&c.user, &pw));
        }
        let tcp = tokio::time::timeout(Duration::from_secs(15), TcpStream::connect(cfg.get_addr()))
            .await
            .map_err(|_| db_err("délai de connexion dépassé"))?
            .map_err(db_err)?;
        tcp.set_nodelay(true).ok();
        Client::connect(cfg, tcp.compat_write()).await.map_err(|e| {
            let m = e.to_string();
            if m.to_lowercase().contains("certificat") || m.to_lowercase().contains("certificate") {
                db_err(format!("{m} — certificat non reconnu ; pour une instance locale (Docker), cochez « faire confiance au certificat »"))
            } else {
                db_err(m)
            }
        })
    }

    async fn run_on(
        client: &mut Conn,
        c: &DbConnection,
        sql: &str,
        read: bool,
    ) -> Result<QueryResult> {
        if read && c.read_only {
            // Pas de session en lecture seule sous SQL Server : la lecture
            // s'exécute dans une transaction systématiquement annulée.
            client
                .simple_query("BEGIN TRANSACTION")
                .await
                .map_err(db_err)?
                .into_results()
                .await
                .map_err(db_err)?;
            let r = collect(client, sql).await;
            if let Ok(st) = client
                .simple_query("IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION")
                .await
            {
                let _ = st.into_results().await;
            }
            return r;
        }
        if !read {
            let r = client.execute(sql, &[]).await.map_err(db_err)?;
            return Ok(QueryResult {
                columns: vec![],
                rows: vec![],
                affected: Some(r.total()),
                truncated: false,
                duration_ms: 0,
            });
        }
        collect(client, sql).await
    }

    async fn collect(client: &mut Conn, sql: &str) -> Result<QueryResult> {
        use futures::TryStreamExt;
        let mut stream = client.simple_query(sql).await.map_err(db_err)?;
        let mut columns = Vec::new();
        let mut rows = Vec::new();
        let mut truncated = false;
        let mut sets = 0;
        while let Some(item) = stream.try_next().await.map_err(db_err)? {
            match item {
                QueryItem::Metadata(m) => {
                    sets += 1;
                    if sets == 1 {
                        columns = m.columns().iter().map(|c| c.name().to_string()).collect();
                    }
                }
                // Seul le premier jeu de résultats est affiché.
                QueryItem::Row(r) if sets == 1 => {
                    if rows.len() >= MAX_ROWS {
                        truncated = true;
                    } else {
                        rows.push(r.into_iter().map(cell).collect());
                    }
                }
                QueryItem::Row(_) => {}
            }
        }
        Ok(QueryResult {
            columns,
            rows,
            affected: None,
            truncated,
            duration_ms: 0,
        })
    }

    pub(super) fn cell(v: ColumnData<'static>) -> Value {
        use tiberius::FromSql;
        let text = |s: String| Value::String(s);
        match &v {
            ColumnData::U8(x) => x.map(Value::from).unwrap_or(Value::Null),
            ColumnData::I16(x) => x.map(Value::from).unwrap_or(Value::Null),
            ColumnData::I32(x) => x.map(Value::from).unwrap_or(Value::Null),
            ColumnData::I64(x) => x.map(Value::from).unwrap_or(Value::Null),
            ColumnData::F32(x) => x.map(Value::from).unwrap_or(Value::Null),
            ColumnData::F64(x) => x.map(Value::from).unwrap_or(Value::Null),
            ColumnData::Bit(x) => x.map(Value::Bool).unwrap_or(Value::Null),
            ColumnData::String(x) => x
                .as_ref()
                .map(|s| text(s.to_string()))
                .unwrap_or(Value::Null),
            ColumnData::Guid(x) => x.map(|g| text(g.to_string())).unwrap_or(Value::Null),
            ColumnData::Binary(x) => x
                .as_ref()
                .map(|b| text(format!("<{} octets>", b.len())))
                .unwrap_or(Value::Null),
            ColumnData::Numeric(x) => x.map(|n| text(n.to_string())).unwrap_or(Value::Null),
            ColumnData::Xml(x) => x
                .as_ref()
                .map(|s| text(s.to_string()))
                .unwrap_or(Value::Null),
            ColumnData::DateTime(_) | ColumnData::SmallDateTime(_) | ColumnData::DateTime2(_) => {
                chrono::NaiveDateTime::from_sql(&v)
                    .ok()
                    .flatten()
                    .map(|d| text(d.to_string()))
                    .unwrap_or(Value::Null)
            }
            ColumnData::Date(_) => chrono::NaiveDate::from_sql(&v)
                .ok()
                .flatten()
                .map(|d| text(d.to_string()))
                .unwrap_or(Value::Null),
            ColumnData::Time(_) => chrono::NaiveTime::from_sql(&v)
                .ok()
                .flatten()
                .map(|d| text(d.to_string()))
                .unwrap_or(Value::Null),
            ColumnData::DateTimeOffset(_) => chrono::DateTime::<chrono::Utc>::from_sql(&v)
                .ok()
                .flatten()
                .map(|d| text(d.to_rfc3339()))
                .unwrap_or(Value::Null),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_queries() {
        assert!(is_read_query("  -- commentaire\nSELECT * FROM t"));
        assert!(is_read_query(
            "/* x */ with a as (select 1) select * from a"
        ));
        assert!(!is_read_query("WITH a AS (SELECT 1) DELETE FROM t"));
        assert!(!is_read_query("insert into t values (1)"));
        assert_eq!(query_risk("DELETE FROM users"), Risk::Destructive);
        assert_eq!(
            query_risk("delete from users where id = 1"),
            Risk::Sensitive
        );
        assert_eq!(query_risk("DROP TABLE x"), Risk::Destructive);
        assert_eq!(query_risk("select 1"), Risk::Safe);
    }

    #[test]
    fn single_statement_only() {
        assert!(single_statement("select 1;").is_ok());
        assert!(single_statement("select ';' as x").is_ok());
        assert!(single_statement("select 1; drop table t").is_err());
        assert!(single_statement("  ").is_err());
    }

    #[test]
    fn mssql_specifics() {
        assert_eq!(
            quote_ident(DbKind::Mssql, "ma]table").unwrap(),
            "[ma]]table]"
        );
        assert_eq!(
            mssql::cell(tiberius::ColumnData::I32(Some(42))),
            Value::from(42)
        );
        assert_eq!(
            mssql::cell(tiberius::ColumnData::String(Some("Zoé".into()))),
            Value::String("Zoé".into())
        );
        assert_eq!(mssql::cell(tiberius::ColumnData::Bit(None)), Value::Null);
        let (e, _d) = crate::test_engine();
        let remote = DbConnection {
            name: "prod".into(),
            kind: DbKind::Mssql,
            host: "sql.entreprise.fr".into(),
            port: 1433,
            database: "app".into(),
            user: "u".into(),
            path: None,
            read_only: true,
            environment: String::new(),
            project: None,
            windows_auth: false,
            trust_server_certificate: true,
        };
        assert!(
            matches!(
                e.save_db_connection(remote, None),
                Err(DevPilotError::Forbidden(_))
            ),
            "pas de contournement TLS à distance"
        );
    }

    #[test]
    fn identifiers_are_quoted() {
        assert_eq!(quote_ident(DbKind::Mysql, "a`b").unwrap(), "`a``b`");
        assert_eq!(
            quote_ident(DbKind::Postgres, "ta\"ble").unwrap(),
            "\"ta\"\"ble\""
        );
    }

    #[tokio::test]
    async fn sqlite_end_to_end_with_read_only_and_confirmation() {
        let (e, dir) = crate::test_engine();
        let path = dir.path().join("demo été.db");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch("CREATE TABLE users (id INTEGER PRIMARY KEY, nom TEXT NOT NULL); INSERT INTO users (nom) VALUES ('Zoé'), ('Loïc');").unwrap();
        }
        let mut conn = DbConnection {
            name: "demo".into(),
            kind: DbKind::Sqlite,
            host: String::new(),
            port: 0,
            database: String::new(),
            user: String::new(),
            path: Some(path.to_string_lossy().into()),
            read_only: true,
            environment: "local".into(),
            project: None,
            windows_auth: false,
            trust_server_certificate: false,
        };
        e.save_db_connection(conn.clone(), None).unwrap();
        assert!(e.db_test("demo").await.unwrap().starts_with('3'));
        assert_eq!(e.db_tables("demo", None).await.unwrap(), ["users"]);
        let cols = e.db_columns("demo", None, "users").await.unwrap();
        assert_eq!(cols[0].key, "PRI");
        let r = e.db_browse("demo", None, "users", 10, 0).await.unwrap();
        assert_eq!(r.columns, ["id", "nom"]);
        assert_eq!(r.rows[0][1], Value::String("Zoé".into()));
        // lecture seule
        assert!(matches!(
            e.db_query("demo", None, "DELETE FROM users WHERE id = 1", true)
                .await,
            Err(DevPilotError::Forbidden(_))
        ));
        // écriture : confirmation requise puis effective
        conn.read_only = false;
        e.save_db_connection(conn, None).unwrap();
        assert!(matches!(
            e.db_query("demo", None, "DELETE FROM users", false).await,
            Err(DevPilotError::ConfirmationRequired(_))
        ));
        let r = e
            .db_query("demo", None, "DELETE FROM users WHERE id = 1", true)
            .await
            .unwrap();
        assert_eq!(r.affected, Some(1));
        // Seules les requêtes exécutées avec succès sont historisées.
        assert_eq!(e.db_history().unwrap().len(), 5);
        let dump = dir.path().join("copie.db");
        e.db_dump("demo", None, &dump).await.unwrap();
        assert!(dump.exists());
        // restauration : confirmation requise, puis la copie remplace la base
        let c = rusqlite::Connection::open(&path).unwrap();
        c.execute("DELETE FROM users", []).unwrap();
        drop(c);
        assert!(matches!(
            e.db_restore("demo", None, &dump, false).await,
            Err(DevPilotError::ConfirmationRequired(_))
        ));
        e.db_restore("demo", None, &dump, true).await.unwrap();
        let r = e.db_browse("demo", None, "users", 10, 0).await.unwrap();
        assert_eq!(r.rows.len(), 1);
        // script SQL
        let script = dir.path().join("ajout.sql");
        std::fs::write(&script, "INSERT INTO users (nom) VALUES ('Émile');").unwrap();
        e.db_restore("demo", None, &script, true).await.unwrap();
        let r = e.db_browse("demo", None, "users", 10, 0).await.unwrap();
        assert_eq!(r.rows.len(), 2);
        // liste des sauvegardes
        let bdir = e.paths().backups_dir();
        std::fs::create_dir_all(&bdir).unwrap();
        std::fs::copy(&dump, bdir.join("demo-20260101-000000.db")).unwrap();
        std::fs::write(bdir.join("autre-20260101-000000.sql"), "").unwrap();
        let b = e.db_backups("demo", None).await.unwrap();
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].file, "demo-20260101-000000.db");
    }

    #[test]
    fn mssql_backup_statements() {
        let b = mssql_backup_sql("app]x", "app-1.bak").unwrap();
        assert_eq!(
            b,
            "BACKUP DATABASE [app]]x] TO DISK = N'app-1.bak' WITH COPY_ONLY, INIT, CHECKSUM"
        );
        let r = mssql_restore_sql("app", r"C:\b\l'a.bak").unwrap();
        assert!(r.contains(r"RESTORE DATABASE [app] FROM DISK = N'C:\b\l''a.bak' WITH REPLACE"));
        assert!(r.contains("SET SINGLE_USER") && r.ends_with("SET MULTI_USER;"));
        assert!(mssql_backup_sql(
            "app", "a
b"
        )
        .is_err());
        assert!(mssql_backups_sql("o'k").contains("N'o''k'"));
    }

    #[tokio::test]
    async fn restore_refused_when_read_only() {
        let (e, dir) = crate::test_engine();
        let path = dir.path().join("ro.db");
        rusqlite::Connection::open(&path).unwrap();
        e.save_db_connection(
            DbConnection {
                name: "ro".into(),
                kind: DbKind::Sqlite,
                host: String::new(),
                port: 0,
                database: String::new(),
                user: String::new(),
                path: Some(path.to_string_lossy().into()),
                read_only: true,
                environment: "local".into(),
                project: None,
                windows_auth: false,
                trust_server_certificate: false,
            },
            None,
        )
        .unwrap();
        assert!(matches!(
            e.db_restore("ro", None, &path, true).await,
            Err(DevPilotError::Forbidden(_))
        ));
    }
}

/// Test d'intégration SQL Server réel (ignoré par défaut).
/// `DEVPILOT_MSSQL_TEST="127.0.0.1:14333:<mot de passe sa>" cargo test -p devpilot-engine mssql_live -- --ignored`
#[cfg(test)]
mod mssql_live {
    use super::*;

    #[tokio::test]
    #[ignore]
    async fn mssql_live() {
        let Ok(spec) = std::env::var("DEVPILOT_MSSQL_TEST") else {
            return;
        };
        let mut it = spec.splitn(3, ':');
        let (host, port, pw) = (
            it.next().unwrap().to_string(),
            it.next().unwrap().parse().unwrap(),
            it.next().unwrap().to_string(),
        );
        let (e, _d) = crate::test_engine();
        let mut c = DbConnection {
            name: "live-mssql".into(),
            kind: DbKind::Mssql,
            host,
            port,
            database: "master".into(),
            user: "sa".into(),
            path: None,
            read_only: false,
            environment: "docker".into(),
            project: None,
            windows_auth: false,
            trust_server_certificate: true,
        };
        e.save_db_connection(c.clone(), Some(&pw)).unwrap();
        e.db_query(
            "live-mssql",
            None,
            "IF DB_ID('dp_it') IS NULL CREATE DATABASE dp_it",
            true,
        )
        .await
        .unwrap();
        let db = Some("dp_it");
        e.db_query(
            "live-mssql",
            db,
            "IF OBJECT_ID('dbo.t') IS NOT NULL DROP TABLE dbo.t",
            true,
        )
        .await
        .unwrap();
        e.db_query(
            "live-mssql",
            db,
            "CREATE TABLE dbo.t (id INT PRIMARY KEY, nom NVARCHAR(20) NULL)",
            true,
        )
        .await
        .unwrap();
        e.db_query(
            "live-mssql",
            db,
            "INSERT INTO dbo.t VALUES (1, N'a'), (2, N'b'), (3, NULL)",
            true,
        )
        .await
        .unwrap();

        assert!(e
            .db_databases("live-mssql")
            .await
            .unwrap()
            .contains(&"dp_it".to_string()));
        assert_eq!(e.db_tables("live-mssql", db).await.unwrap(), ["t"]);
        let cols = e.db_columns("live-mssql", db, "t").await.unwrap();
        assert_eq!(
            (
                cols[0].name.as_str(),
                cols[0].key.as_str(),
                cols[1].nullable
            ),
            ("id", "PRI", true)
        );
        let page = e.db_browse("live-mssql", db, "t", 2, 1).await.unwrap();
        assert_eq!(page.rows.len(), 2, "pagination OFFSET/FETCH");

        // Lecture seule : écriture refusée, lecture OK (transaction annulée).
        c.read_only = true;
        e.save_db_connection(c.clone(), None).unwrap();
        assert!(matches!(
            e.db_query(
                "live-mssql",
                db,
                "UPDATE dbo.t SET nom = 'x' WHERE id = 1",
                true
            )
            .await,
            Err(DevPilotError::Forbidden(_))
        ));
        let r = e
            .db_query("live-mssql", db, "SELECT COUNT(*) AS n FROM dbo.t", false)
            .await
            .unwrap();
        assert_eq!(r.rows[0][0], Value::from(3));
        // Sauvegarde côté serveur puis restauration (connexion réinscriptible).
        c.read_only = false;
        e.save_db_connection(c, None).unwrap();
        e.db_dump("live-mssql", db, &_d.path().join("dp_it-live.bak"))
            .await
            .unwrap();
        let b = e.db_backups("live-mssql", db).await.unwrap();
        assert!(b[0].file.ends_with("dp_it-live.bak"), "{b:?}");
        e.db_query("live-mssql", db, "DELETE FROM dbo.t WHERE id > 0", true)
            .await
            .unwrap();
        assert!(matches!(
            e.db_restore("live-mssql", db, std::path::Path::new(&b[0].file), false)
                .await,
            Err(DevPilotError::ConfirmationRequired(_))
        ));
        e.db_restore("live-mssql", db, std::path::Path::new(&b[0].file), true)
            .await
            .unwrap();
        let r = e
            .db_query("live-mssql", db, "SELECT COUNT(*) AS n FROM dbo.t", false)
            .await
            .unwrap();
        assert_eq!(r.rows[0][0], Value::from(3));
    }
}
