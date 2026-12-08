//! Monitoring système : CPU, RAM, disques, réseau, processus et ports.
//! Échantillonnage à la demande uniquement (aucun polling en arrière-plan).

use devpilot_core::{DevPilotError, NullSink, Result};
use devpilot_executor::{CancellationToken, CommandExecutor, CommandSpec};
use devpilot_security::{require_confirmation, Risk};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;
use sysinfo::{Disks, Networks, Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemSnapshot {
    pub hostname: Option<String>,
    pub os: Option<String>,
    pub cpu_percent: f32,
    pub cpu_count: usize,
    pub memory_total: u64,
    pub memory_used: u64,
    pub uptime_secs: u64,
    pub disks: Vec<DiskInfo>,
    pub networks: Vec<NetInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskInfo {
    pub mount: String,
    pub total: u64,
    pub available: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetInfo {
    pub name: String,
    pub received: u64,
    pub transmitted: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessEntry {
    pub pid: u32,
    pub name: String,
    pub cpu_percent: f32,
    pub memory: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PortEntry {
    pub protocol: String,
    pub local_address: String,
    pub port: u16,
    pub state: String,
    pub pid: Option<u32>,
    pub process: Option<String>,
    /// `Windows` ou `WSL (<distro>)`.
    pub environment: String,
}

/// Instantané système (≈ 250 ms pour mesurer le CPU).
pub async fn snapshot() -> SystemSnapshot {
    tokio::task::spawn_blocking(|| {
        let mut sys = System::new();
        sys.refresh_cpu_usage();
        std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL.max(Duration::from_millis(250)));
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        let disks = Disks::new_with_refreshed_list()
            .list()
            .iter()
            .map(|d| DiskInfo {
                mount: d.mount_point().to_string_lossy().into_owned(),
                total: d.total_space(),
                available: d.available_space(),
            })
            .collect();
        let networks = Networks::new_with_refreshed_list()
            .iter()
            .map(|(n, d)| NetInfo {
                name: n.clone(),
                received: d.total_received(),
                transmitted: d.total_transmitted(),
            })
            .filter(|n| n.received + n.transmitted > 0)
            .collect();
        SystemSnapshot {
            hostname: System::host_name(),
            os: System::long_os_version(),
            cpu_percent: sys.global_cpu_usage(),
            cpu_count: sys.cpus().len(),
            memory_total: sys.total_memory(),
            memory_used: sys.used_memory(),
            uptime_secs: System::uptime(),
            disks,
            networks,
        }
    })
    .await
    .expect("tâche de monitoring")
}

/// Processus triés par CPU décroissant.
pub async fn processes(limit: usize) -> Vec<ProcessEntry> {
    tokio::task::spawn_blocking(move || {
        let mut sys = System::new();
        sys.refresh_processes(ProcessesToUpdate::All, true);
        std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL.max(Duration::from_millis(250)));
        sys.refresh_processes(ProcessesToUpdate::All, true);
        let mut v: Vec<ProcessEntry> = sys
            .processes()
            .iter()
            .map(|(pid, p)| ProcessEntry {
                pid: pid.as_u32(),
                name: p.name().to_string_lossy().into_owned(),
                cpu_percent: p.cpu_usage(),
                memory: p.memory(),
            })
            .collect();
        v.sort_by(|a, b| b.cpu_percent.total_cmp(&a.cpu_percent));
        v.truncate(limit);
        v
    })
    .await
    .unwrap_or_default()
}

fn process_names() -> HashMap<u32, String> {
    let mut sys = System::new();
    sys.refresh_processes(ProcessesToUpdate::All, true);
    sys.processes()
        .iter()
        .map(|(p, pr)| (p.as_u32(), pr.name().to_string_lossy().into_owned()))
        .collect()
}

/// Nom des processus encore vivants parmi `pids` (lecture ciblée, rapide).
pub async fn alive_process_names(pids: Vec<u32>) -> HashMap<u32, String> {
    if pids.is_empty() {
        return HashMap::new();
    }
    tokio::task::spawn_blocking(move || {
        let wanted: Vec<Pid> = pids.iter().map(|p| Pid::from_u32(*p)).collect();
        let mut sys = System::new();
        sys.refresh_processes_specifics(
            ProcessesToUpdate::Some(&wanted),
            true,
            ProcessRefreshKind::nothing(),
        );
        wanted
            .iter()
            .filter_map(|p| {
                sys.process(*p)
                    .map(|pr| (p.as_u32(), pr.name().to_string_lossy().into_owned()))
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

/// Un maillon de la chaîne des parents d'un processus.
#[derive(Debug, Clone, PartialEq)]
pub struct ProcessLink {
    pub pid: u32,
    pub name: String,
    pub command_line: String,
}

/// Le processus `pid` puis ses parents successifs (au plus `depth` maillons).
pub async fn process_chain(pid: u32, depth: usize) -> Vec<ProcessLink> {
    tokio::task::spawn_blocking(move || {
        let mut sys = System::new();
        // Lignes de commande comprises (non lues par défaut).
        sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_cmd(UpdateKind::Always),
        );
        let mut chain = Vec::new();
        let mut cur = Some(Pid::from_u32(pid));
        while let Some(p) = cur.and_then(|p| sys.process(p)) {
            if chain.len() >= depth {
                break;
            }
            chain.push(ProcessLink {
                pid: p.pid().as_u32(),
                name: p.name().to_string_lossy().into_owned(),
                command_line: p
                    .cmd()
                    .iter()
                    .map(|a| a.to_string_lossy())
                    .collect::<Vec<_>>()
                    .join(" "),
            });
            cur = p.parent().filter(|pp| *pp != p.pid());
        }
        chain
    })
    .await
    .unwrap_or_default()
}

/// Analyse `netstat -ano` (Windows).
pub fn parse_netstat(text: &str) -> Vec<PortEntry> {
    let mut out = Vec::new();
    for line in text.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.is_empty() {
            continue;
        }
        let proto = cols[0].to_ascii_uppercase();
        let (local, state, pid) = match (proto.as_str(), cols.len()) {
            ("TCP", 5) => (cols[1], cols[3], cols[4]),
            ("UDP", 4) => (cols[1], "", cols[3]),
            _ => continue,
        };
        let Some((addr, port)) = local.rsplit_once(':') else {
            continue;
        };
        let Ok(port) = port.parse::<u16>() else {
            continue;
        };
        out.push(PortEntry {
            protocol: proto,
            local_address: addr.to_string(),
            port,
            state: state.to_string(),
            pid: pid.parse().ok(),
            process: None,
            environment: "Windows".into(),
        });
    }
    out
}

/// Analyse `ss -tlnpH` (WSL).
pub fn parse_ss(text: &str, env: &str) -> Vec<PortEntry> {
    text.lines()
        .filter_map(|l| {
            let cols: Vec<&str> = l.split_whitespace().collect();
            if cols.len() < 4 {
                return None;
            }
            let (addr, port) = cols[3].rsplit_once(':')?;
            let process = cols
                .get(5)
                .and_then(|p| p.split('"').nth(1))
                .map(String::from);
            let pid = cols
                .get(5)
                .and_then(|p| p.split("pid=").nth(1))
                .and_then(|p| p.split([',', ')']).next())
                .and_then(|p| p.parse().ok());
            Some(PortEntry {
                protocol: "TCP".into(),
                local_address: addr.trim_matches(['[', ']']).to_string(),
                port: port.parse().ok()?,
                state: "LISTEN".into(),
                pid,
                process,
                environment: env.to_string(),
            })
        })
        .collect()
}

/// Ports en écoute côté Windows (TCP LISTENING + UDP).
pub async fn windows_ports(listening_only: bool) -> Result<Vec<PortEntry>> {
    if !cfg!(windows) {
        return Ok(vec![]);
    }
    let ex = devpilot_executor::WindowsExecutor::default();
    let out = ex
        .run(
            &CommandSpec::new("netstat")
                .arg("-ano")
                .timeout(Duration::from_secs(30)),
            &NullSink,
            &CancellationToken::new(),
        )
        .await?
        .into_result()?;
    let names = tokio::task::spawn_blocking(process_names)
        .await
        .unwrap_or_default();
    let mut ports: Vec<PortEntry> = parse_netstat(&out.stdout)
        .into_iter()
        .filter(|p| p.pid != Some(0))
        .filter(|p| !listening_only || p.state == "LISTENING" || p.protocol == "UDP")
        .map(|mut p| {
            p.process = p.pid.and_then(|pid| names.get(&pid).cloned());
            p
        })
        .collect();
    ports.sort_by_key(|p| (p.port, p.protocol.clone()));
    ports.dedup_by(|a, b| a.port == b.port && a.protocol == b.protocol && a.pid == b.pid);
    Ok(ports)
}

/// Ports en écoute dans une distribution WSL (ne démarre que la distribution demandée).
pub async fn wsl_ports(exec: &dyn CommandExecutor) -> Result<Vec<PortEntry>> {
    let out = exec
        .run(
            &CommandSpec::new("ss")
                .args(["-tlnpH"])
                .timeout(Duration::from_secs(20)),
            &NullSink,
            &CancellationToken::new(),
        )
        .await?
        .into_result()?;
    Ok(parse_ss(&out.stdout, &exec.environment().label()))
}

/// Vérifie si un port TCP local est libre.
pub async fn is_port_free(port: u16) -> bool {
    tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .is_ok()
}

const CRITICAL: &[&str] = &[
    "system",
    "idle",
    "registry",
    "smss.exe",
    "csrss.exe",
    "wininit.exe",
    "services.exe",
    "lsass.exe",
    "winlogon.exe",
    "svchost.exe",
    "dwm.exe",
    "lsaiso.exe",
    "fontdrvhost.exe",
    "memory compression",
    "msmpeng.exe",
    "wslservice.exe",
    "vmmem",
    "vmmemwsl",
    "com.docker.backend.exe",
];

pub fn is_critical(pid: u32, name: &str) -> bool {
    pid <= 4 || CRITICAL.contains(&name.to_ascii_lowercase().as_str())
}

/// Termine un processus (après confirmation). Les processus système critiques sont protégés.
pub async fn kill_process(pid: u32, confirmed: bool) -> Result<String> {
    let names = tokio::task::spawn_blocking(process_names)
        .await
        .unwrap_or_default();
    let name = names
        .get(&pid)
        .cloned()
        .ok_or_else(|| DevPilotError::Other(format!("processus {pid} introuvable")))?;
    if is_critical(pid, &name) {
        return Err(DevPilotError::Forbidden(format!(
            "{name} ({pid}) est un processus système protégé"
        )));
    }
    require_confirmation(
        Risk::Sensitive,
        confirmed,
        &format!("terminer {name} (PID {pid})"),
    )?;
    let ok = tokio::task::spawn_blocking(move || {
        let mut sys = System::new();
        sys.refresh_processes(ProcessesToUpdate::Some(&[Pid::from_u32(pid)]), true);
        sys.process(Pid::from_u32(pid))
            .map(|p| p.kill())
            .unwrap_or(false)
    })
    .await
    .unwrap_or(false);
    if ok {
        Ok(name)
    } else {
        Err(DevPilotError::Other(format!(
            "impossible de terminer {name} ({pid}) : droits insuffisants ?"
        )))
    }
}

/// Vérifie qu'un processus existe toujours (utilisé pour les processus suivis).
pub fn pid_alive(pid: u32) -> bool {
    let mut sys = System::new();
    sys.refresh_processes(ProcessesToUpdate::Some(&[Pid::from_u32(pid)]), true);
    sys.process(Pid::from_u32(pid)).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_netstat() {
        let t = "\nConnexions actives\n\n  Proto  Adresse locale         Adresse distante       État\n  TCP    0.0.0.0:8000           0.0.0.0:0              LISTENING       1234\n  TCP    [::]:5432              [::]:0                 LISTENING       42\n  TCP    127.0.0.1:50000        127.0.0.1:8000         ESTABLISHED     99\n  UDP    0.0.0.0:5353           *:*                                    77\n";
        let p = parse_netstat(t);
        assert_eq!(p.len(), 4);
        assert_eq!(p[0].port, 8000);
        assert_eq!(p[0].pid, Some(1234));
        assert_eq!(p[1].local_address, "[::]");
        assert_eq!(p[3].protocol, "UDP");
    }

    #[test]
    fn parses_ss() {
        let t = "LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:* users:((\"php\",pid=321,fd=4))\nLISTEN 0 511 [::1]:5173 [::]:*\n";
        let p = parse_ss(t, "WSL (Ubuntu)");
        assert_eq!(p[0].port, 8080);
        assert_eq!(p[0].process.as_deref(), Some("php"));
        assert_eq!(p[0].pid, Some(321));
        assert_eq!(p[1].local_address, "::1");
    }

    #[test]
    fn critical_processes_protected() {
        assert!(is_critical(4, "System"));
        assert!(is_critical(900, "LSASS.EXE"));
        assert!(!is_critical(900, "php.exe"));
    }

    #[tokio::test]
    async fn snapshot_has_real_values() {
        let s = snapshot().await;
        assert!(s.memory_total > 0 && s.cpu_count > 0);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(!is_port_free(port).await);
    }
}
