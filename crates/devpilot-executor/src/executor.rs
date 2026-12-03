use crate::{display_command, is_safe_token, paths};
use async_trait::async_trait;
use devpilot_core::{
    new_run_id, DevPilotError, Event, EventKind, EventSink, ExecEnvironment, Result,
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::{Child, Command};
use tokio_util::sync::CancellationToken;

/// Taille maximale conservée en mémoire pour stdout/stderr d'une commande.
const MAX_CAPTURE: usize = 4 * 1024 * 1024;

/// Description structurée d'une commande. Les arguments ne sont jamais
/// concaténés dans une chaîne shell.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CommandSpec {
    pub program: String,
    pub args: Vec<String>,
    /// Répertoire de travail, exprimé dans l'environnement cible ou en chemin
    /// Windows (converti automatiquement pour WSL).
    pub cwd: Option<String>,
    pub env: Vec<(String, String)>,
    #[serde(with = "opt_secs")]
    pub timeout: Option<Duration>,
    /// Libellé lisible pour les journaux (par ex. « composer install »).
    pub label: Option<String>,
}

impl CommandSpec {
    pub fn new(program: impl Into<String>) -> Self {
        Self {
            program: program.into(),
            ..Default::default()
        }
    }
    pub fn arg(mut self, a: impl Into<String>) -> Self {
        self.args.push(a.into());
        self
    }
    pub fn args<I, S>(mut self, args: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.args.extend(args.into_iter().map(Into::into));
        self
    }
    pub fn cwd(mut self, cwd: impl Into<String>) -> Self {
        self.cwd = Some(cwd.into());
        self
    }
    pub fn env(mut self, k: impl Into<String>, v: impl Into<String>) -> Self {
        self.env.push((k.into(), v.into()));
        self
    }
    pub fn timeout(mut self, d: Duration) -> Self {
        self.timeout = Some(d);
        self
    }
    pub fn label(mut self, l: impl Into<String>) -> Self {
        self.label = Some(l.into());
        self
    }
    pub fn display(&self) -> String {
        display_command(&self.program, &self.args)
    }
}

mod opt_secs {
    use serde::{Deserialize, Deserializer, Serializer};
    use std::time::Duration;
    pub fn serialize<S: Serializer>(d: &Option<Duration>, s: S) -> Result<S::Ok, S::Error> {
        match d {
            Some(d) => s.serialize_some(&d.as_secs()),
            None => s.serialize_none(),
        }
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Duration>, D::Error> {
        Ok(Option::<u64>::deserialize(d)?.map(Duration::from_secs))
    }
}

/// Résultat d'une commande terminée.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandOutput {
    pub run_id: String,
    pub command: String,
    pub environment: String,
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u128,
}

impl CommandOutput {
    pub fn success(&self) -> bool {
        self.code == Some(0)
    }
    /// Transforme un échec en [`DevPilotError::CommandFailed`].
    pub fn into_result(self) -> Result<Self> {
        if self.success() {
            Ok(self)
        } else {
            Err(DevPilotError::CommandFailed {
                command: self.command.clone(),
                code: self.code,
                stderr: tail(&self.stderr, 4000),
            })
        }
    }
}

fn tail(s: &str, max: usize) -> String {
    if s.len() <= max {
        s.to_string()
    } else {
        let mut start = s.len() - max;
        while !s.is_char_boundary(start) {
            start += 1;
        }
        format!("…{}", &s[start..])
    }
}

#[async_trait]
pub trait CommandExecutor: Send + Sync {
    fn environment(&self) -> ExecEnvironment;

    /// Construit la commande système correspondant à la spécification.
    fn build(&self, spec: &CommandSpec) -> Result<Command>;

    /// Localise un outil dans l'environnement (PATH Windows ou PATH WSL).
    async fn which(&self, tool: &str) -> Option<String>;

    /// Exécute la commande jusqu'à sa fin, en diffusant les lignes en temps réel.
    async fn run(
        &self,
        spec: &CommandSpec,
        sink: &dyn EventSink,
        cancel: &CancellationToken,
    ) -> Result<CommandOutput> {
        let run_id = new_run_id();
        let command = spec.display();
        let source = spec.label.clone().unwrap_or_else(|| spec.program.clone());
        tracing::info!(run_id, env = %self.environment(), %command, "exécution");
        let mut cmd = self.build(spec)?;
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let start = Instant::now();
        let mut child = cmd
            .spawn()
            .map_err(|e| spawn_error(&spec.program, &self.environment(), e))?;
        let pid = child.id();

        let out_task = capture(
            child.stdout.take(),
            run_id.clone(),
            source.clone(),
            false,
            sink,
        );
        let err_task = capture(
            child.stderr.take(),
            run_id.clone(),
            source.clone(),
            true,
            sink,
        );

        let wait = async {
            let (o, e, status) = tokio::join!(out_task, err_task, child.wait());
            (o, e, status)
        };
        let timeout = spec.timeout.unwrap_or(Duration::from_secs(60 * 60 * 24));
        tokio::pin!(wait);
        let res = tokio::select! {
            r = &mut wait => Some(r),
            _ = tokio::time::sleep(timeout) => None,
            _ = cancel.cancelled() => None,
        };
        let duration_ms = start.elapsed().as_millis();
        match res {
            Some((stdout, stderr, status)) => {
                let code = status?.code();
                sink.emit(Event::new(
                    &run_id,
                    &source,
                    EventKind::Exited { code, duration_ms },
                ));
                Ok(CommandOutput {
                    run_id,
                    command,
                    environment: self.environment().label(),
                    code,
                    stdout,
                    stderr,
                    duration_ms,
                })
            }
            None => {
                // Délai dépassé ou annulation : on tue tout l arbre de processus.
                if let Some(pid) = pid {
                    let _ = kill_tree(pid, true).await;
                }
                if cancel.is_cancelled() {
                    Err(DevPilotError::Cancelled)
                } else {
                    Err(DevPilotError::Timeout {
                        command,
                        seconds: timeout.as_secs(),
                    })
                }
            }
        }
    }

    /// Lance un processus long (serveur, worker) sans attendre sa fin.
    fn spawn(&self, spec: &CommandSpec) -> Result<Child> {
        let mut cmd = self.build(spec)?;
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        cmd.spawn()
            .map_err(|e| spawn_error(&spec.program, &self.environment(), e))
    }

    /// Convertit un chemin Windows pour cet environnement.
    fn translate_path(&self, path: &str) -> String;
}

fn spawn_error(program: &str, env: &ExecEnvironment, e: std::io::Error) -> DevPilotError {
    if e.kind() == std::io::ErrorKind::NotFound {
        DevPilotError::ToolNotFound {
            tool: program.to_string(),
            env: env.label(),
        }
    } else {
        DevPilotError::Io(e)
    }
}

async fn capture<R: AsyncRead + Unpin>(
    stream: Option<R>,
    run_id: String,
    source: String,
    is_err: bool,
    sink: &dyn EventSink,
) -> String {
    let Some(stream) = stream else {
        return String::new();
    };
    let mut reader = BufReader::new(stream);
    let mut buf = Vec::new();
    let mut acc = String::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let line = String::from_utf8_lossy(&buf);
                let line = line.trim_end_matches(['\r', '\n']).to_string();
                if acc.len() < MAX_CAPTURE {
                    acc.push_str(&line);
                    acc.push('\n');
                }
                let kind = if is_err {
                    EventKind::Stderr { line }
                } else {
                    EventKind::Stdout { line }
                };
                sink.emit(Event::new(&run_id, &source, kind));
            }
        }
    }
    acc
}

/// Masque la fenêtre console des sous-processus lancés depuis la GUI.
pub(crate) fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// Tue un processus et tous ses descendants.
pub async fn kill_tree(pid: u32, force: bool) -> Result<()> {
    if cfg!(windows) {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T"]);
        if force {
            cmd.arg("/F");
        }
        hide_window(&mut cmd);
        let out = cmd.output().await?;
        if !out.status.success() {
            return Err(DevPilotError::Other(format!(
                "taskkill {pid} : {}",
                String::from_utf8_lossy(&out.stderr).trim()
            )));
        }
    } else {
        let sig = if force { "-KILL" } else { "-TERM" };
        Command::new("kill")
            .args([sig, &pid.to_string()])
            .output()
            .await?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

/// Exécution native Windows : exécutables, `.bat`/`.cmd` (échappement sûr de la
/// bibliothèque standard) et `.ps1` (sans contourner la politique d'exécution).
#[derive(Debug, Clone, Default)]
pub struct WindowsExecutor {
    /// Utiliser PowerShell 7 (`pwsh`) plutôt que Windows PowerShell pour les `.ps1`.
    pub prefer_pwsh: bool,
}

#[async_trait]
impl CommandExecutor for WindowsExecutor {
    fn environment(&self) -> ExecEnvironment {
        ExecEnvironment::Windows
    }

    fn build(&self, spec: &CommandSpec) -> Result<Command> {
        let resolved = resolve_program(&spec.program, spec.cwd.as_deref());
        let ext = Path::new(&resolved)
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let mut cmd = if ext == "ps1" {
            let shell = if self.prefer_pwsh && which::which("pwsh").is_ok() {
                "pwsh"
            } else {
                "powershell.exe"
            };
            let mut c = Command::new(shell);
            c.args(["-NoProfile", "-NonInteractive", "-File", &resolved]);
            c.args(&spec.args);
            c
        } else {
            let mut c = Command::new(&resolved);
            c.args(&spec.args);
            c
        };
        if let Some(cwd) = &spec.cwd {
            cmd.current_dir(cwd);
        }
        for (k, v) in &spec.env {
            validate_env_name(k)?;
            cmd.env(k, v);
        }
        hide_window(&mut cmd);
        Ok(cmd)
    }

    async fn which(&self, tool: &str) -> Option<String> {
        let tool = tool.to_string();
        tokio::task::spawn_blocking(move || which::which(&tool).ok())
            .await
            .ok()
            .flatten()
            .map(|p| p.to_string_lossy().into_owned())
    }

    fn translate_path(&self, path: &str) -> String {
        path.to_string()
    }
}

/// Résout un programme via PATH/PATHEXT (`npm` → `npm.cmd`) ou relativement au
/// répertoire de travail (`bin/console`).
fn resolve_program(program: &str, cwd: Option<&str>) -> String {
    let has_sep = program.contains('/') || program.contains('\\');
    if has_sep {
        let p = Path::new(program);
        if p.is_relative() {
            if let Some(cwd) = cwd {
                let full = Path::new(cwd).join(p);
                if full.exists() {
                    return full.to_string_lossy().into_owned();
                }
            }
        }
        return program.to_string();
    }
    which::which(program)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| program.to_string())
}

fn validate_env_name(k: &str) -> Result<()> {
    let ok = !k.is_empty()
        && k.chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if ok {
        Ok(())
    } else {
        Err(DevPilotError::InvalidConfig(format!(
            "nom de variable d'environnement invalide : {k}"
        )))
    }
}

// ---------------------------------------------------------------------------
// WSL
// ---------------------------------------------------------------------------

/// Exécution dans une distribution WSL via `wsl.exe -d <distro> --cd <dir> --exec`.
/// Seule la distribution ciblée est sollicitée.
#[derive(Debug, Clone, Default)]
pub struct WslExecutor {
    pub distribution: Option<String>,
}

impl WslExecutor {
    pub fn new(distribution: Option<String>) -> Self {
        Self { distribution }
    }

    fn base(&self) -> Command {
        let mut c = Command::new("wsl.exe");
        if let Some(d) = &self.distribution {
            c.args(["--distribution", d]);
        }
        c
    }
}

#[async_trait]
impl CommandExecutor for WslExecutor {
    fn environment(&self) -> ExecEnvironment {
        ExecEnvironment::Wsl {
            distribution: self.distribution.clone(),
        }
    }

    fn build(&self, spec: &CommandSpec) -> Result<Command> {
        let mut cmd = self.base();
        if let Some(cwd) = &spec.cwd {
            cmd.args(["--cd", &paths::windows_to_wsl(cwd)]);
        }
        cmd.arg("--exec");
        if !spec.env.is_empty() {
            // `env K=V prog args` : variables transmises sans passer par un shell.
            cmd.arg("env");
            for (k, v) in &spec.env {
                validate_env_name(k)?;
                cmd.arg(format!("{k}={v}"));
            }
        }
        cmd.arg(&spec.program).args(&spec.args);
        hide_window(&mut cmd);
        Ok(cmd)
    }

    async fn which(&self, tool: &str) -> Option<String> {
        if !is_safe_token(tool) {
            return None;
        }
        // Le nom d'outil est passé en paramètre positionnel ($1) : aucune injection possible.
        let mut cmd = self.base();
        cmd.args(["--exec", "sh", "-lc", "command -v \"$1\"", "sh", tool]);
        hide_window(&mut cmd);
        let out = tokio::time::timeout(Duration::from_secs(20), cmd.output())
            .await
            .ok()?
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (!s.is_empty()).then_some(s)
    }

    fn translate_path(&self, path: &str) -> String {
        paths::windows_to_wsl(path)
    }
}

/// Retourne l'exécuteur adapté à l'environnement d'un projet.
pub fn executor_for(env: &ExecEnvironment) -> Arc<dyn CommandExecutor> {
    match env {
        ExecEnvironment::Windows => Arc::new(WindowsExecutor::default()),
        ExecEnvironment::Wsl { distribution } => Arc::new(WslExecutor::new(distribution.clone())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use devpilot_core::NullSink;

    #[test]
    fn env_names_are_validated() {
        assert!(validate_env_name("APP_ENV").is_ok());
        assert!(validate_env_name("1BAD").is_err());
        assert!(validate_env_name("A B").is_err());
    }

    #[test]
    fn wsl_command_is_structured() {
        let ex = WslExecutor::new(Some("Ubuntu".into()));
        let spec = CommandSpec::new("php")
            .args(["bin/console", "about"])
            .cwd(r"C:\Dev\mon projet")
            .env("APP_ENV", "dev");
        let cmd = ex.build(&spec).unwrap();
        let std = cmd.as_std();
        let args: Vec<String> = std
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            [
                "--distribution",
                "Ubuntu",
                "--cd",
                "/mnt/c/Dev/mon projet",
                "--exec",
                "env",
                "APP_ENV=dev",
                "php",
                "bin/console",
                "about"
            ]
        );
    }

    #[tokio::test]
    async fn runs_command_and_captures_output() {
        let ex = WindowsExecutor::default();
        let spec = if cfg!(windows) {
            CommandSpec::new("cmd").args(["/C", "echo bonjour"])
        } else {
            CommandSpec::new("sh").args(["-c", "echo bonjour"])
        };
        let out = ex
            .run(&spec, &NullSink, &CancellationToken::new())
            .await
            .unwrap();
        assert!(out.success());
        assert!(out.stdout.contains("bonjour"));
    }

    #[tokio::test]
    async fn cwd_with_spaces_and_unicode() {
        let dir = tempfile::Builder::new()
            .prefix("dossier été ")
            .tempdir()
            .unwrap();
        let ex = WindowsExecutor::default();
        let spec = if cfg!(windows) {
            CommandSpec::new("cmd")
                .args(["/C", "cd"])
                .cwd(dir.path().to_string_lossy())
        } else {
            CommandSpec::new("pwd").cwd(dir.path().to_string_lossy())
        };
        let out = ex
            .run(&spec, &NullSink, &CancellationToken::new())
            .await
            .unwrap();
        assert!(out.success(), "{out:?}");
        assert!(out.stdout.contains("dossier"));
    }

    #[tokio::test]
    async fn missing_tool_is_reported() {
        let ex = WindowsExecutor::default();
        let err = ex
            .run(
                &CommandSpec::new("outil-inexistant-devpilot"),
                &NullSink,
                &CancellationToken::new(),
            )
            .await
            .unwrap_err();
        assert!(matches!(err, DevPilotError::ToolNotFound { .. }), "{err:?}");
    }

    #[tokio::test]
    async fn timeout_is_enforced() {
        let ex = WindowsExecutor::default();
        let spec = if cfg!(windows) {
            CommandSpec::new("powershell.exe").args(["-NoProfile", "-Command", "Start-Sleep 10"])
        } else {
            CommandSpec::new("sleep").arg("10")
        }
        .timeout(Duration::from_millis(500));
        let err = ex
            .run(&spec, &NullSink, &CancellationToken::new())
            .await
            .unwrap_err();
        assert!(matches!(err, DevPilotError::Timeout { .. }));
    }

    #[tokio::test]
    async fn cancellation_is_enforced() {
        let ex = WindowsExecutor::default();
        let spec = if cfg!(windows) {
            CommandSpec::new("powershell.exe").args(["-NoProfile", "-Command", "Start-Sleep 10"])
        } else {
            CommandSpec::new("sleep").arg("10")
        };
        let token = CancellationToken::new();
        let t2 = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            t2.cancel();
        });
        let err = ex.run(&spec, &NullSink, &token).await.unwrap_err();
        assert!(matches!(err, DevPilotError::Cancelled));
    }
}
