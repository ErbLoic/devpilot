//! Détection de WSL et de ses distributions.
//!
//! N'exécute que des commandes de lecture (`wsl.exe --list --verbose`,
//! `wsl.exe --status`). Ne démarre aucune distribution et n'exécute jamais
//! `wsl --shutdown`.

use devpilot_core::WslDistro;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WslStatus {
    pub installed: bool,
    pub distributions: Vec<WslDistro>,
    pub default: Option<String>,
    pub error: Option<String>,
}

/// Décode la sortie de `wsl.exe`, émise en UTF-16LE sur la plupart des versions.
pub fn decode_wsl_output(bytes: &[u8]) -> String {
    let looks_utf16 = bytes.len() >= 2 && bytes.iter().skip(1).step_by(2).take(16).all(|b| *b == 0);
    let text = if looks_utf16 {
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    text.trim_start_matches('\u{feff}').replace('\0', "")
}

/// Analyse la sortie de `wsl --list --verbose`.
pub fn parse_list_verbose(text: &str) -> Vec<WslDistro> {
    let mut out = Vec::new();
    for line in text.lines().skip(1) {
        let line = line.trim_end();
        if line.trim().is_empty() {
            continue;
        }
        let is_default = line.trim_start().starts_with('*');
        let cleaned = line.trim_start().trim_start_matches('*').trim();
        let cols: Vec<&str> = cleaned.split_whitespace().collect();
        if cols.len() < 3 {
            continue;
        }
        let version = cols[cols.len() - 1].parse().unwrap_or(0);
        let state = cols[cols.len() - 2].to_string();
        let name = cols[..cols.len() - 2].join(" ");
        out.push(WslDistro {
            name,
            state,
            version,
            is_default,
        });
    }
    out
}

/// Interroge WSL. Ne lève jamais d'erreur : l'absence de WSL est un état normal.
pub async fn status() -> WslStatus {
    if !cfg!(windows) {
        return WslStatus {
            installed: false,
            distributions: vec![],
            default: None,
            error: Some("WSL n'est disponible que sous Windows".into()),
        };
    }
    let mut cmd = Command::new("wsl.exe");
    cmd.args(["--list", "--verbose"]).kill_on_drop(true);
    crate::executor::hide_window(&mut cmd);
    match tokio::time::timeout(Duration::from_secs(15), cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => {
            let text = decode_wsl_output(&out.stdout);
            let distributions = parse_list_verbose(&text);
            let default = distributions
                .iter()
                .find(|d| d.is_default)
                .map(|d| d.name.clone());
            WslStatus {
                installed: true,
                distributions,
                default,
                error: None,
            }
        }
        Ok(Ok(out)) => {
            let msg = decode_wsl_output(&out.stdout) + &decode_wsl_output(&out.stderr);
            // WSL installé sans distribution : code non nul mais composant présent.
            WslStatus {
                installed: true,
                distributions: vec![],
                default: None,
                error: Some(
                    msg.lines()
                        .next()
                        .unwrap_or("aucune distribution")
                        .trim()
                        .to_string(),
                ),
            }
        }
        Ok(Err(e)) => WslStatus {
            installed: false,
            distributions: vec![],
            default: None,
            error: Some(format!("wsl.exe introuvable : {e}")),
        },
        Err(_) => WslStatus {
            installed: true,
            distributions: vec![],
            default: None,
            error: Some("wsl.exe ne répond pas (délai de 15s dépassé)".into()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_verbose_list() {
        let text = "  NAME                   STATE           VERSION\n* Ubuntu-22.04           Running         2\n  docker-desktop         Stopped         2\n  Mon Debian             Stopped         1\n";
        let d = parse_list_verbose(text);
        assert_eq!(d.len(), 3);
        assert!(d[0].is_default && d[0].is_running());
        assert_eq!(d[1].name, "docker-desktop");
        assert_eq!(d[2].name, "Mon Debian");
        assert_eq!(d[2].version, 1);
    }

    #[test]
    fn decodes_utf16() {
        let s = "NAME STATE\r\n";
        let bytes: Vec<u8> = s.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        assert_eq!(decode_wsl_output(&bytes), s);
        assert_eq!(decode_wsl_output(b"plain"), "plain");
    }
}
