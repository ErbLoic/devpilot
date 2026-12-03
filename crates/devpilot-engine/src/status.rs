//! Vue d'ensemble (dashboard / `devpilot status`). Données réelles uniquement.

use crate::Engine;
use devpilot_core::Result;
use devpilot_docker::DockerStatus;
use devpilot_executor::wsl::WslStatus;
use devpilot_monitor::SystemSnapshot;
use devpilot_storage::{HistoryEntry, Notification};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Overview {
    pub version: String,
    pub projects: usize,
    pub running_projects: Vec<String>,
    pub containers_running: Option<usize>,
    pub containers_unhealthy: Option<usize>,
    pub containers_exited: Option<usize>,
    pub docker: DockerStatus,
    pub wsl: WslStatus,
    pub system: SystemSnapshot,
    pub listening_ports: usize,
    pub recent_commands: Vec<HistoryEntry>,
    pub notifications: Vec<Notification>,
    pub workday_active: bool,
}

impl Engine {
    pub async fn overview(&self) -> Result<Overview> {
        let docker = self.docker_default();
        let (docker_st, wsl, system, ports) = tokio::join!(
            docker.status(),
            devpilot_executor::wsl::status(),
            devpilot_monitor::snapshot(),
            devpilot_monitor::windows_ports(true),
        );
        let containers = if docker_st.daemon_running {
            docker.containers(true).await.ok()
        } else {
            None
        };
        let running = self.running_projects().await.unwrap_or_default();
        Ok(Overview {
            version: devpilot_core::VERSION.into(),
            projects: self.list_projects(false)?.len(),
            running_projects: running,
            containers_running: containers
                .as_ref()
                .map(|c| c.iter().filter(|x| x.state == "running").count()),
            containers_unhealthy: containers.as_ref().map(|c| {
                c.iter()
                    .filter(|x| x.health.as_deref() == Some("unhealthy"))
                    .count()
            }),
            containers_exited: containers
                .as_ref()
                .map(|c| c.iter().filter(|x| x.state == "exited").count()),
            docker: docker_st,
            wsl,
            system,
            listening_ports: ports.map(|p| p.len()).unwrap_or(0),
            recent_commands: self.store().recent_commands(10, None)?,
            notifications: self.store().notifications(10, true)?,
            workday_active: self.store().current_workday()?.is_some(),
        })
    }
}
