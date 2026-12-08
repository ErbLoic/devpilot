//! Serveur local de la Symfony CLI (`symfony server:start`).
//!
//! Sous Windows, le serveur s'ouvre par défaut dans sa propre console
//! (`symfony.server_console`) : il reste visible et continue de tourner même
//! si DevPilot est fermé. Ailleurs (WSL), il se détache avec `-d`.
//!
//! Sous Windows, `symfony server:stop` n'arrête pas un serveur lancé au premier
//! plan : l'arrêt retrouve alors le processus qui écoute sur le port du serveur
//! et ferme sa console.

use crate::Engine;
use devpilot_config::ProjectConfig;
use devpilot_core::{DevPilotError, ExecEnvironment, Result};
use devpilot_executor::{executor_for, kill_tree, CancellationToken, CommandSpec};
use std::time::{Duration, Instant};

/// Délai maximal d'attente du serveur après l'ouverture de sa console.
const START_TIMEOUT: Duration = Duration::from_secs(60);

/// URL du serveur d'après `symfony server:status --no-ansi` (`None` = arrêté).
pub fn listening_url(status: &str) -> Option<String> {
    status.lines().find_map(|l| {
        l.trim()
            .strip_prefix("Listening on ")
            .map(|u| u.trim().to_string())
    })
}

/// Port d'une URL `http(s)://hôte:port[/…]`.
pub fn url_port(url: &str) -> Option<u16> {
    let rest = url.split("://").nth(1)?;
    let host = rest.split('/').next()?;
    host.rsplit_once(':')?.1.parse().ok()
}

/// Fichier `<hash>.pid` écrit par la Symfony CLI pour chaque serveur lancé.
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
pub struct ServerPidFile {
    pub dir: String,
    pub pid: u32,
    pub port: u16,
    #[serde(default)]
    pub scheme: String,
    #[serde(default)]
    pub name: String,
}

impl ServerPidFile {
    pub fn url(&self) -> String {
        let scheme = if self.scheme.is_empty() {
            "http"
        } else {
            &self.scheme
        };
        format!("{scheme}://127.0.0.1:{}", self.port)
    }
}

/// Lit un fichier PID de serveur web (les workers ont aussi les leurs : ignorés).
pub fn parse_pid_file(text: &str) -> Option<ServerPidFile> {
    let f: ServerPidFile = serde_json::from_str(text).ok()?;
    (f.name.is_empty() || f.name == "Web Server").then_some(f)
}

/// Chemin Windows comparable : séparateurs `\`, sans `\` final, en minuscules.
pub fn same_dir(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    norm(a) == norm(b)
}

/// Dossiers où la Symfony CLI range ses fichiers PID (versions récentes puis anciennes).
fn pid_dirs() -> Vec<std::path::PathBuf> {
    let mut v = Vec::new();
    if let Some(app) = std::env::var_os("APPDATA") {
        v.push(std::path::Path::new(&app).join("symfony-cli").join("var"));
    }
    if let Some(home) = std::env::var_os("USERPROFILE") {
        v.push(std::path::Path::new(&home).join(".symfony5").join("var"));
    }
    v
}

/// Serveurs Symfony réellement en marche sur le poste : fichiers PID de la
/// Symfony CLI dont le processus existe encore et s'appelle bien `symfony*`
/// (un PID peut avoir été réattribué). Aucune commande n'est lancée.
pub async fn running_servers() -> Vec<ServerPidFile> {
    if !cfg!(windows) {
        return Vec::new();
    }
    let files: Vec<ServerPidFile> = pid_dirs()
        .into_iter()
        .filter_map(|d| std::fs::read_dir(d).ok())
        .flatten()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().is_some_and(|x| x == "pid"))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .filter_map(|t| parse_pid_file(&t))
        .collect();
    let names = devpilot_monitor::alive_process_names(files.iter().map(|f| f.pid).collect()).await;
    files
        .into_iter()
        .filter(|f| {
            names
                .get(&f.pid)
                .is_some_and(|n| n.to_ascii_lowercase().starts_with("symfony"))
        })
        .collect()
}

/// Le serveur du projet s'ouvre-t-il dans sa propre console ?
pub fn uses_console(cfg: &ProjectConfig) -> bool {
    cfg!(windows)
        && cfg.symfony.server_console
        && matches!(
            cfg.environment_for(cfg.symfony.execution),
            Some(ExecEnvironment::Windows)
        )
}

/// Titre de la console du serveur (caractères sûrs uniquement).
fn console_title(cfg: &ProjectConfig) -> String {
    let slug: String = cfg
        .project
        .slug
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .collect();
    format!("Symfony - {slug}")
}

/// Le processus `name` / `cmd` fait-il partie de la console du serveur ?
fn is_server_process(name: &str, command_line: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.starts_with("symfony") || (n == "cmd.exe" && command_line.contains("server:start"))
}

impl Engine {
    fn symfony_env(&self, cfg: &ProjectConfig) -> Result<ExecEnvironment> {
        cfg.environment_for(cfg.symfony.execution).ok_or_else(|| {
            DevPilotError::Other("le serveur Symfony ne s'exécute pas dans Docker".into())
        })
    }

    async fn symfony_cli(
        &self,
        cfg: &ProjectConfig,
        args: &[&str],
        cancel: &CancellationToken,
    ) -> Result<devpilot_executor::CommandOutput> {
        let spec = CommandSpec::new("symfony")
            .args(args.iter().copied())
            .cwd(cfg.project.path.clone())
            .timeout(Duration::from_secs(60));
        let ex = executor_for(&self.symfony_env(cfg)?);
        if args.first() == Some(&"server:status") {
            // Interrogé en boucle : rien dans le journal.
            ex.run(&spec, &devpilot_core::NullSink, cancel).await
        } else {
            ex.run(&spec, self.sink().as_ref(), cancel).await
        }
    }

    /// URL du serveur Symfony du projet s'il tourne.
    pub async fn symfony_server_url(
        &self,
        cfg: &ProjectConfig,
        cancel: &CancellationToken,
    ) -> Result<Option<String>> {
        let out = self
            .symfony_cli(cfg, &["server:status", "--no-ansi"], cancel)
            .await?;
        Ok(listening_url(&out.stdout).or_else(|| listening_url(&out.stderr)))
    }

    /// Ouvre le serveur dans sa propre console puis attend qu'il écoute.
    /// Renvoie son URL ; ne rouvre rien s'il tourne déjà.
    pub async fn symfony_server_start_console(
        &self,
        cfg: &ProjectConfig,
        cancel: &CancellationToken,
    ) -> Result<(String, bool)> {
        if let Some(url) = self.symfony_server_url(cfg, cancel).await? {
            return Ok((url, false));
        }
        let title = console_title(cfg);
        devpilot_executor::spawn_in_console(
            &title,
            &cfg.project.path,
            &["symfony", "server:start"],
        )
        .map_err(|e| DevPilotError::Other(format!("ouverture de la console : {e}")))?;
        let t = Instant::now();
        while t.elapsed() < START_TIMEOUT {
            if cancel.is_cancelled() {
                return Err(DevPilotError::Cancelled);
            }
            tokio::time::sleep(Duration::from_millis(1000)).await;
            if let Some(url) = self.symfony_server_url(cfg, cancel).await? {
                return Ok((url, true));
            }
        }
        Err(DevPilotError::Other(format!(
            "le serveur ne répond pas après {} s : regardez la console « {title} »",
            START_TIMEOUT.as_secs()
        )))
    }

    /// Arrête le serveur Symfony du projet, quelle que soit la façon dont il a été lancé.
    pub async fn symfony_server_stop(
        &self,
        cfg: &ProjectConfig,
        cancel: &CancellationToken,
    ) -> Result<String> {
        let before = self.symfony_server_url(cfg, cancel).await.ok().flatten();
        // Arrêt « officiel » : suffit pour un serveur détaché (-d).
        let _ = self.symfony_cli(cfg, &["server:stop"], cancel).await;
        let Some(url) = self.symfony_server_url(cfg, cancel).await? else {
            return Ok(if before.is_some() {
                "arrêté"
            } else {
                "déjà arrêté"
            }
            .into());
        };
        if !cfg!(windows) || !matches!(self.symfony_env(cfg)?, ExecEnvironment::Windows) {
            return Err(DevPilotError::Other(format!(
                "le serveur tourne encore ({url})"
            )));
        }
        // Serveur au premier plan dans une console : on ferme la console.
        let port = url_port(&url)
            .ok_or_else(|| DevPilotError::Other(format!("port introuvable dans {url}")))?;
        let ports = devpilot_monitor::windows_ports(true).await?;
        let listener = ports
            .iter()
            .find(|p| p.port == port && p.state == "LISTENING")
            .and_then(|p| p.pid)
            .ok_or_else(|| {
                DevPilotError::Other(format!("aucun processus n'écoute sur le port {port}"))
            })?;
        let chain = devpilot_monitor::process_chain(listener, 8).await;
        let top = chain
            .iter()
            .take_while(|p| is_server_process(&p.name, &p.command_line))
            .last()
            .ok_or_else(|| {
                let who = chain.first().map(|p| p.name.as_str()).unwrap_or("?");
                DevPilotError::Forbidden(format!(
                    "le port {port} est tenu par {who}, pas par la Symfony CLI : rien n'a été arrêté"
                ))
            })?;
        kill_tree(top.pid, true).await?;
        tokio::time::sleep(Duration::from_millis(500)).await;
        Ok("arrêté (console fermée)".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_status() {
        let running = "Local Web Server\n    Listening on https://127.0.0.1:8000\n    The Web server is using PHP CGI 8.3\n";
        assert_eq!(
            listening_url(running).as_deref(),
            Some("https://127.0.0.1:8000")
        );
        assert_eq!(listening_url("Local Web Server\n    Not Running\n"), None);
    }

    #[test]
    fn extracts_port() {
        assert_eq!(url_port("https://127.0.0.1:8000"), Some(8000));
        assert_eq!(url_port("http://localhost:8001/"), Some(8001));
        assert_eq!(url_port("https://exemple.test"), None);
    }

    #[test]
    fn only_symfony_processes_are_closed() {
        assert!(is_server_process("symfony.exe", "symfony server:start"));
        assert!(is_server_process(
            "cmd.exe",
            "cmd.exe /k symfony server:start"
        ));
        assert!(!is_server_process("cmd.exe", "cmd.exe /k npm run dev"));
        assert!(!is_server_process("php.exe", "php -S 127.0.0.1:8000"));
        assert!(!is_server_process("explorer.exe", ""));
    }

    #[test]
    fn console_only_for_windows_environment() {
        let mut cfg = ProjectConfig::new("Boutique", "C:/dev/boutique");
        cfg.symfony.enabled = true;
        cfg.symfony.use_symfony_server = true;
        assert_eq!(uses_console(&cfg), cfg!(windows));
        cfg.symfony.server_console = false;
        assert!(!uses_console(&cfg));
        cfg.symfony.server_console = true;
        cfg.symfony.execution = devpilot_config::Execution::Wsl;
        assert!(!uses_console(&cfg));
    }

    #[test]
    fn reads_symfony_pid_files() {
        let web = r#"{ "dir": "C:\\dev\\portfolio\\new_portfolio", "watch": null, "pid": 7336, "port": 8000, "scheme": "http", "args": null, "name": "Web Server" }"#;
        let f = parse_pid_file(web).unwrap();
        assert_eq!((f.pid, f.port), (7336, 8000));
        assert_eq!(f.url(), "http://127.0.0.1:8000");
        let worker = r#"{ "dir": "C:\\dev\\x", "pid": 1, "port": 0, "name": "messenger:consume" }"#;
        assert!(parse_pid_file(worker).is_none());
        assert!(parse_pid_file("pas du json").is_none());
    }

    #[test]
    fn compares_windows_dirs() {
        assert!(same_dir(
            r"C:\dev\Portfolio Actuel\app\",
            "c:/dev/portfolio actuel/app"
        ));
        assert!(!same_dir(r"C:\dev\app", r"C:\dev\app2"));
    }
}
