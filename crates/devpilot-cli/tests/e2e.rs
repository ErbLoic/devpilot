//! Tests de bout en bout : le vrai binaire `devpilot-cli`, isolé dans un
//! `DEVPILOT_HOME` temporaire (aucun effet sur la configuration du poste).
//! N'utilisent ni Docker, ni réseau, ni coffre Windows.

use serde_json::Value;
use std::path::Path;
use std::process::{Command, Output, Stdio};

struct Env {
    home: tempfile::TempDir,
    work: tempfile::TempDir,
}

impl Env {
    fn new() -> Self {
        Self {
            home: tempfile::tempdir().unwrap(),
            work: tempfile::tempdir().unwrap(),
        }
    }

    fn run(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_devpilot-cli"))
            .args(args)
            .env("DEVPILOT_HOME", self.home.path())
            .env("NO_COLOR", "1")
            .current_dir(self.work.path())
            .stdin(Stdio::null())
            .output()
            .expect("lancement du binaire")
    }

    /// Exécute avec `--json` et renvoie (code de sortie, JSON de stdout ou d'erreur).
    fn json(&self, args: &[&str]) -> (i32, Value) {
        let mut a = vec!["--json"];
        a.extend_from_slice(args);
        let o = self.run(&a);
        // Résultat sur stdout ; erreur structurée sur stderr.
        let mut text = String::from_utf8_lossy(&o.stdout).into_owned();
        if text.trim().is_empty() {
            text = String::from_utf8_lossy(&o.stderr)
                .lines()
                .filter(|l| l.starts_with('{'))
                .collect();
        }
        let v = if text.trim().is_empty() {
            Value::Null
        } else {
            serde_json::from_str(&text).unwrap_or_else(|e| panic!("JSON invalide ({e}) : {text}"))
        };
        (o.status.code().unwrap_or(-1), v)
    }

    fn symfony_project(&self, name: &str) -> String {
        let p = self.work.path().join(name);
        std::fs::create_dir_all(p.join("bin")).unwrap();
        std::fs::write(
            p.join("composer.json"),
            r#"{"require":{"symfony/framework-bundle":"^7.0"}}"#,
        )
        .unwrap();
        std::fs::write(p.join("bin/console"), "").unwrap();
        p.to_string_lossy().into_owned()
    }
}

fn path(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

#[test]
fn version_and_help() {
    let e = Env::new();
    let o = e.run(&["--version"]);
    assert!(o.status.success());
    assert!(String::from_utf8_lossy(&o.stdout).contains(env!("CARGO_PKG_VERSION")));
    let o = e.run(&["--help"]);
    assert!(String::from_utf8_lossy(&o.stdout).contains("project"));
}

#[test]
fn completions_are_generated() {
    let e = Env::new();
    for shell in ["powershell", "bash"] {
        let o = e.run(&["completions", shell]);
        assert!(o.status.success(), "{shell}");
        assert!(o.stdout.len() > 500, "{shell} : sortie trop courte");
    }
}

#[test]
fn project_lifecycle_with_confirmation() {
    let e = Env::new();
    let dir = e.symfony_project("demo");

    // Ajout sans --yes : refusé, rien n'est enregistré.
    let (code, v) = e.json(&["project", "add", &dir]);
    assert_eq!(code, 7, "{v}");
    assert!(v["error"]["hint"].as_str().unwrap().contains("--yes"));
    assert_eq!(e.json(&["project", "list"]).1, Value::Array(vec![]));

    // Ajout confirmé : Symfony détecté.
    let (code, v) = e.json(&["-y", "project", "add", &dir]);
    assert_eq!(code, 0, "{v}");
    assert_eq!(v["symfony"]["enabled"], true);
    let (_, list) = e.json(&["project", "list"]);
    assert_eq!(list[0]["slug"], "demo");

    // Export TOML lisible.
    let o = e.run(&["project", "export", "demo"]);
    assert!(o.status.success());
    assert!(String::from_utf8_lossy(&o.stdout).contains("[symfony]"));

    // Suppression : la configuration disparaît, jamais les fichiers.
    let (code, _) = e.json(&["-y", "project", "remove", "demo"]);
    assert_eq!(code, 0);
    assert_eq!(e.json(&["project", "list"]).1, Value::Array(vec![]));
    assert!(Path::new(&dir).join("composer.json").exists());
}

#[test]
fn unknown_project_has_dedicated_exit_code() {
    let e = Env::new();
    let (code, v) = e.json(&["project", "info", "inexistant"]);
    assert_eq!(code, 3);
    assert!(v["error"]["message"]
        .as_str()
        .unwrap()
        .contains("inexistant"));
}

#[test]
fn sqlite_database_workflow() {
    let e = Env::new();
    let db = path(&e.work.path().join("app.db"));
    rusqlite::Connection::open(&db).unwrap(); // fichier vide existant
    let (code, _) = e.json(&[
        "db",
        "add",
        "--name",
        "app",
        "--kind",
        "sqlite",
        "--path",
        &db,
        "--writable",
    ]);
    assert_eq!(code, 0);

    // Écriture : confirmation obligatoire.
    let (code, _) = e.json(&[
        "db",
        "query",
        "app",
        "CREATE TABLE t(id INTEGER PRIMARY KEY, nom TEXT)",
    ]);
    assert_eq!(code, 7);
    assert_eq!(
        std::fs::metadata(&db).unwrap().len(),
        0,
        "rien n'a été écrit"
    );

    assert_eq!(
        e.json(&[
            "-y",
            "db",
            "query",
            "app",
            "CREATE TABLE t(id INTEGER PRIMARY KEY, nom TEXT)"
        ])
        .0,
        0
    );
    assert_eq!(
        e.json(&[
            "-y",
            "db",
            "query",
            "app",
            "INSERT INTO t(nom) VALUES ('Zoé'), ('Léo')"
        ])
        .0,
        0
    );

    // Lecture : sans confirmation.
    let (code, v) = e.json(&["db", "query", "app", "SELECT nom FROM t ORDER BY id"]);
    assert_eq!(code, 0, "{v}");
    assert_eq!(v["columns"][0], "nom");
    assert_eq!(v["rows"][0][0], "Zoé");
    assert_eq!(v["rows"].as_array().unwrap().len(), 2);

    let (_, tables) = e.json(&["db", "tables", "app"]);
    assert!(tables.to_string().contains("\"t\""), "{tables}");
}

#[test]
fn read_only_connection_refuses_writes_even_with_yes() {
    let e = Env::new();
    let db = path(&e.work.path().join("ro.db"));
    rusqlite_create(&db);
    e.json(&[
        "db", "add", "--name", "ro", "--kind", "sqlite", "--path", &db,
    ]);
    let (code, v) = e.json(&["-y", "db", "query", "ro", "DELETE FROM t"]);
    assert_eq!(code, 7, "{v}");
    assert!(v["error"]["message"]
        .as_str()
        .unwrap()
        .contains("lecture seule"));
    let (code, v) = e.json(&["db", "query", "ro", "SELECT count(*) AS n FROM t"]);
    assert_eq!(code, 0, "{v}");
    assert_eq!(v["rows"][0][0], 1);
}

/// Base SQLite d'une ligne, créée hors DevPilot.
fn rusqlite_create(db: &str) {
    rusqlite::Connection::open(db)
        .unwrap()
        .execute_batch("CREATE TABLE t(x INTEGER); INSERT INTO t VALUES (1)")
        .unwrap();
}

#[test]
fn multiple_statements_are_refused() {
    let e = Env::new();
    let db = path(&e.work.path().join("m.db"));
    rusqlite_create(&db);
    e.json(&[
        "db",
        "add",
        "--name",
        "m",
        "--kind",
        "sqlite",
        "--path",
        &db,
        "--writable",
    ]);
    let (code, v) = e.json(&["-y", "db", "query", "m", "SELECT 1; DROP TABLE t"]);
    assert_ne!(code, 0, "{v}");
    assert!(v["error"]["message"]
        .as_str()
        .unwrap()
        .contains("une seule instruction"));
}

#[test]
fn backup_never_overwrites() {
    let e = Env::new();
    e.json(&["project", "list"]); // initialise la base DevPilot
    let dest = path(&e.work.path().join("devpilot-backup.db"));
    let (code, v) = e.json(&["backup", &dest]);
    assert_eq!(code, 0, "{v}");
    assert!(std::fs::metadata(&dest).unwrap().len() > 0);
    // La sauvegarde est une base SQLite lisible.
    rusqlite::Connection::open(&dest)
        .unwrap()
        .query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
        .unwrap();
    let (code, v) = e.json(&["backup", &dest]);
    assert_ne!(code, 0, "écrasement refusé : {v}");
}
