//! Abstraction d'exécution de commandes.
//!
//! - [`CommandSpec`] décrit une commande avec des **arguments structurés** (jamais
//!   de concaténation shell).
//! - [`CommandExecutor`] est implémenté par [`WindowsExecutor`] et [`WslExecutor`].
//! - [`ProcessManager`] suit les processus longs démarrés par DevPilot.

mod executor;
pub mod paths;
mod process;
pub mod wsl;

pub use executor::{
    executor_for, kill_tree, CommandExecutor, CommandOutput, CommandSpec, WindowsExecutor,
    WslExecutor,
};
pub use process::{ManagedProcess, ProcessInfo, ProcessManager, ProcessState};
pub use tokio_util::sync::CancellationToken;

/// Valide un nom d'outil/argument simple (utilisé quand une valeur doit être
/// insérée dans un script constant, par ex. `command -v <tool>`).
pub fn is_safe_token(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'))
}

/// Représentation lisible d'une commande pour les journaux (arguments cités si besoin).
pub fn display_command(program: &str, args: &[String]) -> String {
    let mut s = quote(program);
    for a in args {
        s.push(' ');
        s.push_str(&quote(a));
    }
    s
}

fn quote(s: &str) -> String {
    if !s.is_empty()
        && !s
            .chars()
            .any(|c| c.is_whitespace() || c == '"' || c == '\'')
    {
        s.to_string()
    } else {
        format!("\"{}\"", s.replace('"', "\\\""))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_tokens() {
        assert!(is_safe_token("php"));
        assert!(is_safe_token("docker-compose"));
        assert!(!is_safe_token("php; rm -rf /"));
        assert!(!is_safe_token(""));
    }

    #[test]
    fn display_quotes_spaces() {
        assert_eq!(
            display_command("git", &["commit".into(), "-m".into(), "un message".into()]),
            "git commit -m \"un message\""
        );
    }
}

/// Lance une application externe (Docker Desktop, IDE, terminal, navigateur)
/// totalement détachée : aucun flux hérité, pour ne pas bloquer la console
/// appelante ni lier la durée de vie de l'application à DevPilot.
pub fn spawn_detached(cmd: &mut std::process::Command) -> std::io::Result<()> {
    use std::process::Stdio;
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    cmd.spawn().map(|_| ())
}
