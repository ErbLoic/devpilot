//! Détection et ouverture des IDE, terminaux et navigateurs.

use crate::Engine;
use devpilot_config::ProjectConfig;
use devpilot_core::{DevPilotError, ExecEnvironment, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Ide {
    pub id: String,
    pub name: String,
    pub path: String,
}

const IDES: &[(&str, &str, &[&str])] = &[
    (
        "phpstorm",
        "PhpStorm",
        &["phpstorm64.exe", "phpstorm.cmd", "phpstorm"],
    ),
    ("idea", "IntelliJ IDEA", &["idea64.exe", "idea.cmd", "idea"]),
    ("vscode", "Visual Studio Code", &["code.cmd", "code"]),
    ("cursor", "Cursor", &["cursor.cmd", "cursor"]),
];

/// IDE installés (PATH, JetBrains Toolbox, installations par défaut).
pub fn detect_ides() -> Vec<Ide> {
    let mut out = Vec::new();
    for (id, name, bins) in IDES {
        let mut found: Option<PathBuf> = bins.iter().find_map(|b| which::which(b).ok());
        if found.is_none() && cfg!(windows) {
            found = search_install_dirs(id);
        }
        if let Some(p) = found {
            out.push(Ide {
                id: id.to_string(),
                name: name.to_string(),
                path: p.to_string_lossy().into_owned(),
            });
        }
    }
    out
}

fn search_install_dirs(id: &str) -> Option<PathBuf> {
    let local = std::env::var("LOCALAPPDATA").ok()?;
    let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into());
    let candidates: Vec<PathBuf> = match id {
        "vscode" => vec![
            PathBuf::from(&local).join(r"Programs\Microsoft VS Code\bin\code.cmd"),
            PathBuf::from(&pf).join(r"Microsoft VS Code\bin\code.cmd"),
        ],
        "cursor" => {
            vec![PathBuf::from(&local).join(r"Programs\cursor\resources\app\bin\cursor.cmd")]
        }
        "phpstorm" | "idea" => {
            let exe = if id == "phpstorm" {
                "phpstorm64.exe"
            } else {
                "idea64.exe"
            };
            let mut v =
                vec![PathBuf::from(&local).join(format!(r"JetBrains\Toolbox\scripts\{}.cmd", id))];
            for root in [
                PathBuf::from(&pf).join("JetBrains"),
                PathBuf::from(&local).join(r"Programs"),
            ] {
                if let Ok(rd) = std::fs::read_dir(&root) {
                    for e in rd.flatten() {
                        v.push(e.path().join("bin").join(exe));
                    }
                }
            }
            v
        }
        _ => vec![],
    };
    candidates.into_iter().find(|p| p.exists())
}

impl Engine {
    /// Ouvre le projet dans son IDE (WSL : VS Code/Cursor en mode Remote WSL,
    /// JetBrains via le chemin `\\wsl.localhost`).
    pub fn open_ide(&self, cfg: &ProjectConfig) -> Result<String> {
        let ides = detect_ides();
        let wanted = cfg.project.ide.clone().unwrap_or_else(|| "vscode".into());
        let ide = ides
            .iter()
            .find(|i| i.id == wanted)
            .or_else(|| ides.first())
            .ok_or_else(|| DevPilotError::ToolNotFound {
                tool: "IDE".into(),
                env: "Windows".into(),
            })?;
        let mut cmd = std::process::Command::new(&ide.path);
        match (cfg.environment(), ide.id.as_str()) {
            (ExecEnvironment::Wsl { distribution }, "vscode" | "cursor") => {
                let d = distribution.unwrap_or_else(|| "Ubuntu".into());
                cmd.args([
                    "--remote",
                    &format!("wsl+{d}"),
                    &devpilot_executor::paths::windows_to_wsl(&cfg.project.path),
                ]);
            }
            _ => {
                cmd.arg(Engine::fs_path(cfg));
            }
        }
        devpilot_executor::spawn_detached(&mut cmd)?;
        Ok(ide.name.clone())
    }

    /// Ouvre un terminal (Windows Terminal si disponible) dans le dossier du projet.
    pub fn open_terminal(&self, cfg: &ProjectConfig) -> Result<()> {
        let wt = which::which("wt.exe").ok();
        let mut cmd = match (cfg.environment(), wt) {
            (ExecEnvironment::Wsl { distribution }, Some(wt)) => {
                let mut c = std::process::Command::new(wt);
                c.arg("wsl.exe");
                if let Some(d) = distribution {
                    c.args(["-d", &d]);
                }
                c.args([
                    "--cd",
                    &devpilot_executor::paths::windows_to_wsl(&cfg.project.path),
                ]);
                c
            }
            (ExecEnvironment::Windows, Some(wt)) => {
                let mut c = std::process::Command::new(wt);
                c.args(["-d", &cfg.project.path]);
                c
            }
            (ExecEnvironment::Wsl { distribution }, None) => {
                let mut c = std::process::Command::new("cmd.exe");
                c.args(["/C", "start", "", "wsl.exe"]);
                if let Some(d) = distribution {
                    c.args(["-d", &d]);
                }
                c.args([
                    "--cd",
                    &devpilot_executor::paths::windows_to_wsl(&cfg.project.path),
                ]);
                c
            }
            (ExecEnvironment::Windows, None) => {
                let mut c = std::process::Command::new("cmd.exe");
                c.args(["/C", "start", "", "powershell.exe", "-NoExit"])
                    .current_dir(&cfg.project.path);
                c
            }
        };
        devpilot_executor::spawn_detached(&mut cmd)?;
        Ok(())
    }

    pub fn open_browser(&self, cfg: &ProjectConfig) -> Result<String> {
        let url =
            cfg.project.url.clone().ok_or_else(|| {
                DevPilotError::InvalidConfig("aucune URL locale configurée".into())
            })?;
        devpilot_workflow::open_target(&url)?;
        Ok(url)
    }

    pub fn open_folder(&self, cfg: &ProjectConfig) -> Result<()> {
        devpilot_workflow::open_target(&Engine::fs_path(cfg).to_string_lossy())
    }
}
