//! Suivi des processus longs (serveurs Symfony, workers Messenger, serveurs front)
//! démarrés par DevPilot. Seuls ces processus peuvent être arrêtés par
//! l'intermédiaire du gestionnaire.

use crate::executor::{kill_tree, CommandExecutor, CommandSpec};
use chrono::{DateTime, Utc};
use devpilot_core::{new_run_id, Event, EventKind, Result, SharedSink};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};

const LOG_CAPACITY: usize = 5_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProcessState {
    Running,
    Exited,
    Stopped,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessInfo {
    pub id: String,
    pub name: String,
    pub project: Option<String>,
    pub pid: Option<u32>,
    pub command: String,
    pub environment: String,
    pub started_at: DateTime<Utc>,
    pub state: ProcessState,
    pub exit_code: Option<i32>,
}

pub struct ManagedProcess {
    info: Mutex<ProcessInfo>,
    logs: Mutex<VecDeque<String>>,
}

impl ManagedProcess {
    pub fn info(&self) -> ProcessInfo {
        self.info.lock().unwrap().clone()
    }
    pub fn logs(&self, last: usize) -> Vec<String> {
        let logs = self.logs.lock().unwrap();
        logs.iter().rev().take(last).rev().cloned().collect()
    }
    fn push_log(&self, line: String) {
        let mut logs = self.logs.lock().unwrap();
        if logs.len() >= LOG_CAPACITY {
            logs.pop_front();
        }
        logs.push_back(line);
    }
}

/// Registre des processus démarrés par cette instance de DevPilot.
#[derive(Clone)]
pub struct ProcessManager {
    inner: Arc<Mutex<HashMap<String, Arc<ManagedProcess>>>>,
    sink: SharedSink,
}

impl ProcessManager {
    pub fn new(sink: SharedSink) -> Self {
        Self {
            inner: Default::default(),
            sink,
        }
    }

    /// Démarre un processus long et diffuse sa sortie.
    pub fn start(
        &self,
        executor: &dyn CommandExecutor,
        spec: &CommandSpec,
        name: &str,
        project: Option<&str>,
    ) -> Result<ProcessInfo> {
        let mut child = executor.spawn(spec)?;
        let id = new_run_id();
        let info = ProcessInfo {
            id: id.clone(),
            name: name.to_string(),
            project: project.map(str::to_string),
            pid: child.id(),
            command: spec.display(),
            environment: executor.environment().label(),
            started_at: Utc::now(),
            state: ProcessState::Running,
            exit_code: None,
        };
        let proc = Arc::new(ManagedProcess {
            info: Mutex::new(info.clone()),
            logs: Mutex::new(VecDeque::new()),
        });
        self.inner.lock().unwrap().insert(id.clone(), proc.clone());

        let source = name.to_string();
        if let Some(out) = child.stdout.take() {
            tokio::spawn(pump(
                out,
                proc.clone(),
                self.sink.clone(),
                id.clone(),
                source.clone(),
                false,
            ));
        }
        if let Some(err) = child.stderr.take() {
            tokio::spawn(pump(
                err,
                proc.clone(),
                self.sink.clone(),
                id.clone(),
                source.clone(),
                true,
            ));
        }
        let sink = self.sink.clone();
        tokio::spawn(async move {
            let started = std::time::Instant::now();
            let status = child.wait().await;
            let code = status.ok().and_then(|s| s.code());
            {
                let mut i = proc.info.lock().unwrap();
                if i.state == ProcessState::Running {
                    i.state = ProcessState::Exited;
                }
                i.exit_code = code;
            }
            sink.emit(Event::new(
                &id,
                &source,
                EventKind::Exited {
                    code,
                    duration_ms: started.elapsed().as_millis(),
                },
            ));
        });
        Ok(info)
    }

    pub fn list(&self) -> Vec<ProcessInfo> {
        let mut v: Vec<_> = self
            .inner
            .lock()
            .unwrap()
            .values()
            .map(|p| p.info())
            .collect();
        v.sort_by_key(|p| p.started_at);
        v
    }

    pub fn get(&self, id: &str) -> Option<Arc<ManagedProcess>> {
        self.inner.lock().unwrap().get(id).cloned()
    }

    /// Arrêt propre : tentative sans forcer, puis arrêt forcé après `grace`.
    pub async fn stop(&self, id: &str, grace: Duration) -> Result<()> {
        let Some(proc) = self.get(id) else {
            return Ok(());
        };
        let info = proc.info();
        if info.state != ProcessState::Running {
            return Ok(());
        }
        if let Some(pid) = info.pid {
            let _ = kill_tree(pid, false).await;
            let deadline = std::time::Instant::now() + grace;
            while std::time::Instant::now() < deadline {
                if proc.info().state != ProcessState::Running {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            if proc.info().state == ProcessState::Running {
                kill_tree(pid, true).await?;
            }
        }
        proc.info.lock().unwrap().state = ProcessState::Stopped;
        Ok(())
    }

    pub async fn stop_project(&self, project: &str, grace: Duration) -> Vec<String> {
        let ids: Vec<String> = self
            .list()
            .into_iter()
            .filter(|p| p.project.as_deref() == Some(project) && p.state == ProcessState::Running)
            .map(|p| p.id)
            .collect();
        for id in &ids {
            let _ = self.stop(id, grace).await;
        }
        ids
    }

    pub async fn stop_all(&self, grace: Duration) {
        let ids: Vec<String> = self
            .list()
            .into_iter()
            .filter(|p| p.state == ProcessState::Running)
            .map(|p| p.id)
            .collect();
        for id in ids {
            let _ = self.stop(&id, grace).await;
        }
    }
}

async fn pump<R: AsyncRead + Unpin>(
    stream: R,
    proc: Arc<ManagedProcess>,
    sink: SharedSink,
    id: String,
    source: String,
    is_err: bool,
) {
    let mut reader = BufReader::new(stream);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let line = String::from_utf8_lossy(&buf)
                    .trim_end_matches(['\r', '\n'])
                    .to_string();
                proc.push_log(line.clone());
                let kind = if is_err {
                    EventKind::Stderr { line }
                } else {
                    EventKind::Stdout { line }
                };
                sink.emit(Event::new(&id, &source, kind));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::WindowsExecutor;
    use devpilot_core::NullSink;

    #[tokio::test]
    async fn start_and_stop_long_process() {
        let pm = ProcessManager::new(Arc::new(NullSink));
        let spec = if cfg!(windows) {
            CommandSpec::new("powershell.exe").args([
                "-NoProfile",
                "-Command",
                "Write-Output pret; Start-Sleep 30",
            ])
        } else {
            CommandSpec::new("sh").args(["-c", "echo pret; sleep 30"])
        };
        let info = pm
            .start(&WindowsExecutor::default(), &spec, "test", Some("demo"))
            .unwrap();
        assert_eq!(info.state, ProcessState::Running);
        // Attente active : le démarrage à froid de PowerShell peut dépasser
        // plusieurs secondes sur un runner CI.
        let deadline = std::time::Instant::now() + Duration::from_secs(20);
        let seen = loop {
            let ok = pm
                .get(&info.id)
                .unwrap()
                .logs(10)
                .iter()
                .any(|l| l.contains("pret"));
            if ok || std::time::Instant::now() > deadline {
                break ok;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        };
        assert!(seen, "sortie « pret » non reçue en 20 s");
        let stopped = pm.stop_project("demo", Duration::from_secs(2)).await;
        assert_eq!(stopped.len(), 1);
        assert_ne!(pm.list()[0].state, ProcessState::Running);
    }
}
