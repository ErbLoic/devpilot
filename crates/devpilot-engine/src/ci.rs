//! Lecture de la configuration CI d'un projet (`.gitlab-ci.yml` ou
//! `.github/workflows/*.yml`). Lecture seule : DevPilot ne modifie jamais la CI
//! et ne récupère aucun secret CI/CD.

use crate::github::Forge;
use crate::Engine;
use devpilot_core::{DevPilotError, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CiJob {
    pub name: String,
    pub stage: String,
    pub needs: Vec<String>,
    pub when: Option<String>,
    /// Fichier source (workflow GitHub).
    pub file: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CiOverview {
    pub forge: Option<Forge>,
    pub files: Vec<(String, String)>,
    pub stages: Vec<String>,
    pub jobs: Vec<CiJob>,
    pub includes: Vec<String>,
    /// Variables référencées (`$VAR`, `${{ secrets.X }}`…) — noms uniquement.
    pub variables: Vec<String>,
    pub triggers: Vec<String>,
    /// Résultat GitLab CI Lint (si un compte GitLab est configuré).
    pub lint: Option<serde_json::Value>,
    pub lint_error: Option<String>,
}

fn indent(l: &str) -> usize {
    l.len() - l.trim_start().len()
}

fn list_value(v: &str) -> Vec<String> {
    v.trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .split(',')
        .map(|x| x.trim().trim_matches(['\'', '"']).to_string())
        .filter(|x| !x.is_empty())
        .collect()
}

/// Variables référencées dans un texte CI (noms uniquement, jamais de valeurs).
pub fn referenced_variables(text: &str) -> Vec<String> {
    let re = regex::Regex::new(r"\$\{\{\s*(?:secrets|vars|env)\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}|\$\{?([A-Z_][A-Z0-9_]{2,})\}?").unwrap();
    let mut out = BTreeSet::new();
    for c in re.captures_iter(text) {
        if let Some(m) = c.get(1).or(c.get(2)) {
            out.insert(m.as_str().to_string());
        }
    }
    out.into_iter().collect()
}

/// Analyse légère d'un `.gitlab-ci.yml` (sans évaluer les includes ni les ancres).
pub fn parse_gitlab_ci(text: &str) -> (Vec<String>, Vec<CiJob>, Vec<String>) {
    const RESERVED: &[&str] = &[
        "stages",
        "variables",
        "include",
        "default",
        "workflow",
        "image",
        "services",
        "cache",
        "before_script",
        "after_script",
    ];
    let mut stages = Vec::new();
    let mut jobs: Vec<CiJob> = Vec::new();
    let mut includes = Vec::new();
    let mut section = String::new();
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if indent(line) == 0 {
            let key = t.split(':').next().unwrap_or("").trim().to_string();
            section = key.clone();
            let rest = t.split_once(':').map(|(_, v)| v.trim()).unwrap_or("");
            if key == "stages" && rest.starts_with('[') {
                stages = list_value(rest);
            } else if key == "include" && !rest.is_empty() {
                includes.push(rest.trim_matches(['\'', '"']).to_string());
            } else if !RESERVED.contains(&key.as_str()) && !key.starts_with('.') && t.ends_with(':')
            {
                jobs.push(CiJob {
                    name: key,
                    stage: "test".into(),
                    needs: vec![],
                    when: None,
                    file: None,
                });
            }
            continue;
        }
        if section == "stages" {
            if let Some(s) = t.strip_prefix("- ") {
                stages.push(s.trim().trim_matches(['\'', '"']).to_string());
            }
        } else if section == "include" {
            for k in [
                "- local:",
                "- project:",
                "- template:",
                "- remote:",
                "- component:",
                "local:",
                "project:",
                "template:",
                "remote:",
                "component:",
                "- ",
            ] {
                if let Some(v) = t.strip_prefix(k) {
                    let v = v.trim().trim_matches(['\'', '"']);
                    if !v.is_empty() && !v.ends_with(':') {
                        includes.push(v.to_string());
                    }
                    break;
                }
            }
        } else if let Some(job) = jobs.last_mut().filter(|j| j.name == section) {
            if indent(line) <= 4 {
                if let Some(v) = t.strip_prefix("stage:") {
                    job.stage = v.trim().trim_matches(['\'', '"']).to_string();
                } else if let Some(v) = t.strip_prefix("when:") {
                    job.when = Some(v.trim().to_string());
                } else if let Some(v) = t.strip_prefix("needs:") {
                    job.needs = list_value(v);
                }
            }
        }
    }
    if stages.is_empty() {
        stages = vec!["build".into(), "test".into(), "deploy".into()];
    }
    (stages, jobs, includes)
}

/// Analyse légère d'un workflow GitHub Actions : déclencheurs et jobs (`needs`).
pub fn parse_github_workflow(text: &str, file: &str) -> (Vec<String>, Vec<CiJob>) {
    let mut triggers = Vec::new();
    let mut jobs: Vec<CiJob> = Vec::new();
    let mut section = String::new();
    let mut job_indent: Option<usize> = None;
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        let ind = indent(line);
        if ind == 0 {
            let (k, v) = t.split_once(':').unwrap_or((t, ""));
            section = k.trim().trim_matches(['\'', '"']).to_string();
            job_indent = None;
            if section == "on" && !v.trim().is_empty() {
                triggers.extend(list_value(v));
            }
            continue;
        }
        if section == "on" {
            if ind == 2 {
                let k = t
                    .trim_start_matches("- ")
                    .split(':')
                    .next()
                    .unwrap_or("")
                    .trim();
                if !k.is_empty() {
                    triggers.push(k.to_string());
                }
            }
        } else if section == "jobs" {
            let ji = *job_indent.get_or_insert(ind);
            if ind == ji && t.ends_with(':') {
                let name = t.trim_end_matches(':').trim().to_string();
                jobs.push(CiJob {
                    name,
                    stage: file.to_string(),
                    needs: vec![],
                    when: None,
                    file: Some(file.to_string()),
                });
            } else if let Some(j) = jobs.last_mut() {
                if ind == ji + 2 {
                    if let Some(v) = t.strip_prefix("needs:") {
                        j.needs = list_value(v);
                    } else if let Some(v) = t.strip_prefix("environment:") {
                        j.when = Some(format!("environnement {}", v.trim()));
                    }
                }
            }
        }
    }
    (triggers, jobs)
}

impl Engine {
    pub async fn ci_overview(&self, slug: &str, lint: bool) -> Result<CiOverview> {
        let cfg = self.project(slug)?;
        let fs = Engine::fs_path(&cfg);
        let forge = self.forge_of(&cfg).await;
        let mut ov = CiOverview {
            forge,
            files: vec![],
            stages: vec![],
            jobs: vec![],
            includes: vec![],
            variables: vec![],
            triggers: vec![],
            lint: None,
            lint_error: None,
        };
        let gitlab_file = fs.join(".gitlab-ci.yml");
        let gh_dir = fs.join(".github").join("workflows");
        if gitlab_file.exists() {
            let text = std::fs::read_to_string(&gitlab_file)?;
            let (stages, jobs, includes) = parse_gitlab_ci(&text);
            ov.stages = stages;
            ov.jobs = jobs;
            ov.includes = includes;
            ov.variables = referenced_variables(&text);
            if lint && !self.store().gitlab_accounts()?.is_empty() {
                match self.gitlab_project_of(&cfg).await {
                    Ok((c, p)) => match c.ci_lint(&p, &text).await {
                        Ok(v) => ov.lint = Some(v),
                        Err(e) => ov.lint_error = Some(e.to_string()),
                    },
                    Err(e) => ov.lint_error = Some(e.to_string()),
                }
            }
            ov.files.push((".gitlab-ci.yml".into(), text));
        }
        if gh_dir.is_dir() {
            let mut vars = BTreeSet::from_iter(ov.variables.drain(..));
            let mut entries: Vec<_> = std::fs::read_dir(&gh_dir)?
                .flatten()
                .map(|e| e.path())
                .filter(|p| matches!(p.extension().and_then(|x| x.to_str()), Some("yml" | "yaml")))
                .collect();
            entries.sort();
            for p in entries {
                let name = p
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
                let text = std::fs::read_to_string(&p)?;
                let (triggers, jobs) = parse_github_workflow(&text, &name);
                ov.stages.push(name.clone());
                ov.jobs.extend(jobs);
                for t in triggers {
                    if !ov.triggers.contains(&t) {
                        ov.triggers.push(t);
                    }
                }
                vars.extend(referenced_variables(&text));
                ov.files.push((format!(".github/workflows/{name}"), text));
            }
            ov.variables = vars.into_iter().collect();
        }
        if ov.files.is_empty() {
            return Err(DevPilotError::InvalidConfig(
                "aucune configuration CI (.gitlab-ci.yml ou .github/workflows) dans ce projet"
                    .into(),
            ));
        }
        Ok(ov)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gitlab_ci_parsing() {
        let y = "include:\n  - local: ci/common.yml\n  - template: Security/SAST.gitlab-ci.yml\nstages:\n  - build\n  - test\n  - deploy\nvariables:\n  APP_ENV: test\n.base: &base\n  image: php\nbuild:\n  stage: build\n  script: composer install\nphpunit:\n  stage: test\n  needs: [build]\n  script: vendor/bin/phpunit --db $DATABASE_URL\ndeploy_prod:\n  stage: deploy\n  when: manual\n  script: ./deploy.sh $DEPLOY_TOKEN\n";
        let (s, j, i) = parse_gitlab_ci(y);
        assert_eq!(s, ["build", "test", "deploy"]);
        assert_eq!(
            j.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(),
            ["build", "phpunit", "deploy_prod"]
        );
        assert_eq!(j[1].needs, ["build"]);
        assert_eq!(j[2].when.as_deref(), Some("manual"));
        assert_eq!(i, ["ci/common.yml", "Security/SAST.gitlab-ci.yml"]);
        assert_eq!(referenced_variables(y), ["DATABASE_URL", "DEPLOY_TOKEN"]);
    }

    #[test]
    fn github_workflow_parsing() {
        let y = "name: CI\non:\n  push:\n    branches: [main]\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ${{ secrets.API_KEY }}\n  deploy:\n    needs: [test]\n    environment: production\n    runs-on: ubuntu-latest\n";
        let (t, j) = parse_github_workflow(y, "ci.yml");
        assert_eq!(t, ["push", "pull_request"]);
        assert_eq!(j.len(), 2);
        assert_eq!(j[1].needs, ["test"]);
        assert_eq!(j[1].when.as_deref(), Some("environnement production"));
        assert_eq!(referenced_variables(y), ["API_KEY"]);
    }
}
