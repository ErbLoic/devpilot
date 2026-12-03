//! Docker Compose v2 (`docker compose`).

use crate::{parse_json_lines, Docker};
use devpilot_core::{DevPilotError, EventSink, Result};
use devpilot_executor::{CancellationToken, CommandOutput, CommandSpec};
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComposeService {
    pub service: String,
    pub name: String,
    pub state: String,
    pub health: String,
    pub publishers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServiceDependency {
    pub service: String,
    pub depends_on: Vec<String>,
}

#[derive(Clone)]
pub struct Compose {
    docker: Docker,
    dir: String,
    files: Vec<String>,
    profiles: Vec<String>,
    project_name: Option<String>,
}

impl Compose {
    pub(crate) fn new(
        docker: Docker,
        dir: &str,
        files: &[String],
        profiles: &[String],
        project_name: Option<&str>,
    ) -> Self {
        Self {
            docker,
            dir: dir.to_string(),
            files: files.to_vec(),
            profiles: profiles.to_vec(),
            project_name: project_name.map(String::from),
        }
    }

    /// `docker [--context] compose -f … --profile … <args>` exécuté dans le dossier du projet.
    pub fn spec<I, S>(&self, args: I) -> CommandSpec
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let mut s = self.docker.spec(["compose"]);
        for f in &self.files {
            s = s.args(["-f", f.as_str()]);
        }
        for p in &self.profiles {
            s = s.args(["--profile", p.as_str()]);
        }
        if let Some(n) = &self.project_name {
            s = s.args(["-p", n.as_str()]);
        }
        s.args(args)
            .cwd(self.dir.clone())
            .timeout(Duration::from_secs(1800))
            .label("docker compose")
    }

    fn validate_services(services: &[String]) -> Result<()> {
        for s in services {
            crate::validate_ref(s)?;
        }
        Ok(())
    }

    async fn stream(
        &self,
        spec: CommandSpec,
        sink: &dyn EventSink,
        cancel: &CancellationToken,
    ) -> Result<CommandOutput> {
        let out = self.docker.executor().run(&spec, sink, cancel).await?;
        out.into_result()
    }

    /// `up -d` (arrière-plan), avec `--build` optionnel pour un rebuild ciblé.
    pub async fn up(
        &self,
        services: &[String],
        build: bool,
        sink: &dyn EventSink,
        cancel: &CancellationToken,
    ) -> Result<CommandOutput> {
        Self::validate_services(services)?;
        let mut args = vec!["up".to_string(), "-d".into(), "--remove-orphans".into()];
        if build {
            args.push("--build".into());
        }
        args.extend(services.iter().cloned());
        self.stream(self.spec(args), sink, cancel).await
    }

    /// `down` sans `-v` : les volumes sont toujours conservés.
    pub async fn down(
        &self,
        sink: &dyn EventSink,
        cancel: &CancellationToken,
    ) -> Result<CommandOutput> {
        self.stream(self.spec(["down"]), sink, cancel).await
    }

    pub async fn simple(
        &self,
        verb: &str,
        services: &[String],
        sink: &dyn EventSink,
        cancel: &CancellationToken,
    ) -> Result<CommandOutput> {
        if !["start", "stop", "restart", "pull", "build"].contains(&verb) {
            return Err(DevPilotError::Forbidden(format!(
                "action compose inconnue : {verb}"
            )));
        }
        Self::validate_services(services)?;
        let mut args = vec![verb.to_string()];
        args.extend(services.iter().cloned());
        self.stream(self.spec(args), sink, cancel).await
    }

    pub async fn ps(&self) -> Result<Vec<ComposeService>> {
        let out = self
            .docker
            .run(
                self.spec(["ps", "--all", "--format", "json"])
                    .timeout(Duration::from_secs(60)),
            )
            .await?;
        let out = out.into_result()?;
        let raw: Vec<serde_json::Value> = parse_json_lines(&out.stdout);
        Ok(raw
            .into_iter()
            .map(|v| ComposeService {
                service: v["Service"].as_str().unwrap_or_default().into(),
                name: v["Name"].as_str().unwrap_or_default().into(),
                state: v["State"].as_str().unwrap_or_default().into(),
                health: v["Health"].as_str().unwrap_or_default().into(),
                publishers: v["Publishers"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter(|p| p["PublishedPort"].as_u64().unwrap_or(0) > 0)
                            .map(|p| format!("{}->{}", p["PublishedPort"], p["TargetPort"]))
                            .fold(Vec::new(), |mut acc: Vec<String>, x| {
                                // IPv4 et IPv6 publient le même port : une seule entrée.
                                if !acc.contains(&x) {
                                    acc.push(x);
                                }
                                acc
                            })
                    })
                    .unwrap_or_default(),
            })
            .collect())
    }

    /// Configuration résolue (`compose config --format json`) : services et dépendances.
    pub async fn config(&self) -> Result<serde_json::Value> {
        let out = self
            .docker
            .run(
                self.spec(["config", "--format", "json"])
                    .timeout(Duration::from_secs(60)),
            )
            .await?;
        let out = out.into_result()?;
        Ok(serde_json::from_str(&out.stdout)?)
    }

    pub async fn dependencies(&self) -> Result<Vec<ServiceDependency>> {
        let cfg = self.config().await?;
        Ok(dependencies_from_config(&cfg))
    }

    pub async fn logs(&self, services: &[String], tail: usize) -> Result<String> {
        Self::validate_services(services)?;
        let mut args = vec![
            "logs".to_string(),
            "--no-color".into(),
            "--tail".into(),
            tail.to_string(),
        ];
        args.extend(services.iter().cloned());
        let out = self
            .docker
            .run(self.spec(args).timeout(Duration::from_secs(60)))
            .await?;
        Ok(out.into_result()?.stdout)
    }

    pub fn follow_logs_spec(&self, services: &[String]) -> Result<CommandSpec> {
        Self::validate_services(services)?;
        let mut args = vec![
            "logs".to_string(),
            "--follow".into(),
            "--no-color".into(),
            "--tail".into(),
            "200".into(),
        ];
        args.extend(services.iter().cloned());
        Ok(self.spec(args).timeout(Duration::from_secs(u64::MAX / 4)))
    }

    /// `compose exec -T <service> <cmd…>` (non interactif).
    pub fn exec_spec(&self, service: &str, command: &[String]) -> Result<CommandSpec> {
        crate::validate_ref(service)?;
        let mut args = vec!["exec".to_string(), "-T".into(), service.to_string()];
        args.extend(command.iter().cloned());
        Ok(self.spec(args))
    }
}

pub fn dependencies_from_config(cfg: &serde_json::Value) -> Vec<ServiceDependency> {
    let Some(services) = cfg.get("services").and_then(|s| s.as_object()) else {
        return vec![];
    };
    let mut out: Vec<ServiceDependency> = services
        .iter()
        .map(|(name, def)| {
            let depends_on = match def.get("depends_on") {
                Some(serde_json::Value::Object(m)) => m.keys().cloned().collect(),
                Some(serde_json::Value::Array(a)) => a
                    .iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect(),
                _ => vec![],
            };
            ServiceDependency {
                service: name.clone(),
                depends_on,
            }
        })
        .collect();
    out.sort_by(|a, b| a.service.cmp(&b.service));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn compose_command_is_structured() {
        let d = Docker::new(
            Arc::new(devpilot_executor::WindowsExecutor::default()),
            Some("default".into()),
        );
        let c = d.compose(
            r"C:\Dev\shop",
            &["compose.yaml".into(), "compose.override.yaml".into()],
            &["debug".into()],
            None,
        );
        let s = c.spec(["up", "-d", "php"]);
        assert_eq!(s.program, "docker");
        assert_eq!(
            s.args,
            [
                "--context",
                "default",
                "compose",
                "-f",
                "compose.yaml",
                "-f",
                "compose.override.yaml",
                "--profile",
                "debug",
                "up",
                "-d",
                "php"
            ]
        );
        assert_eq!(s.cwd.as_deref(), Some(r"C:\Dev\shop"));
    }

    #[test]
    fn deps_from_config() {
        let cfg = serde_json::json!({"services": {
            "php": {"depends_on": {"database": {"condition": "service_healthy"}}},
            "database": {}
        }});
        let d = dependencies_from_config(&cfg);
        assert_eq!(d[1].service, "php");
        assert_eq!(d[1].depends_on, ["database"]);
    }
}
