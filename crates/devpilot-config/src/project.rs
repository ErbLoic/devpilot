//! Schéma TOML d'un projet (`schema_version = 1`).

use devpilot_core::{slugify, DevPilotError, ExecEnvironment, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ProjectConfig {
    #[serde(default = "default_schema")]
    pub schema_version: u32,
    pub project: ProjectSection,
    #[serde(default)]
    pub docker: DockerSection,
    #[serde(default)]
    pub symfony: SymfonySection,
    #[serde(default)]
    pub frontend: FrontendSection,
    #[serde(default)]
    pub messenger: MessengerSection,
    #[serde(default)]
    pub health: HealthSection,
    #[serde(default)]
    pub commands: CommandsSection,
    #[serde(default)]
    pub workday: WorkdaySection,
    #[serde(default)]
    pub git: GitSection,
    #[serde(default)]
    pub quality: QualitySection,
}

fn default_schema() -> u32 {
    SCHEMA_VERSION
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum EnvKind {
    #[default]
    Windows,
    Wsl,
}

/// Où exécuter un composant (Symfony, front…) indépendamment de l'environnement
/// principal du projet.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Execution {
    /// Même environnement que le projet.
    #[default]
    Project,
    Windows,
    Wsl,
    Docker,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct ProjectSection {
    pub name: String,
    #[serde(default)]
    pub slug: String,
    #[serde(default)]
    pub description: String,
    pub path: String,
    #[serde(default)]
    pub environment: EnvKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub distribution: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ide: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub php_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_version: Option<String>,
    #[serde(default)]
    pub ports: Vec<u16>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub favorite_dirs: Vec<String>,
    #[serde(default)]
    pub links: Vec<Link>,
    /// Variables d'environnement non secrètes injectées dans les commandes.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Link {
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DockerSection {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<String>,
    #[serde(default = "default_compose")]
    pub compose_files: Vec<String>,
    #[serde(default)]
    pub profiles: Vec<String>,
    /// Services à démarrer (vide = tous les services du fichier Compose).
    #[serde(default)]
    pub services: Vec<String>,
    /// Arrêter avec `compose stop` (conserve les conteneurs) plutôt que `down`.
    #[serde(default = "yes")]
    pub stop_keeps_containers: bool,
}

impl Default for DockerSection {
    fn default() -> Self {
        Self {
            enabled: false,
            context: None,
            compose_files: default_compose(),
            profiles: vec![],
            services: vec![],
            stop_keeps_containers: true,
        }
    }
}

fn default_compose() -> Vec<String> {
    vec!["compose.yaml".into()]
}
fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SymfonySection {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub execution: Execution,
    /// Service Compose dans lequel exécuter `bin/console` si `execution = "docker"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub service: Option<String>,
    #[serde(default = "default_console")]
    pub console: String,
    /// Démarrer `symfony server:start` lors du démarrage du projet.
    #[serde(default)]
    pub use_symfony_server: bool,
    /// Sous Windows : ouvrir le serveur dans sa propre console (il continue de
    /// tourner même DevPilot fermé). Sinon `symfony server:start -d`.
    #[serde(default = "yes")]
    pub server_console: bool,
}

impl Default for SymfonySection {
    fn default() -> Self {
        Self {
            enabled: false,
            execution: Execution::Project,
            service: None,
            console: default_console(),
            use_symfony_server: false,
            server_console: true,
        }
    }
}

fn default_console() -> String {
    "bin/console".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct FrontendSection {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub execution: Execution,
    #[serde(default)]
    pub package_manager: PackageManager,
    /// Script `package.json` lancé au démarrage (ex. `dev`, `watch`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub script: Option<String>,
    /// Sous-dossier contenant `package.json` (relatif au projet).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dir: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum PackageManager {
    #[default]
    Npm,
    Yarn,
    Pnpm,
}

impl PackageManager {
    pub fn program(&self) -> &'static str {
        match self {
            PackageManager::Npm => "npm",
            PackageManager::Yarn => "yarn",
            PackageManager::Pnpm => "pnpm",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct MessengerSection {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub transports: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_limit: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HealthSection {
    #[serde(default)]
    pub urls: Vec<String>,
    /// Adresses `hôte:port` à vérifier en TCP.
    #[serde(default)]
    pub tcp: Vec<String>,
    #[serde(default = "default_health_timeout")]
    pub timeout_seconds: u64,
}

impl Default for HealthSection {
    fn default() -> Self {
        Self {
            urls: vec![],
            tcp: vec![],
            timeout_seconds: default_health_timeout(),
        }
    }
}

fn default_health_timeout() -> u64 {
    60
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct CommandsSection {
    #[serde(default)]
    pub start: Vec<CustomCommand>,
    #[serde(default)]
    pub stop: Vec<CustomCommand>,
    #[serde(default)]
    pub custom: Vec<CustomCommand>,
}

/// Commande personnalisée. N'est exécutée que si `approved = true` (validation
/// explicite par l'utilisateur) : DevPilot n'exécute jamais un script détecté
/// dans un dépôt inconnu.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CustomCommand {
    pub name: String,
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default)]
    pub execution: Execution,
    /// Processus long (serveur, watcher) suivi par le gestionnaire de processus.
    #[serde(default)]
    pub background: bool,
    #[serde(default)]
    pub approved: bool,
    /// Poursuivre le démarrage même si cette commande échoue
    /// (par défaut, un échec arrête les étapes suivantes).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub continue_on_error: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WorkdaySection {
    #[serde(default = "yes")]
    pub include: bool,
    #[serde(default)]
    pub auto_open_ide: bool,
    #[serde(default)]
    pub auto_open_browser: bool,
    #[serde(default = "yes")]
    pub auto_start_docker: bool,
    /// Jamais exécuté sans autorisation explicite : `false` par défaut.
    #[serde(default)]
    pub auto_pull: bool,
    #[serde(default)]
    pub auto_migrate: bool,
}

impl Default for WorkdaySection {
    fn default() -> Self {
        Self {
            include: true,
            auto_open_ide: false,
            auto_open_browser: false,
            auto_start_docker: true,
            auto_pull: false,
            auto_migrate: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GitSection {
    /// Modèle de nom de branche : `{type}`, `{iid}`, `{slug}`.
    #[serde(default = "default_branch_template")]
    pub branch_template: String,
    #[serde(default = "default_branch_type")]
    pub default_branch_type: String,
    /// Instance GitLab (URL) ; détectée depuis les remotes si absente.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gitlab_instance: Option<String>,
    /// Chemin GitLab du projet (`groupe/sous-groupe/projet`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gitlab_project: Option<String>,
}

impl Default for GitSection {
    fn default() -> Self {
        Self {
            branch_template: default_branch_template(),
            default_branch_type: default_branch_type(),
            gitlab_instance: None,
            gitlab_project: None,
        }
    }
}

fn default_branch_template() -> String {
    "{type}/{iid}-{slug}".into()
}
fn default_branch_type() -> String {
    "feature".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct QualitySection {
    /// Outils détectés (phpunit, phpstan, php-cs-fixer, eslint…).
    #[serde(default)]
    pub tools: Vec<String>,
}

impl ProjectConfig {
    pub fn new(name: &str, path: &str) -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            project: ProjectSection {
                name: name.to_string(),
                slug: slugify(name),
                path: path.to_string(),
                ..Default::default()
            },
            docker: Default::default(),
            symfony: Default::default(),
            frontend: Default::default(),
            messenger: Default::default(),
            health: Default::default(),
            commands: Default::default(),
            workday: Default::default(),
            git: Default::default(),
            quality: Default::default(),
        }
    }

    pub fn slug(&self) -> &str {
        &self.project.slug
    }

    pub fn environment(&self) -> ExecEnvironment {
        match self.project.environment {
            EnvKind::Windows => ExecEnvironment::Windows,
            EnvKind::Wsl => ExecEnvironment::Wsl {
                distribution: self.project.distribution.clone(),
            },
        }
    }

    /// Environnement effectif d'un composant selon son mode d'exécution.
    /// Renvoie `None` pour l'exécution Docker.
    pub fn environment_for(&self, exec: Execution) -> Option<ExecEnvironment> {
        match exec {
            Execution::Project => Some(self.environment()),
            Execution::Windows => Some(ExecEnvironment::Windows),
            Execution::Wsl => Some(ExecEnvironment::Wsl {
                distribution: self.project.distribution.clone(),
            }),
            Execution::Docker => None,
        }
    }

    pub fn from_toml(text: &str) -> Result<Self> {
        let mut cfg: ProjectConfig =
            toml::from_str(text).map_err(|e| DevPilotError::InvalidConfig(e.to_string()))?;
        if cfg.project.slug.is_empty() {
            cfg.project.slug = slugify(&cfg.project.name);
        }
        cfg.validate()?;
        Ok(cfg)
    }

    pub fn to_toml(&self) -> Result<String> {
        toml::to_string_pretty(self).map_err(|e| DevPilotError::InvalidConfig(e.to_string()))
    }

    /// Validation métier, avec messages explicites.
    pub fn validate(&self) -> Result<()> {
        let mut errors = Vec::new();
        if self.schema_version != SCHEMA_VERSION {
            errors.push(format!(
                "schema_version {} non supportée (attendue : {SCHEMA_VERSION})",
                self.schema_version
            ));
        }
        if self.project.name.trim().is_empty() {
            errors.push("project.name est obligatoire".into());
        }
        let slug = &self.project.slug;
        if slug.is_empty()
            || !slug
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        {
            errors.push(format!("project.slug invalide : `{slug}` (a-z, 0-9, -)"));
        }
        if self.project.path.trim().is_empty() {
            errors.push("project.path est obligatoire".into());
        }
        if self.project.environment == EnvKind::Windows && self.project.path.starts_with('/') {
            errors.push("un chemin Linux nécessite environment = \"wsl\"".into());
        }
        if let Some(d) = &self.project.distribution {
            if d.trim().is_empty() || d.contains(['"', '\'', ';', '&', '|']) {
                errors.push(format!("distribution WSL invalide : `{d}`"));
            }
        }
        if self.project.ports.contains(&0) {
            errors.push("les ports doivent être compris entre 1 et 65535".into());
        }
        for url in self.health.urls.iter().chain(self.project.url.iter()) {
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                errors.push(format!("URL invalide : `{url}`"));
            }
        }
        if self.symfony.enabled
            && self.symfony.execution == Execution::Docker
            && self.symfony.service.is_none()
        {
            errors.push("symfony.service est requis quand execution = \"docker\"".into());
        }
        if self.docker.enabled && self.docker.compose_files.is_empty() {
            errors.push("docker.compose_files ne peut pas être vide".into());
        }
        for c in self
            .commands
            .start
            .iter()
            .chain(&self.commands.stop)
            .chain(&self.commands.custom)
        {
            if c.name.trim().is_empty() || c.program.trim().is_empty() {
                errors
                    .push("chaque commande personnalisée doit avoir un nom et un programme".into());
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(DevPilotError::InvalidConfig(errors.join(" ; ")))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_roundtrip_keeps_commands() {
        // Le formulaire de la GUI envoie la configuration en JSON.
        let mut cfg = ProjectConfig::new("Démo", r"C:\Dev\demo");
        cfg.commands.start.push(CustomCommand {
            name: "composer audit".into(),
            program: "composer".into(),
            args: vec!["audit".into()],
            cwd: None,
            execution: Execution::Project,
            background: false,
            approved: true,
            continue_on_error: true,
        });
        let json = serde_json::to_value(&cfg).unwrap();
        let back: ProjectConfig = serde_json::from_value(json).unwrap();
        assert_eq!(back, cfg);
        let toml = back.to_toml().unwrap();
        assert!(toml.contains("continue_on_error = true"));
        assert_eq!(ProjectConfig::from_toml(&toml).unwrap(), cfg);
    }

    const WIN: &str = r#"
schema_version = 1

[project]
name = "Symfony Enterprise"
slug = "symfony-enterprise"
path = 'C:\Dev\symfony-enterprise'
environment = "windows"
url = "http://localhost:8000"
ide = "phpstorm"

[docker]
enabled = true
context = "default"
compose_files = ["compose.yaml"]
services = ["php", "database", "redis", "mailpit"]

[symfony]
enabled = true
execution = "docker"
service = "php"
console = "bin/console"

[frontend]
enabled = true
execution = "windows"
package_manager = "npm"
script = "dev"

[health]
urls = ["http://localhost:8000"]
timeout_seconds = 60

[workday]
auto_open_ide = true
auto_open_browser = true
auto_start_docker = true
auto_pull = false
auto_migrate = false
"#;

    const WSL: &str = r#"
schema_version = 1

[project]
name = "Symfony WSL"
path = "/home/developer/projects/symfony"
environment = "wsl"
distribution = "Ubuntu"
url = "http://localhost:8080"

[docker]
enabled = true
compose_files = ["compose.yaml"]

[symfony]
enabled = true
execution = "wsl"
console = "bin/console"

[frontend]
enabled = true
execution = "wsl"
package_manager = "pnpm"
script = "dev"
"#;

    #[test]
    fn parses_spec_examples() {
        let w = ProjectConfig::from_toml(WIN).unwrap();
        assert_eq!(w.docker.services.len(), 4);
        assert_eq!(w.environment(), ExecEnvironment::Windows);
        assert_eq!(w.environment_for(Execution::Docker), None);

        let l = ProjectConfig::from_toml(WSL).unwrap();
        assert_eq!(l.slug(), "symfony-wsl");
        assert_eq!(l.frontend.package_manager, PackageManager::Pnpm);
        assert_eq!(
            l.environment(),
            ExecEnvironment::Wsl {
                distribution: Some("Ubuntu".into())
            }
        );
    }

    #[test]
    fn roundtrip() {
        let w = ProjectConfig::from_toml(WIN).unwrap();
        let again = ProjectConfig::from_toml(&w.to_toml().unwrap()).unwrap();
        assert_eq!(w, again);
    }

    #[test]
    fn rejects_invalid() {
        let bad = WIN.replace("schema_version = 1", "schema_version = 9");
        assert!(ProjectConfig::from_toml(&bad).is_err());
        let bad = WIN.replace(
            "environment = \"windows\"",
            "environment = \"windows\"\nports = [0]",
        );
        assert!(ProjectConfig::from_toml(&bad).is_err());
        let bad = WSL.replace("environment = \"wsl\"", "environment = \"windows\"");
        let err = ProjectConfig::from_toml(&bad).unwrap_err().to_string();
        assert!(err.contains("wsl"), "{err}");
        assert!(ProjectConfig::from_toml("pas du toml").is_err());
    }

    #[test]
    fn safe_defaults() {
        let c = ProjectConfig::new("Démo", "C:\\x");
        assert!(!c.workday.auto_pull && !c.workday.auto_migrate);
        assert!(c.docker.stop_keeps_containers);
    }
}
