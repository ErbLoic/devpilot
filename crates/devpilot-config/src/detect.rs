//! Détection automatique de la configuration d'un projet existant.
//!
//! Ne lit que des fichiers de description (composer.json, package.json, fichiers
//! Compose…) et uniquement les **noms** des variables des fichiers `.env`, jamais
//! leurs valeurs. N'exécute aucun script du dépôt.

use crate::project::*;
use devpilot_core::{DevPilotError, Result};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct Detection {
    /// Fichiers/marqueurs trouvés (ex. `composer.json`, `bin/console`).
    pub markers: Vec<String>,
    pub project_type: String,
    pub compose_services: Vec<String>,
    pub package_scripts: Vec<String>,
    pub composer_scripts: Vec<String>,
    pub env_keys: Vec<String>,
    pub notes: Vec<String>,
    /// Configuration proposée, modifiable avant validation.
    pub proposal: ProjectConfig,
}

const MARKERS: &[&str] = &[
    "composer.json",
    "composer.lock",
    "symfony.lock",
    "package.json",
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "Dockerfile",
    "compose.yaml",
    "compose.yml",
    "docker-compose.yml",
    "docker-compose.yaml",
    "compose.override.yaml",
    "docker-compose.override.yml",
    ".env",
    ".env.local",
    ".git",
    ".gitlab-ci.yml",
    "Makefile",
    "bin/console",
    "phpunit.xml",
    "phpunit.dist.xml",
    "phpunit.xml.dist",
    "phpstan.neon",
    "phpstan.neon.dist",
    "psalm.xml",
    ".php-cs-fixer.php",
    ".php-cs-fixer.dist.php",
    "phpcs.xml",
    "phpcs.xml.dist",
    "rector.php",
    "tsconfig.json",
    "biome.json",
    "eslint.config.js",
    ".eslintrc.json",
    ".prettierrc",
];

/// Analyse un dossier. `fs_path` doit être accessible depuis Windows (chemin local
/// ou `\\wsl.localhost\…`). `config_path` est le chemin enregistré dans la
/// configuration (peut être un chemin Linux pour un projet WSL).
pub fn detect_project(
    fs_path: &Path,
    config_path: &str,
    env: EnvKind,
    distribution: Option<String>,
) -> Result<Detection> {
    if !fs_path.is_dir() {
        return Err(DevPilotError::InvalidConfig(format!(
            "dossier introuvable : {}",
            fs_path.display()
        )));
    }
    let has = |f: &str| fs_path.join(f).exists();
    let markers: Vec<String> = MARKERS
        .iter()
        .filter(|m| has(m))
        .map(|m| m.to_string())
        .collect();

    let name = fs_path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "projet".into());
    let mut cfg = ProjectConfig::new(&name, config_path);
    cfg.project.environment = env;
    cfg.project.distribution = distribution;
    let mut notes = Vec::new();

    // --- Composer / Symfony -------------------------------------------------
    let mut composer_scripts = Vec::new();
    let mut is_symfony = has("bin/console") || has("symfony.lock");
    if let Some(json) = read_json(&fs_path.join("composer.json")) {
        if let Some(req) = json.get("require").and_then(|r| r.as_object()) {
            if let Some(php) = req.get("php").and_then(|v| v.as_str()) {
                cfg.project.php_version = Some(php.to_string());
            }
            if req
                .keys()
                .any(|k| k.starts_with("symfony/framework-bundle"))
            {
                is_symfony = true;
            }
            if req.contains_key("symfony/messenger") {
                cfg.messenger.enabled = true;
            }
        }
        if let Some(desc) = json.get("description").and_then(|v| v.as_str()) {
            cfg.project.description = desc.to_string();
        }
        if let Some(s) = json.get("scripts").and_then(|v| v.as_object()) {
            composer_scripts = s.keys().cloned().collect();
        }
    }
    if is_symfony {
        cfg.symfony.enabled = true;
    }

    // --- Front-end ------------------------------------------------------------
    let mut package_scripts = Vec::new();
    if let Some(json) = read_json(&fs_path.join("package.json")) {
        cfg.frontend.enabled = true;
        cfg.frontend.package_manager = if has("pnpm-lock.yaml") {
            PackageManager::Pnpm
        } else if has("yarn.lock") {
            PackageManager::Yarn
        } else {
            PackageManager::Npm
        };
        if let Some(pm) = json.get("packageManager").and_then(|v| v.as_str()) {
            if pm.starts_with("pnpm") {
                cfg.frontend.package_manager = PackageManager::Pnpm;
            } else if pm.starts_with("yarn") {
                cfg.frontend.package_manager = PackageManager::Yarn;
            }
        }
        if let Some(s) = json.get("scripts").and_then(|v| v.as_object()) {
            package_scripts = s.keys().cloned().collect();
        }
        cfg.frontend.script = ["dev", "watch", "start", "serve"]
            .iter()
            .find(|s| package_scripts.iter().any(|p| p == *s))
            .map(|s| s.to_string());
        if let Some(node) = json.pointer("/engines/node").and_then(|v| v.as_str()) {
            cfg.project.node_version = Some(node.to_string());
        }
    }

    // --- Docker Compose -------------------------------------------------------
    let compose_files: Vec<String> = [
        "compose.yaml",
        "compose.yml",
        "docker-compose.yml",
        "docker-compose.yaml",
    ]
    .iter()
    .filter(|f| has(f))
    .take(1)
    .map(|s| s.to_string())
    .collect();
    let mut compose_services = Vec::new();
    if let Some(main) = compose_files.first() {
        cfg.docker.enabled = true;
        cfg.docker.compose_files = vec![main.clone()];
        for o in [
            "compose.override.yaml",
            "compose.override.yml",
            "docker-compose.override.yml",
        ] {
            if has(o) {
                cfg.docker.compose_files.push(o.to_string());
            }
        }
        let mut set = BTreeSet::new();
        for f in &cfg.docker.compose_files {
            if let Ok(text) = std::fs::read_to_string(fs_path.join(f)) {
                let (services, ports) = parse_compose(&text);
                set.extend(services);
                for p in ports {
                    if !cfg.project.ports.contains(&p) {
                        cfg.project.ports.push(p);
                    }
                }
            }
        }
        compose_services = set.into_iter().collect();
        if cfg.symfony.enabled {
            if let Some(php) = compose_services
                .iter()
                .find(|s| ["php", "php-fpm", "app", "frankenphp"].contains(&s.as_str()))
            {
                cfg.symfony.execution = Execution::Docker;
                cfg.symfony.service = Some(php.clone());
                notes.push(format!(
                    "Symfony semble s'exécuter dans le service Compose `{php}` : à confirmer."
                ));
            }
        }
    } else if cfg.symfony.enabled {
        cfg.symfony.use_symfony_server = true;
        cfg.project
            .url
            .get_or_insert_with(|| "https://127.0.0.1:8000".into());
        notes.push("Aucun fichier Compose : démarrage via `symfony server:start` proposé.".into());
    }

    // --- .env (noms de variables uniquement) -------------------------------
    let mut env_keys = BTreeSet::new();
    for f in [".env", ".env.local"] {
        if let Ok(text) = std::fs::read_to_string(fs_path.join(f)) {
            for line in text.lines() {
                let l = line.trim();
                if l.starts_with('#') {
                    continue;
                }
                if let Some((k, _)) = l.split_once('=') {
                    let k = k.trim().trim_start_matches("export ").trim();
                    if !k.is_empty() {
                        env_keys.insert(k.to_string());
                    }
                }
            }
        }
    }
    if env_keys.contains("MESSENGER_TRANSPORT_DSN") {
        cfg.messenger.enabled = cfg.messenger.enabled || is_symfony;
    }
    if cfg.messenger.enabled {
        if let Ok(text) = std::fs::read_to_string(fs_path.join("config/packages/messenger.yaml")) {
            cfg.messenger.transports = parse_messenger_transports(&text);
        }
    }
    if cfg.messenger.enabled && cfg.messenger.transports.is_empty() {
        cfg.messenger.transports = vec!["async".into()];
        notes.push(
            "Transport Messenger `async` supposé : vérifiez config/packages/messenger.yaml.".into(),
        );
    }

    // --- Qualité --------------------------------------------------------------
    let mut tools = Vec::new();
    let tool_markers: &[(&str, &[&str])] = &[
        (
            "phpunit",
            &["phpunit.xml", "phpunit.xml.dist", "phpunit.dist.xml"],
        ),
        ("phpstan", &["phpstan.neon", "phpstan.neon.dist"]),
        ("psalm", &["psalm.xml"]),
        (
            "php-cs-fixer",
            &[".php-cs-fixer.php", ".php-cs-fixer.dist.php"],
        ),
        ("phpcs", &["phpcs.xml", "phpcs.xml.dist"]),
        ("rector", &["rector.php"]),
        ("eslint", &["eslint.config.js", ".eslintrc.json"]),
        ("prettier", &[".prettierrc"]),
        ("typescript", &["tsconfig.json"]),
        ("biome", &["biome.json"]),
    ];
    for (tool, files) in tool_markers {
        if files.iter().any(|f| has(f)) {
            tools.push(tool.to_string());
        }
    }
    cfg.quality.tools = tools;

    if has(".gitlab-ci.yml") {
        notes.push("Pipeline GitLab CI détecté.".into());
    }
    if let Some(url) = cfg.project.url.clone() {
        cfg.health.urls = vec![url];
    } else if let Some(p) = cfg
        .project
        .ports
        .iter()
        .find(|p| [80, 8000, 8080, 443].contains(*p))
    {
        let scheme = if *p == 443 { "https" } else { "http" };
        let url = if [80, 443].contains(p) {
            format!("{scheme}://localhost")
        } else {
            format!("{scheme}://localhost:{p}")
        };
        cfg.project.url = Some(url.clone());
        cfg.health.urls = vec![url];
    }

    let project_type = if is_symfony {
        "symfony"
    } else if has("composer.json") {
        "php"
    } else if has("package.json") {
        "node"
    } else if cfg.docker.enabled {
        "docker"
    } else {
        "generic"
    }
    .to_string();
    cfg.project.tags = vec![project_type.clone()];

    Ok(Detection {
        markers,
        project_type,
        compose_services,
        package_scripts,
        composer_scripts,
        env_keys: env_keys.into_iter().collect(),
        notes,
        proposal: cfg,
    })
}

/// Transports Messenger à consommer : clés de `transports:` hors transport
/// d'échec (`failure_transport`) et transports synchrones (`sync://`).
pub fn parse_messenger_transports(yaml: &str) -> Vec<String> {
    let mut failure = None;
    let mut out = Vec::new();
    let mut block_indent: Option<usize> = None;
    let mut key_indent: Option<usize> = None;
    for line in yaml.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        if let Some(v) = t.strip_prefix("failure_transport:") {
            failure = Some(v.trim().trim_matches(['\'', '"']).to_string());
        }
        if t == "transports:" {
            block_indent = Some(indent);
            key_indent = None;
            continue;
        }
        if let Some(b) = block_indent {
            if indent <= b {
                block_indent = None;
                continue;
            }
            let ki = *key_indent.get_or_insert(indent);
            if indent == ki {
                if let Some((k, v)) = t.split_once(':') {
                    if !v.contains("sync://") {
                        out.push(k.trim().trim_matches(['\'', '"']).to_string());
                    }
                }
            }
        }
    }
    out.retain(|t| Some(t) != failure.as_ref());
    out
}

fn read_json(path: &Path) -> Option<serde_json::Value> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// Extraction légère des services et ports publiés d'un fichier Compose
/// (sans évaluer les interpolations).
pub fn parse_compose(text: &str) -> (Vec<String>, Vec<u16>) {
    let mut services = Vec::new();
    let mut ports = Vec::new();
    let mut in_services = false;
    let mut svc_indent: Option<usize> = None;
    let port_re =
        regex::Regex::new(r#"^\s*-\s*["']?(?:[\d.]+:)?(?:\$\{[^}]*:-)?(\d{1,5})\}?:\d+"#).unwrap();
    for line in text.lines() {
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        if indent == 0 {
            in_services = line.trim_end() == "services:";
            svc_indent = None;
            continue;
        }
        if !in_services {
            continue;
        }
        let si = *svc_indent.get_or_insert(indent);
        if indent == si {
            if let Some(name) = line.trim().strip_suffix(':') {
                services.push(name.trim_matches(['"', '\'']).to_string());
            }
        } else if let Some(c) = port_re.captures(line) {
            if let Ok(p) = c[1].parse::<u16>() {
                if p > 0 && !ports.contains(&p) {
                    ports.push(p);
                }
            }
        }
    }
    (services, ports)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compose_parsing() {
        let yaml = r#"
services:
  php:
    build: .
    ports:
      - "8000:80"
  database:
    image: postgres:16
    ports:
      - "127.0.0.1:5432:5432"
  mailpit:
    ports:
      - "${MAILPIT_PORT:-8025}:8025"
volumes:
  db-data:
"#;
        let (s, p) = parse_compose(yaml);
        assert_eq!(s, ["php", "database", "mailpit"]);
        assert_eq!(p, [8000, 5432, 8025]);
    }

    #[test]
    fn detects_symfony_docker_project() {
        let dir = tempfile::Builder::new()
            .prefix("projet été ")
            .tempdir()
            .unwrap();
        let p = dir.path();
        std::fs::write(
            p.join("composer.json"),
            r#"{"require":{"php":">=8.2","symfony/framework-bundle":"7.1.*","symfony/messenger":"7.1.*"},"scripts":{"auto-scripts":{}}}"#,
        )
        .unwrap();
        std::fs::create_dir(p.join("bin")).unwrap();
        std::fs::write(p.join("bin/console"), "#!/usr/bin/env php").unwrap();
        std::fs::write(
            p.join("compose.yaml"),
            "services:\n  php:\n    ports:\n      - \"8080:80\"\n  database:\n    image: x\n",
        )
        .unwrap();
        std::fs::write(
            p.join("package.json"),
            r#"{"scripts":{"dev":"vite","build":"vite build"}}"#,
        )
        .unwrap();
        std::fs::write(p.join("pnpm-lock.yaml"), "").unwrap();
        std::fs::write(
            p.join(".env"),
            "APP_SECRET=ne-pas-lire\nMESSENGER_TRANSPORT_DSN=doctrine://default\n",
        )
        .unwrap();
        std::fs::write(p.join("phpstan.neon"), "").unwrap();

        let d = detect_project(p, &p.to_string_lossy(), EnvKind::Windows, None).unwrap();
        assert_eq!(d.project_type, "symfony");
        let c = &d.proposal;
        assert!(c.symfony.enabled && c.docker.enabled && c.messenger.enabled);
        assert_eq!(c.symfony.execution, Execution::Docker);
        assert_eq!(c.symfony.service.as_deref(), Some("php"));
        assert_eq!(c.frontend.package_manager, PackageManager::Pnpm);
        assert_eq!(c.frontend.script.as_deref(), Some("dev"));
        assert_eq!(c.project.url.as_deref(), Some("http://localhost:8080"));
        assert!(c.quality.tools.contains(&"phpstan".to_string()));
        assert!(d.env_keys.contains(&"APP_SECRET".to_string()));
        // Les valeurs du .env ne doivent jamais apparaître.
        assert!(!serde_json::to_string(&d).unwrap().contains("ne-pas-lire"));
        c.validate().unwrap();
    }
}

#[cfg(test)]
mod messenger_tests {
    #[test]
    fn transports_exclude_failure_and_sync() {
        let y = "framework:\n    messenger:\n        failure_transport: failed\n        transports:\n            async:\n                dsn: '%env(X)%'\n                retry_strategy:\n                    max_retries: 3\n            failed: 'doctrine://default?queue_name=failed'\n            sync: 'sync://'\n        routing:\n            A: async\n";
        assert_eq!(super::parse_messenger_transports(y), ["async"]);
    }
}
