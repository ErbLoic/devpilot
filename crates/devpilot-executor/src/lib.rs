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

/// Ligne de commande de la console : `cmd.exe /k <commande>` (la console reste
/// ouverte après la fin de la commande pour garder une éventuelle erreur visible).
///
/// `cmd.exe` interprète lui-même sa ligne : la commande est validée par liste
/// blanche de caractères, comme le titre de la fenêtre.
pub fn console_command_line(title: &str, cwd: &str, command: &[&str]) -> Result<String, String> {
    let title_ok = |c: char| c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '_' | '-' | ':');
    let token_ok =
        |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '=' | '/');
    if title.is_empty() || title.len() > 80 || !title.chars().all(title_ok) {
        return Err(format!("titre de console refusé : {title}"));
    }
    if cwd.is_empty() || cwd.chars().any(|c| c.is_control()) {
        return Err(format!("dossier refusé pour une console : {cwd}"));
    }
    if command.is_empty()
        || command
            .iter()
            .any(|t| t.is_empty() || t.len() > 128 || !t.chars().all(token_ok))
    {
        return Err(format!(
            "commande refusée pour une console : {}",
            command.join(" ")
        ));
    }
    Ok(format!("cmd.exe /d /k {}", command.join(" ")))
}

/// Ouvre `command` dans sa propre console Windows, titrée `title`, dans `cwd`.
///
/// Créée directement par `CreateProcessW` : **aucune poignée héritée** (la
/// console ne retient ni les sorties ni les fichiers de DevPilot) et, si
/// possible, hors du « job » de DevPilot : elle continue après sa fermeture.
/// Renvoie le PID de la console (`cmd.exe`).
pub fn spawn_in_console(title: &str, cwd: &str, command: &[&str]) -> std::io::Result<u32> {
    let line = console_command_line(title, cwd, command)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
    #[cfg(windows)]
    {
        console::spawn(title, cwd, &line)
    }
    #[cfg(not(windows))]
    {
        let _ = line;
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "console séparée : Windows uniquement",
        ))
    }
}

#[cfg(windows)]
mod console {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED};
    use windows_sys::Win32::System::Threading::{
        CreateProcessW, CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_CONSOLE, CREATE_NEW_PROCESS_GROUP,
        PROCESS_INFORMATION, STARTUPINFOW,
    };

    fn wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    pub fn spawn(title: &str, cwd: &str, line: &str) -> std::io::Result<u32> {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        let app = wide(&format!(r"{root}\System32\cmd.exe"));
        let dir = wide(cwd);
        let mut title = wide(title);
        let flags = CREATE_NEW_CONSOLE | CREATE_NEW_PROCESS_GROUP;
        // Hors du job de DevPilot si possible (sinon refusé : on reste dedans).
        match create(
            &app,
            line,
            &dir,
            &mut title,
            flags | CREATE_BREAKAWAY_FROM_JOB,
        ) {
            Err(e) if e.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {
                create(&app, line, &dir, &mut title, flags)
            }
            r => r,
        }
    }

    fn create(
        app: &[u16],
        line: &str,
        dir: &[u16],
        title: &mut [u16],
        flags: u32,
    ) -> std::io::Result<u32> {
        // CreateProcessW peut modifier la ligne de commande : tampon propre à chaque appel.
        let mut cmd = wide(line);
        // SAFETY : structures initialisées à zéro puis renseignées ; toutes les
        // chaînes sont terminées par un zéro et vivent jusqu'au retour de l'appel ;
        // les poignées renvoyées sont fermées ci-dessous.
        unsafe {
            let mut si: STARTUPINFOW = std::mem::zeroed();
            si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
            si.lpTitle = title.as_mut_ptr();
            let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
            let ok = CreateProcessW(
                app.as_ptr(),
                cmd.as_mut_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                0, // aucune poignée héritée
                flags,
                std::ptr::null(),
                dir.as_ptr(),
                &si,
                &mut pi,
            );
            if ok == 0 {
                return Err(std::io::Error::last_os_error());
            }
            CloseHandle(pi.hProcess);
            CloseHandle(pi.hThread);
            Ok(pi.dwProcessId)
        }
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
    fn console_line_is_validated() {
        assert_eq!(
            console_command_line(
                "Symfony - boutique",
                r"C:\dev\ma boutique",
                &["symfony", "server:start"]
            )
            .unwrap(),
            "cmd.exe /d /k symfony server:start"
        );
        // Aucun moyen d'enchaîner une autre commande.
        assert!(console_command_line("a\" & calc", r"C:\dev", &["symfony"]).is_err());
        assert!(console_command_line("ok", r"C:\dev", &["symfony", "&", "calc"]).is_err());
        assert!(console_command_line("ok", r"C:\dev", &["symfony", "%PATH%"]).is_err());
        assert!(console_command_line("ok", "C:\\dev\n", &["symfony"]).is_err());
        assert!(console_command_line("ok", r"C:\dev", &[]).is_err());
    }

    #[test]
    fn display_quotes_spaces() {
        assert_eq!(
            display_command("git", &["commit".into(), "-m".into(), "un message".into()]),
            "git commit -m \"un message\""
        );
    }
}
