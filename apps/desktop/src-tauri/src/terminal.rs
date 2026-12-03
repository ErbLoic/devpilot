//! Terminal interactif : pseudo-console (ConPTY sous Windows) relayée vers
//! xterm.js. Il s'agit de sessions interactives de l'utilisateur, distinctes
//! des commandes intégrées de DevPilot : seuls des shells connus sont lancés.

use base64::Engine as _;
use devpilot_engine::core::{DevPilotError, ErrorReport};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

fn sessions() -> &'static Mutex<HashMap<String, Arc<Mutex<Session>>>> {
    static S: OnceLock<Mutex<HashMap<String, Arc<Mutex<Session>>>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn err(e: impl std::fmt::Display) -> ErrorReport {
    DevPilotError::Other(format!("terminal : {e}")).report()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "lowercase")]
#[allow(clippy::enum_variant_names)] // noms des shells tels qu'affichés
pub enum Shell {
    Cmd,
    PowerShell,
    Pwsh,
    Wsl,
    Docker,
}

#[derive(Debug, Clone, Deserialize)]
pub struct OpenRequest {
    pub shell: Shell,
    pub cwd: Option<String>,
    pub distribution: Option<String>,
    pub container: Option<String>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, Serialize)]
struct Output {
    id: String,
    data: String,
}

fn safe(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('-')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-/".contains(c))
}

fn build(req: &OpenRequest) -> Result<CommandBuilder, ErrorReport> {
    let mut cmd = match req.shell {
        Shell::Cmd => CommandBuilder::new("cmd.exe"),
        Shell::PowerShell => {
            let mut c = CommandBuilder::new("powershell.exe");
            c.arg("-NoLogo");
            c
        }
        Shell::Pwsh => {
            let mut c = CommandBuilder::new("pwsh.exe");
            c.arg("-NoLogo");
            c
        }
        Shell::Wsl => {
            let mut c = CommandBuilder::new("wsl.exe");
            if let Some(d) = &req.distribution {
                if !safe(d) {
                    return Err(err("distribution invalide"));
                }
                c.args(["--distribution", d]);
            }
            if let Some(cwd) = &req.cwd {
                c.args([
                    "--cd",
                    &devpilot_engine::executor::paths::windows_to_wsl(cwd),
                ]);
            }
            c
        }
        Shell::Docker => {
            let ct = req
                .container
                .as_deref()
                .filter(|c| safe(c))
                .ok_or_else(|| err("conteneur invalide"))?;
            let mut c = CommandBuilder::new("docker");
            // bash si disponible, sinon sh.
            c.args([
                "exec",
                "-it",
                ct,
                "sh",
                "-c",
                "command -v bash >/dev/null && exec bash || exec sh",
            ]);
            c
        }
    };
    if !matches!(req.shell, Shell::Wsl) {
        if let Some(cwd) = req
            .cwd
            .as_ref()
            .filter(|c| std::path::Path::new(c).is_dir())
        {
            cmd.cwd(cwd);
        }
    }
    cmd.env("TERM", "xterm-256color");
    Ok(cmd)
}

#[tauri::command]
pub async fn pty_open(app: AppHandle, request: OpenRequest) -> Result<String, ErrorReport> {
    let pty = native_pty_system();
    let pair = pty
        .openpty(PtySize {
            rows: request.rows.max(5),
            cols: request.cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(err)?;
    let child = pair.slave.spawn_command(build(&request)?).map_err(err)?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(err)?;
    let writer = pair.master.take_writer().map_err(err)?;
    let id = devpilot_engine::core::new_run_id();
    sessions().lock().unwrap().insert(
        id.clone(),
        Arc::new(Mutex::new(Session {
            master: pair.master,
            writer,
            child,
        })),
    );

    let rid = id.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let data = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                    let _ = app.emit(
                        "devpilot://pty",
                        Output {
                            id: rid.clone(),
                            data,
                        },
                    );
                }
            }
        }
        sessions().lock().unwrap().remove(&rid);
        let _ = app.emit("devpilot://pty-exit", rid);
    });
    Ok(id)
}

fn get(id: &str) -> Result<Arc<Mutex<Session>>, ErrorReport> {
    sessions()
        .lock()
        .unwrap()
        .get(id)
        .cloned()
        .ok_or_else(|| err("session terminée"))
}

#[tauri::command]
pub async fn pty_write(id: String, data: String) -> Result<(), ErrorReport> {
    let s = get(&id)?;
    let mut s = s.lock().unwrap();
    s.writer.write_all(data.as_bytes()).map_err(err)?;
    s.writer.flush().map_err(err)
}

#[tauri::command]
pub async fn pty_resize(id: String, cols: u16, rows: u16) -> Result<(), ErrorReport> {
    let s = get(&id)?;
    let s = s.lock().unwrap();
    s.master
        .resize(PtySize {
            rows: rows.max(5),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(err)
}

#[tauri::command]
pub async fn pty_close(id: String) -> Result<(), ErrorReport> {
    if let Some(s) = sessions().lock().unwrap().remove(&id) {
        let _ = s.lock().unwrap().child.kill();
    }
    Ok(())
}

/// Ferme toutes les sessions (arrêt de l'application).
pub fn close_all() {
    for (_, s) in sessions().lock().unwrap().drain() {
        let _ = s.lock().unwrap().child.kill();
    }
}

/// Ouvre le dossier dans Windows Terminal (application externe).
#[tauri::command]
pub async fn open_windows_terminal(
    cwd: Option<String>,
    distribution: Option<String>,
) -> Result<(), ErrorReport> {
    let wt = which::which("wt.exe").map_err(|_| err("Windows Terminal n'est pas installé"))?;
    let mut c = std::process::Command::new(wt);
    match distribution.filter(|d| safe(d)) {
        Some(d) => {
            c.args(["wsl.exe", "-d", &d]);
            if let Some(cwd) = &cwd {
                c.args([
                    "--cd",
                    &devpilot_engine::executor::paths::windows_to_wsl(cwd),
                ]);
            }
        }
        None => {
            if let Some(cwd) = &cwd {
                c.args(["-d", cwd]);
            }
        }
    }
    devpilot_engine::executor::spawn_detached(&mut c).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(shell: Shell) -> OpenRequest {
        OpenRequest {
            shell,
            cwd: None,
            distribution: None,
            container: None,
            cols: 80,
            rows: 24,
        }
    }

    #[test]
    fn rejects_unsafe_targets() {
        let mut r = req(Shell::Docker);
        assert!(build(&r).is_err(), "conteneur requis");
        r.container = Some("app; rm -rf /".into());
        assert!(build(&r).is_err());
        r.container = Some("hub-perso-app-1".into());
        assert!(build(&r).is_ok());
        let mut w = req(Shell::Wsl);
        w.distribution = Some("--exec".into());
        assert!(build(&w).is_err());
    }

    /// Session ConPTY réelle : on envoie une commande et on lit sa sortie.
    #[cfg(windows)]
    #[test]
    fn conpty_roundtrip() {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut child = pair
            .slave
            .spawn_command(build(&req(Shell::Cmd)).unwrap())
            .unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        writer
            .write_all(b"echo devpilot-pty-ok\r\nexit\r\n")
            .unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut all = Vec::new();
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                all.extend_from_slice(&buf[..n]);
                if String::from_utf8_lossy(&all)
                    .matches("devpilot-pty-ok")
                    .count()
                    >= 2
                {
                    break;
                }
            }
            let _ = tx.send(String::from_utf8_lossy(&all).into_owned());
        });
        let out = rx
            .recv_timeout(std::time::Duration::from_secs(20))
            .expect("sortie du terminal");
        let _ = child.kill();
        assert!(out.contains("devpilot-pty-ok"), "{out}");
    }
}
