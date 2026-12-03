//! Workflows utilisateur (fichiers TOML) et Code Quality Center.

use crate::Engine;
use devpilot_config::{Execution, ProjectConfig};
use devpilot_core::{DevPilotError, Result};
use devpilot_executor::{executor_for, CancellationToken, CommandOutput};
use devpilot_workflow::{Workflow, WorkflowReport};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Duration;

const EXAMPLE_WORKFLOW: &str = r#"# Exemple de workflow DevPilot — modifiez-le librement.
name = "morning"
description = "Docker prêt, état Git et démarrage du projet actif"

[variables]
projet = ""

[[step]]
id = "docker"
type = "action"
action = "docker.ensure"
params = { allow_start = "true" }

[[step]]
id = "fetch"
type = "action"
action = "git.fetch"
project = "${projet}"
if = "var:projet"
continue_on_error = true
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowEntry {
    pub file: String,
    pub name: String,
    pub description: String,
    pub steps: usize,
    pub error: Option<String>,
}

impl Engine {
    fn workflow_dir(&self) -> Result<PathBuf> {
        let d = self.paths().workflows_dir();
        if !d.exists() {
            std::fs::create_dir_all(&d)?;
            std::fs::write(d.join("morning.toml"), EXAMPLE_WORKFLOW)?;
        }
        Ok(d)
    }

    pub fn list_workflows(&self) -> Result<Vec<WorkflowEntry>> {
        let mut out = Vec::new();
        for e in std::fs::read_dir(self.workflow_dir()?)?.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) != Some("toml") {
                continue;
            }
            let file = p
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            match std::fs::read_to_string(&p)
                .map_err(DevPilotError::from)
                .and_then(|t| Workflow::from_toml(&t))
            {
                Ok(w) => out.push(WorkflowEntry {
                    file,
                    name: w.name,
                    description: w.description,
                    steps: w.steps.len(),
                    error: None,
                }),
                Err(e) => out.push(WorkflowEntry {
                    name: file.clone(),
                    file,
                    description: String::new(),
                    steps: 0,
                    error: Some(e.to_string()),
                }),
            }
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    pub fn load_workflow(&self, name: &str) -> Result<Workflow> {
        let dir = self.workflow_dir()?;
        for e in self.list_workflows()? {
            if e.name.eq_ignore_ascii_case(name) || e.file.eq_ignore_ascii_case(name) {
                return Workflow::from_toml(&std::fs::read_to_string(
                    dir.join(format!("{}.toml", e.file)),
                )?);
            }
        }
        Err(DevPilotError::InvalidConfig(format!(
            "workflow introuvable : {name}"
        )))
    }

    pub fn save_workflow(&self, wf: &Workflow) -> Result<PathBuf> {
        wf.validate()?;
        let file = devpilot_core::slugify(&wf.name);
        if file.is_empty() {
            return Err(DevPilotError::InvalidConfig(
                "nom de workflow invalide".into(),
            ));
        }
        let p = self.workflow_dir()?.join(format!("{file}.toml"));
        std::fs::write(&p, wf.to_toml()?)?;
        Ok(p)
    }

    pub async fn run_workflow(
        &self,
        name: &str,
        dry_run: bool,
        vars: &BTreeMap<String, String>,
        cancel: &CancellationToken,
    ) -> Result<WorkflowReport> {
        let wf = self.load_workflow(name)?;
        let r =
            devpilot_workflow::run(&wf, self, self.sink().as_ref(), cancel, dry_run, vars).await?;
        if !dry_run {
            let _ = self.store().record_command(
                &r.run_id,
                None,
                &format!("workflow {}", wf.name),
                "DevPilot",
                Some(if r.success { 0 } else { 1 }),
                r.duration_ms,
            );
        }
        Ok(r)
    }
}

// ------------------------------------------------------------ Code Quality

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QualityTool {
    pub id: String,
    pub label: String,
    /// `true` : outil d'analyse ; les variantes modifiant le code ne sont pas lancées ici.
    pub read_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QualityResult {
    pub tool: String,
    pub success: bool,
    pub code: Option<i32>,
    pub duration_ms: u128,
    pub output: String,
}

fn tool_command(id: &str) -> Option<(&'static str, Vec<&'static str>, bool)> {
    // (programme, arguments, outil PHP ?) — toutes ces variantes sont en lecture seule.
    Some(match id {
        "phpunit" => ("php", vec!["vendor/bin/phpunit", "--colors=never"], true),
        "pest" => ("php", vec!["vendor/bin/pest", "--colors=never"], true),
        "phpstan" => (
            "php",
            vec![
                "vendor/bin/phpstan",
                "analyse",
                "--no-progress",
                "--no-interaction",
                "--error-format=table",
            ],
            true,
        ),
        "psalm" => ("php", vec!["vendor/bin/psalm", "--no-progress"], true),
        "php-cs-fixer" => (
            "php",
            vec![
                "vendor/bin/php-cs-fixer",
                "fix",
                "--dry-run",
                "--diff",
                "--no-interaction",
            ],
            true,
        ),
        "phpcs" => ("php", vec!["vendor/bin/phpcs", "--report=summary"], true),
        "rector" => (
            "php",
            vec![
                "vendor/bin/rector",
                "process",
                "--dry-run",
                "--no-progress-bar",
            ],
            true,
        ),
        "eslint" => ("npx", vec!["--no-install", "eslint", "."], false),
        "prettier" => (
            "npx",
            vec!["--no-install", "prettier", "--check", "."],
            false,
        ),
        "typescript" => ("npx", vec!["--no-install", "tsc", "--noEmit"], false),
        "biome" => ("npx", vec!["--no-install", "biome", "check", "."], false),
        _ => return None,
    })
}

impl Engine {
    pub fn quality_tools(&self, cfg: &ProjectConfig) -> Vec<QualityTool> {
        cfg.quality
            .tools
            .iter()
            .filter(|t| tool_command(t).is_some())
            .map(|t| QualityTool {
                id: t.clone(),
                label: t.clone(),
                read_only: true,
            })
            .collect()
    }

    pub async fn run_quality(
        &self,
        slug: &str,
        tools: Option<&[String]>,
        cancel: &CancellationToken,
    ) -> Result<Vec<QualityResult>> {
        let cfg = self.project(slug)?;
        let selected: Vec<String> = match tools {
            Some(t) if !t.is_empty() => t.to_vec(),
            _ => cfg.quality.tools.clone(),
        };
        if selected.is_empty() {
            return Err(DevPilotError::InvalidConfig(
                "aucun outil qualité détecté pour ce projet".into(),
            ));
        }
        let mut out = Vec::new();
        for tool in selected {
            let (program, args, php) = tool_command(&tool)
                .ok_or_else(|| DevPilotError::InvalidConfig(format!("outil inconnu : {tool}")))?;
            let args: Vec<String> = args.into_iter().map(String::from).collect();
            let res: Result<CommandOutput> = if php {
                self.php_target(&cfg)
                    .run(program, &args, self.sink().as_ref(), cancel)
                    .await
            } else {
                let env = cfg
                    .environment_for(if cfg.frontend.enabled {
                        cfg.frontend.execution
                    } else {
                        Execution::Project
                    })
                    .unwrap_or_else(|| cfg.environment());
                let spec = devpilot_executor::CommandSpec::new(program)
                    .args(args)
                    .cwd(crate::lifecycle::frontend_dir(&cfg))
                    .timeout(Duration::from_secs(1800))
                    .label(tool.clone());
                executor_for(&env)
                    .run(&spec, self.sink().as_ref(), cancel)
                    .await
            };
            match res {
                Ok(o) => {
                    self.record(Some(slug), &o);
                    out.push(QualityResult {
                        tool,
                        success: o.success(),
                        code: o.code,
                        duration_ms: o.duration_ms,
                        output: format!("{}{}", o.stdout, o.stderr),
                    });
                }
                Err(DevPilotError::Cancelled) => return Err(DevPilotError::Cancelled),
                Err(e) => out.push(QualityResult {
                    tool,
                    success: false,
                    code: None,
                    duration_ms: 0,
                    output: e.to_string(),
                }),
            }
        }
        Ok(out)
    }

    /// Exécute les tests du projet (PHPUnit/Pest puis script `test` du front si présent).
    pub async fn run_tests(
        &self,
        slug: &str,
        cancel: &CancellationToken,
    ) -> Result<Vec<QualityResult>> {
        let cfg = self.project(slug)?;
        let tools: Vec<String> = cfg
            .quality
            .tools
            .iter()
            .filter(|t| *t == "phpunit" || *t == "pest")
            .cloned()
            .collect();
        let mut res = if tools.is_empty() {
            vec![]
        } else {
            self.run_quality(slug, Some(&tools), cancel).await?
        };
        if cfg.frontend.enabled {
            let fs = Engine::fs_path(&cfg).join("package.json");
            let has_test = std::fs::read_to_string(fs)
                .ok()
                .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
                .is_some_and(|v| v["scripts"]["test"].is_string());
            if has_test {
                let env = cfg
                    .environment_for(cfg.frontend.execution)
                    .unwrap_or_else(|| cfg.environment());
                let spec = devpilot_symfony::frontend_spec(
                    &crate::lifecycle::frontend_dir(&cfg),
                    cfg.frontend.package_manager.program(),
                    "test",
                )?
                .timeout(Duration::from_secs(1800));
                let o = executor_for(&env)
                    .run(&spec, self.sink().as_ref(), cancel)
                    .await?;
                self.record(Some(slug), &o);
                res.push(QualityResult {
                    tool: "frontend test".into(),
                    success: o.success(),
                    code: o.code,
                    duration_ms: o.duration_ms,
                    output: format!("{}{}", o.stdout, o.stderr),
                });
            }
        }
        if res.is_empty() {
            return Err(DevPilotError::InvalidConfig(
                "aucune suite de tests détectée (phpunit, pest, script test)".into(),
            ));
        }
        Ok(res)
    }
}
