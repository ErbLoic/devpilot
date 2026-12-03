//! Symfony Manager : `bin/console`, Composer, PHP et scripts front-end.
//!
//! Les commandes s'exécutent soit dans l'environnement du projet (Windows/WSL),
//! soit dans un service Docker Compose (`compose exec -T <service>`).

use devpilot_core::{DevPilotError, EventSink, NullSink, Result};
use devpilot_docker::Compose;
use devpilot_executor::{CancellationToken, CommandExecutor, CommandOutput, CommandSpec};
use devpilot_security::{require_confirmation, Risk};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;

/// Où exécuter PHP/Composer.
#[derive(Clone)]
pub enum Target {
    Local {
        exec: Arc<dyn CommandExecutor>,
        dir: String,
    },
    Docker {
        exec: Arc<dyn CommandExecutor>,
        compose: Compose,
        service: String,
    },
}

impl Target {
    fn executor(&self) -> &Arc<dyn CommandExecutor> {
        match self {
            Target::Local { exec, .. } | Target::Docker { exec, .. } => exec,
        }
    }

    pub fn label(&self) -> String {
        match self {
            Target::Local { exec, .. } => exec.environment().label(),
            Target::Docker { service, .. } => format!("Docker ({service})"),
        }
    }

    /// Construit la commande `program args…` pour la cible.
    pub fn spec(&self, program: &str, args: &[String]) -> Result<CommandSpec> {
        Ok(match self {
            Target::Local { dir, .. } => CommandSpec::new(program)
                .args(args.iter().cloned())
                .cwd(dir.clone()),
            Target::Docker {
                compose, service, ..
            } => {
                let mut cmd = vec![program.to_string()];
                cmd.extend(args.iter().cloned());
                compose.exec_spec(service, &cmd)?
            }
        }
        .timeout(Duration::from_secs(1800)))
    }

    pub async fn run(
        &self,
        program: &str,
        args: &[String],
        sink: &dyn EventSink,
        cancel: &CancellationToken,
    ) -> Result<CommandOutput> {
        let spec = self.spec(program, args)?.label(format!(
            "{program} {}",
            args.first().cloned().unwrap_or_default()
        ));
        self.executor().run(&spec, sink, cancel).await
    }

    async fn quiet(&self, program: &str, args: &[&str]) -> Result<CommandOutput> {
        let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        self.run(program, &args, &NullSink, &CancellationToken::new())
            .await
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConsoleCommand {
    pub name: String,
    pub description: String,
    pub hidden: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Route {
    pub name: String,
    pub path: String,
    pub methods: Vec<String>,
    pub controller: Option<String>,
    pub requirements: serde_json::Value,
    pub host: Option<String>,
}

/// Commandes courantes proposées en raccourci (filtrées selon disponibilité réelle).
pub const SHORTCUTS: &[&str] = &[
    "cache:clear",
    "cache:warmup",
    "debug:router",
    "debug:container",
    "debug:config",
    "debug:autowiring",
    "debug:event-dispatcher",
    "debug:messenger",
    "about",
    "lint:yaml",
    "lint:twig",
    "lint:container",
    "doctrine:schema:validate",
    "doctrine:migrations:status",
    "doctrine:migrations:migrate",
    "doctrine:migrations:diff",
    "messenger:consume",
    "messenger:stop-workers",
    "messenger:failed:show",
    "messenger:failed:retry",
];

/// Niveau de risque d'une commande console.
pub fn console_risk(command: &str, args: &[String]) -> Risk {
    let c = command.to_ascii_lowercase();
    let has = |a: &str| args.iter().any(|x| x == a);
    if c.contains("database:drop")
        || c.contains("schema:drop")
        || (c.contains("schema:update") && has("--force"))
        || c.contains("fixtures:load")
        || c.contains("migrations:migrate")
        || c.contains("migrations:execute")
        || c.contains("migrations:rollup")
    {
        Risk::Destructive
    } else if c.contains("messenger:failed:remove")
        || c.contains("migrations:version")
        || c.contains("database:create")
    {
        Risk::Sensitive
    } else {
        Risk::Normal
    }
}

pub struct Symfony {
    pub target: Target,
    pub console: String,
}

impl Symfony {
    pub fn new(target: Target, console: impl Into<String>) -> Self {
        Self {
            target,
            console: console.into(),
        }
    }

    fn console_args(&self, args: &[String]) -> Vec<String> {
        let mut v = vec![self.console.clone()];
        v.extend(args.iter().cloned());
        v.push("--no-interaction".into());
        v
    }

    /// Exécute une commande console, avec contrôle du risque.
    pub async fn console(
        &self,
        args: &[String],
        confirmed: bool,
        sink: &dyn EventSink,
        cancel: &CancellationToken,
    ) -> Result<CommandOutput> {
        let cmd = args
            .first()
            .ok_or_else(|| DevPilotError::InvalidConfig("commande console manquante".into()))?;
        if cmd.starts_with('-') && cmd != "--version" {
            return Err(DevPilotError::Forbidden(format!(
                "argument inattendu : {cmd}"
            )));
        }
        let risk = console_risk(cmd, args);
        require_confirmation(
            risk,
            confirmed,
            &format!("exécuter `{cmd}` ({})", self.target.label()),
        )?;
        self.target
            .run("php", &self.console_args(args), sink, cancel)
            .await
    }

    async fn console_quiet(&self, args: &[&str]) -> Result<CommandOutput> {
        let a: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        self.target
            .run(
                "php",
                &self.console_args(&a),
                &NullSink,
                &CancellationToken::new(),
            )
            .await
    }

    /// Commandes réellement disponibles (`list --format=json`).
    pub async fn commands(&self) -> Result<Vec<ConsoleCommand>> {
        let out = self
            .console_quiet(&["list", "--format=json"])
            .await?
            .into_result()?;
        parse_command_list(&out.stdout)
    }

    pub async fn routes(&self) -> Result<Vec<Route>> {
        let out = self
            .console_quiet(&["debug:router", "--format=json"])
            .await?
            .into_result()?;
        parse_routes(&out.stdout)
    }

    pub async fn about(&self) -> Result<String> {
        Ok(self.console_quiet(&["about"]).await?.into_result()?.stdout)
    }

    pub async fn migrations_status(&self) -> Result<String> {
        Ok(self
            .console_quiet(&["doctrine:migrations:status"])
            .await?
            .into_result()?
            .stdout)
    }

    pub async fn migrations_list(&self) -> Result<String> {
        Ok(self
            .console_quiet(&["doctrine:migrations:list"])
            .await?
            .into_result()?
            .stdout)
    }

    pub async fn schema_validate(&self) -> Result<CommandOutput> {
        self.console_quiet(&["doctrine:schema:validate"]).await
    }

    /// Spécification d'un worker Messenger (processus long).
    pub fn messenger_worker_spec(
        &self,
        transports: &[String],
        time_limit: Option<u32>,
    ) -> Result<CommandSpec> {
        let mut args = vec![self.console.clone(), "messenger:consume".into()];
        args.extend(transports.iter().cloned());
        args.push("-vv".into());
        if let Some(t) = time_limit {
            args.push(format!("--time-limit={t}"));
        }
        Ok(self
            .target
            .spec("php", &args)?
            .timeout(Duration::from_secs(u64::MAX / 4))
            .label("messenger"))
    }
}

pub fn parse_command_list(json: &str) -> Result<Vec<ConsoleCommand>> {
    let v: serde_json::Value = serde_json::from_str(json.trim_start_matches(|c: char| c != '{'))?;
    Ok(v["commands"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|c| ConsoleCommand {
                    name: c["name"].as_str().unwrap_or_default().into(),
                    description: c["description"].as_str().unwrap_or_default().into(),
                    hidden: c["hidden"].as_bool().unwrap_or(false),
                })
                .filter(|c| !c.hidden && !c.name.starts_with('_'))
                .collect()
        })
        .unwrap_or_default())
}

pub fn parse_routes(json: &str) -> Result<Vec<Route>> {
    let v: serde_json::Value = serde_json::from_str(json.trim_start_matches(|c: char| c != '{'))?;
    let mut out: Vec<Route> = v
        .as_object()
        .map(|o| {
            o.iter()
                .map(|(name, r)| Route {
                    name: name.clone(),
                    path: r["path"].as_str().unwrap_or_default().into(),
                    methods: r["method"]
                        .as_str()
                        .unwrap_or("ANY")
                        .split('|')
                        .map(String::from)
                        .collect(),
                    controller: r["defaults"]["_controller"].as_str().map(String::from),
                    requirements: r["requirements"].clone(),
                    host: r["host"]
                        .as_str()
                        .filter(|h| !h.is_empty() && *h != "ANY")
                        .map(String::from),
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

// ---------------------------------------------------------------- Composer

pub struct Composer {
    pub target: Target,
}

impl Composer {
    pub async fn run(
        &self,
        sub: &str,
        extra: &[String],
        confirmed: bool,
        sink: &dyn EventSink,
        cancel: &CancellationToken,
    ) -> Result<CommandOutput> {
        let allowed = [
            "install",
            "update",
            "validate",
            "audit",
            "show",
            "outdated",
            "dump-autoload",
            "run-script",
            "depends",
            "licenses",
            "diagnose",
        ];
        if !allowed.contains(&sub) {
            return Err(DevPilotError::Forbidden(format!(
                "sous-commande composer non prise en charge : {sub}"
            )));
        }
        if sub == "update" {
            require_confirmation(
                Risk::Sensitive,
                confirmed,
                "composer update (modifie composer.lock)",
            )?;
        }
        if sub == "run-script" {
            // Les scripts du dépôt ne sont exécutés que sur demande explicite.
            require_confirmation(
                Risk::Sensitive,
                confirmed,
                "exécuter un script Composer du dépôt",
            )?;
        }
        let mut args = vec![sub.to_string(), "--no-interaction".into()];
        args.extend(extra.iter().cloned());
        self.target.run("composer", &args, sink, cancel).await
    }
}

// --------------------------------------------------------------------- PHP

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhpInfo {
    pub version: Option<String>,
    pub binary: Option<String>,
    pub extensions: Vec<String>,
    pub ini: Option<String>,
    pub missing_extensions: Vec<String>,
}

/// Informations PHP et extensions manquantes par rapport à `composer.json` (`ext-*`).
pub async fn php_info(
    target: &Target,
    composer_json: Option<&serde_json::Value>,
) -> Result<PhpInfo> {
    let v = target
        .quiet("php", &["-r", "echo PHP_VERSION;"])
        .await?
        .into_result()?;
    let m = target.quiet("php", &["-m"]).await?.into_result()?;
    let ini = target.quiet("php", &["--ini"]).await.ok().map(|o| o.stdout);
    let binary = match target {
        Target::Local { exec, .. } => exec.which("php").await,
        Target::Docker { service, .. } => Some(format!("(conteneur {service})")),
    };
    let extensions: Vec<String> = m
        .stdout
        .lines()
        .map(|l| l.trim().to_ascii_lowercase())
        .filter(|l| !l.is_empty() && !l.starts_with('['))
        .collect();
    let extensions: Vec<String> = {
        let mut e = extensions;
        e.sort();
        e.dedup();
        e
    };
    let required: Vec<String> = composer_json
        .and_then(|c| c["require"].as_object())
        .map(|r| {
            r.keys()
                .filter_map(|k| k.strip_prefix("ext-").map(|e| e.to_ascii_lowercase()))
                .collect()
        })
        .unwrap_or_default();
    let missing_extensions = required
        .into_iter()
        .filter(|e| !extensions.contains(e))
        .collect();
    Ok(PhpInfo {
        version: Some(v.stdout.trim().to_string()),
        binary,
        extensions,
        ini,
        missing_extensions,
    })
}

// ---------------------------------------------------------------- Frontend

/// Commande d'un script front (`npm run dev`, `pnpm run build`…).
pub fn frontend_spec(exec_dir: &str, pm: &str, script: &str) -> Result<CommandSpec> {
    if !["npm", "yarn", "pnpm"].contains(&pm) {
        return Err(DevPilotError::Forbidden(format!(
            "gestionnaire inconnu : {pm}"
        )));
    }
    if script.starts_with('-') || script.is_empty() {
        return Err(DevPilotError::Forbidden(format!(
            "script invalide : {script}"
        )));
    }
    let args: Vec<String> = if script == "install" {
        vec!["install".into()]
    } else {
        vec!["run".into(), script.into()]
    };
    Ok(CommandSpec::new(pm)
        .args(args)
        .cwd(exec_dir)
        .label(format!("{pm} {script}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_parsing() {
        let j = r#"{"app_home":{"path":"/","host":"ANY","method":"GET|HEAD","defaults":{"_controller":"App\\Controller\\HomeController::index"},"requirements":[]},
                     "api_user":{"path":"/api/users/{id}","method":"ANY","defaults":{},"requirements":{"id":"\\d+"}}}"#;
        let r = parse_routes(j).unwrap();
        assert_eq!(r[0].name, "app_home");
        assert_eq!(r[0].methods, ["GET", "HEAD"]);
        assert_eq!(r[1].requirements["id"], "\\d+");
        assert!(r[1].controller.is_none());
    }

    #[test]
    fn command_list_parsing() {
        let j = r#"{"commands":[{"name":"about","description":"Infos","hidden":false},{"name":"_complete","hidden":true},{"name":"cache:clear","description":"Vide"}]}"#;
        let c = parse_command_list(j).unwrap();
        assert_eq!(c.len(), 2);
    }

    #[test]
    fn risk_levels() {
        assert_eq!(
            console_risk("doctrine:migrations:migrate", &[]),
            Risk::Destructive
        );
        assert_eq!(
            console_risk("doctrine:schema:update", &["--force".into()]),
            Risk::Destructive
        );
        assert_eq!(
            console_risk("doctrine:schema:update", &["--dump-sql".into()]),
            Risk::Normal
        );
        assert_eq!(console_risk("cache:clear", &[]), Risk::Normal);
    }

    #[test]
    fn frontend_specs() {
        let s = frontend_spec("C:\\p", "pnpm", "dev").unwrap();
        assert_eq!(s.args, ["run", "dev"]);
        assert!(frontend_spec("C:\\p", "bash", "dev").is_err());
    }
}
