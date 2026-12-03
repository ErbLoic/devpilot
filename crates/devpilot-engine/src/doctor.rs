//! Project Doctor : diagnostic d'un projet.
//! Aucune correction n'est appliquée sans action explicite (`run_fix`).

use crate::lifecycle::frontend_dir;
use crate::Engine;
use devpilot_config::{Execution, ProjectConfig};
use devpilot_core::{DevPilotError, NullSink, Result};
use devpilot_executor::{
    executor_for, CancellationToken, CommandExecutor, CommandOutput, CommandSpec,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CheckStatus {
    Ok,
    Warning,
    Error,
    NotApplicable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Check {
    pub id: String,
    pub title: String,
    pub status: CheckStatus,
    pub message: String,
    pub cause: Option<String>,
    pub solution: Option<String>,
    /// Identifiant d'une correction sûre exécutable via `run_fix`.
    pub fix: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DoctorReport {
    pub project: String,
    pub environment: String,
    pub checks: Vec<Check>,
    pub errors: usize,
    pub warnings: usize,
}

fn check(id: &str, title: &str, status: CheckStatus, message: impl Into<String>) -> Check {
    Check {
        id: id.into(),
        title: title.into(),
        status,
        message: message.into(),
        cause: None,
        solution: None,
        fix: None,
    }
}

impl Check {
    fn why(mut self, cause: &str, solution: &str) -> Self {
        self.cause = Some(cause.into());
        self.solution = Some(solution.into());
        self
    }
    fn fix(mut self, f: &str) -> Self {
        self.fix = Some(f.into());
        self
    }
}

async fn version_of(ex: &Arc<dyn CommandExecutor>, program: &str, args: &[&str]) -> Option<String> {
    let spec = CommandSpec::new(program)
        .args(args.iter().copied())
        .timeout(Duration::from_secs(30));
    let out = ex
        .run(&spec, &NullSink, &CancellationToken::new())
        .await
        .ok()?;
    out.success()
        .then(|| out.stdout.lines().next().unwrap_or("").trim().to_string())
}

/// Évalue une contrainte simple (`>=8.2`, `^8.1`, `~8.3`, `8.2.*`) face à une version.
pub fn satisfies(version: &str, constraint: &str) -> Option<bool> {
    let parse = |s: &str| -> Option<(u32, u32)> {
        let mut it = s.trim().trim_start_matches(['v', 'V']).split('.');
        Some((
            it.next()?.trim().parse().ok()?,
            it.next()
                .unwrap_or("0")
                .trim_end_matches(".*")
                .trim_end_matches('*')
                .parse()
                .unwrap_or(0),
        ))
    };
    let v = parse(version)?;
    let mut any = false;
    for alt in constraint.split("||") {
        let mut all = true;
        for part in alt.split_whitespace().flat_map(|p| p.split(',')) {
            let part = part.trim();
            if part.is_empty() {
                continue;
            }
            let ok = if let Some(r) = part.strip_prefix(">=") {
                v >= parse(r)?
            } else if let Some(r) = part.strip_prefix('>') {
                v > parse(r)?
            } else if let Some(r) = part.strip_prefix("<=") {
                v <= parse(r)?
            } else if let Some(r) = part.strip_prefix('<') {
                v < parse(r)?
            } else if let Some(r) = part.strip_prefix('^') {
                let c = parse(r)?;
                v.0 == c.0 && v >= c
            } else if let Some(r) = part.strip_prefix('~') {
                let c = parse(r)?;
                v.0 == c.0 && v >= c
            } else {
                let c = parse(part)?;
                v.0 == c.0 && (part.matches('.').count() == 0 || v.1 == c.1)
            };
            all &= ok;
        }
        any |= all;
    }
    Some(any)
}

impl Engine {
    pub async fn doctor(&self, slug: &str) -> Result<DoctorReport> {
        let cfg = self.project(slug)?;
        let mut checks = Vec::new();
        let ex = self.executor(&cfg);
        let fs = Engine::fs_path(&cfg);

        // Environnement / WSL
        if let devpilot_core::ExecEnvironment::Wsl { distribution } = cfg.environment() {
            let st = devpilot_executor::wsl::status().await;
            let found = distribution
                .as_ref()
                .map(|d| st.distributions.iter().any(|x| &x.name == d))
                .unwrap_or(st.installed);
            checks.push(if found {
                check(
                    "wsl",
                    "Distribution WSL",
                    CheckStatus::Ok,
                    distribution.clone().unwrap_or_else(|| "défaut".into()),
                )
            } else {
                check(
                    "wsl",
                    "Distribution WSL",
                    CheckStatus::Error,
                    format!("distribution {:?} introuvable", distribution),
                )
                .why(
                    "WSL absent ou distribution non installée.",
                    "Vérifiez `wsl --list --verbose` et le champ distribution du projet.",
                )
            });
        }

        checks.push(if fs.is_dir() {
            check(
                "path",
                "Dossier du projet",
                CheckStatus::Ok,
                fs.display().to_string(),
            )
        } else {
            check(
                "path",
                "Dossier du projet",
                CheckStatus::Error,
                format!("{} introuvable", fs.display()),
            )
            .why(
                "Le dossier a été déplacé, supprimé, ou la distribution WSL est arrêtée.",
                "Corrigez le chemin dans la configuration du projet.",
            )
        });

        // Outils
        let git = ex.which("git").await;
        checks.push(match git {
            Some(p) => check("git", "Git", CheckStatus::Ok, p),
            None => check(
                "git",
                "Git",
                CheckStatus::Warning,
                format!("git introuvable dans {}", ex.environment()),
            )
            .why(
                "Git n'est pas installé dans cet environnement.",
                "Installez Git dans l'environnement du projet.",
            ),
        });

        let php_local = cfg.symfony.enabled && cfg.symfony.execution != Execution::Docker;
        if php_local
            || (fs.join("composer.json").exists() && cfg.symfony.execution != Execution::Docker)
        {
            let pex = executor_for(
                &cfg.environment_for(cfg.symfony.execution)
                    .unwrap_or_else(|| cfg.environment()),
            );
            match version_of(&pex, "php", &["-r", "echo PHP_VERSION;"]).await {
                Some(v) => {
                    let mut c = check("php", "PHP", CheckStatus::Ok, v.clone());
                    if let Some(req) = &cfg.project.php_version {
                        match satisfies(&v, req) {
                            Some(true) => c.message = format!("{v} (requis {req})"),
                            Some(false) => {
                                c = check("php", "PHP", CheckStatus::Error, format!("{v} ne satisfait pas {req}"))
                                    .why("Version de PHP incompatible avec composer.json.", "Installez ou sélectionnez une version compatible de PHP.")
                            }
                            None => c.message = format!("{v} (contrainte {req} non évaluée)"),
                        }
                    }
                    checks.push(c);
                }
                None => checks.push(
                    check("php", "PHP", CheckStatus::Error, format!("php introuvable dans {}", pex.environment()))
                        .why("PHP n'est pas installé ou n'est pas dans le PATH.", "Installez PHP ou exécutez Symfony via Docker (symfony.execution = \"docker\")."),
                ),
            }
            checks.push(
                match version_of(&pex, "composer", &["--version", "--no-ansi"]).await {
                    Some(v) => check("composer", "Composer", CheckStatus::Ok, v),
                    None => check(
                        "composer",
                        "Composer",
                        CheckStatus::Warning,
                        "composer introuvable",
                    )
                    .why(
                        "Composer n'est pas installé dans cet environnement.",
                        "Installez Composer (getcomposer.org).",
                    ),
                },
            );
            // Extensions manquantes
            if let Ok(text) = std::fs::read_to_string(fs.join("composer.json")) {
                if let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) {
                    if let Ok(info) =
                        devpilot_symfony::php_info(&self.php_target(&cfg), Some(&json)).await
                    {
                        checks.push(if info.missing_extensions.is_empty() {
                            check(
                                "php-ext",
                                "Extensions PHP",
                                CheckStatus::Ok,
                                format!("{} extensions chargées", info.extensions.len()),
                            )
                        } else {
                            check(
                                "php-ext",
                                "Extensions PHP",
                                CheckStatus::Error,
                                format!("manquantes : {}", info.missing_extensions.join(", ")),
                            )
                            .why(
                                "composer.json exige des extensions non chargées.",
                                "Activez-les dans php.ini ou installez les paquets correspondants.",
                            )
                        });
                    }
                }
            }
        }
        if fs.join("composer.json").exists() {
            checks.push(if fs.join("vendor").is_dir() {
                check(
                    "vendor",
                    "Dépendances Composer",
                    CheckStatus::Ok,
                    "vendor/ présent",
                )
            } else {
                check(
                    "vendor",
                    "Dépendances Composer",
                    CheckStatus::Error,
                    "vendor/ absent",
                )
                .why(
                    "Les dépendances n'ont pas été installées.",
                    "Exécutez `composer install`.",
                )
                .fix("composer.install")
            });
        }

        if cfg.frontend.enabled {
            let fex = executor_for(
                &cfg.environment_for(cfg.frontend.execution)
                    .unwrap_or_else(|| cfg.environment()),
            );
            checks.push(match version_of(&fex, "node", &["--version"]).await {
                Some(v) => {
                    let mut c = check("node", "Node.js", CheckStatus::Ok, v.clone());
                    if let Some(req) = &cfg.project.node_version {
                        if satisfies(&v, req) == Some(false) {
                            c = check(
                                "node",
                                "Node.js",
                                CheckStatus::Warning,
                                format!("{v} ne satisfait pas {req}"),
                            )
                            .why(
                                "Version de Node.js différente de engines.node.",
                                "Utilisez un gestionnaire de versions (nvm, fnm, volta).",
                            );
                        }
                    }
                    c
                }
                None => check(
                    "node",
                    "Node.js",
                    CheckStatus::Error,
                    format!("node introuvable dans {}", fex.environment()),
                )
                .why(
                    "Node.js n'est pas installé dans cet environnement.",
                    "Installez Node.js.",
                ),
            });
            let pm = cfg.frontend.package_manager.program();
            if fex.which(pm).await.is_none() {
                checks.push(
                    check(
                        "pm",
                        "Gestionnaire de paquets",
                        CheckStatus::Error,
                        format!("{pm} introuvable"),
                    )
                    .why(
                        "Le gestionnaire de paquets du projet n'est pas installé.",
                        "Installez-le (ex. `corepack enable`).",
                    ),
                );
            }
            let dir = Engine::fs_path(&ProjectConfig {
                project: devpilot_config::ProjectSection {
                    path: frontend_dir(&cfg),
                    ..cfg.project.clone()
                },
                ..cfg.clone()
            });
            checks.push(if dir.join("node_modules").is_dir() {
                check(
                    "node_modules",
                    "Dépendances front",
                    CheckStatus::Ok,
                    "node_modules/ présent",
                )
            } else {
                check(
                    "node_modules",
                    "Dépendances front",
                    CheckStatus::Error,
                    "node_modules/ absent",
                )
                .why(
                    "Les dépendances JavaScript n'ont pas été installées.",
                    &format!("Exécutez `{pm} install`."),
                )
                .fix("frontend.install")
            });
        }

        // .env
        if cfg.symfony.enabled {
            checks.push(if fs.join(".env").exists() {
                check("env", "Fichier .env", CheckStatus::Ok, ".env présent")
            } else {
                check("env", "Fichier .env", CheckStatus::Warning, ".env absent").why(
                    "Symfony attend un fichier .env.",
                    "Créez-le à partir de .env.dist ou de la documentation du projet.",
                )
            });
        }

        // Docker
        let mut docker_up = false;
        if cfg.docker.enabled {
            let docker = self.docker_for(&cfg);
            let st = docker.status().await;
            docker_up = st.daemon_running;
            checks.push(if st.daemon_running {
                check(
                    "docker",
                    "Docker",
                    CheckStatus::Ok,
                    format!("serveur {}", st.server_version.unwrap_or_default()),
                )
            } else if st.cli_installed {
                let mut c = check(
                    "docker",
                    "Docker",
                    CheckStatus::Error,
                    st.error.unwrap_or_else(|| "daemon arrêté".into()),
                )
                .why(
                    "Le daemon Docker ne répond pas.",
                    "Démarrez Docker Desktop.",
                );
                if st.desktop_installed {
                    c = c.fix("docker.desktop_start");
                }
                c
            } else {
                check(
                    "docker",
                    "Docker",
                    CheckStatus::Error,
                    "CLI Docker introuvable",
                )
                .why(
                    "Docker n'est pas installé dans cet environnement.",
                    "Installez Docker Desktop ou activez son intégration WSL.",
                )
            });
            for f in &cfg.docker.compose_files {
                if !fs.join(f).exists() {
                    checks.push(
                        check(
                            "compose-file",
                            "Fichier Compose",
                            CheckStatus::Error,
                            format!("{f} introuvable"),
                        )
                        .why(
                            "Fichier Compose référencé mais absent.",
                            "Corrigez docker.compose_files.",
                        ),
                    );
                }
            }
            if docker_up {
                let compose = self.compose_for(&cfg);
                let spec = compose
                    .spec(["config", "--quiet"])
                    .timeout(Duration::from_secs(60));
                let ok: Option<CommandOutput> = ex
                    .run(&spec, &NullSink, &CancellationToken::new())
                    .await
                    .ok();
                checks.push(match ok {
                    Some(o) if o.success() => check(
                        "compose-config",
                        "Configuration Compose",
                        CheckStatus::Ok,
                        "valide",
                    ),
                    Some(o) => check(
                        "compose-config",
                        "Configuration Compose",
                        CheckStatus::Error,
                        o.stderr.lines().next().unwrap_or("invalide").to_string(),
                    )
                    .why(
                        "`docker compose config` signale une erreur.",
                        "Corrigez le fichier Compose.",
                    ),
                    None => check(
                        "compose-config",
                        "Configuration Compose",
                        CheckStatus::Warning,
                        "non vérifiée",
                    ),
                });
                if let Ok(services) = compose.ps().await {
                    let bad: Vec<String> = services
                        .iter()
                        .filter(|s| s.state != "running" || s.health == "unhealthy")
                        .map(|s| {
                            format!(
                                "{} ({}{})",
                                s.service,
                                s.state,
                                if s.health.is_empty() {
                                    String::new()
                                } else {
                                    format!(", {}", s.health)
                                }
                            )
                        })
                        .collect();
                    checks.push(if services.is_empty() {
                        check(
                            "containers",
                            "Conteneurs",
                            CheckStatus::Warning,
                            "aucun conteneur créé",
                        )
                        .why("Le projet n'a pas été démarré.", "Démarrez le projet.")
                    } else if bad.is_empty() {
                        check(
                            "containers",
                            "Conteneurs",
                            CheckStatus::Ok,
                            format!("{} services actifs", services.len()),
                        )
                    } else {
                        check(
                            "containers",
                            "Conteneurs",
                            CheckStatus::Warning,
                            bad.join(", "),
                        )
                        .why(
                            "Des services sont arrêtés ou en mauvaise santé.",
                            "Consultez les logs des services concernés.",
                        )
                    });
                }
            }
        }

        // Ports
        let running = self
            .running_projects()
            .await
            .unwrap_or_default()
            .contains(&slug.to_string());
        if !cfg.project.ports.is_empty() && !running {
            let ports = devpilot_monitor::windows_ports(true)
                .await
                .unwrap_or_default();
            for p in &cfg.project.ports {
                if let Some(owner) = ports.iter().find(|x| x.port == *p && x.protocol == "TCP") {
                    checks.push(
                        check(
                            "port",
                            &format!("Port {p}"),
                            CheckStatus::Warning,
                            format!(
                                "occupé par {} (PID {})",
                                owner.process.clone().unwrap_or("?".into()),
                                owner.pid.unwrap_or(0)
                            ),
                        )
                        .why(
                            "Un autre processus utilise ce port.",
                            "Arrêtez ce processus (System › Ports) ou changez le port du projet.",
                        ),
                    );
                }
            }
        }

        // Migrations
        if cfg.symfony.enabled
            && (cfg.symfony.execution != Execution::Docker || docker_up)
            && fs.join("vendor").is_dir()
        {
            if let Ok(sf) = self.symfony_for(&cfg) {
                match tokio::time::timeout(Duration::from_secs(60), sf.migrations_status()).await {
                    Ok(Ok(text)) => {
                        let pending = text
                            .lines()
                            .find(|l| l.contains("New Migrations") || l.contains("Nouvelles"));
                        let n: Option<u32> = pending.and_then(|l| {
                            l.split(|c: char| !c.is_ascii_digit())
                                .rfind(|s| !s.is_empty())
                                .and_then(|s| s.parse().ok())
                        });
                        checks.push(match n {
                            Some(0) | None => check("migrations", "Migrations Doctrine", CheckStatus::Ok, "à jour"),
                            Some(n) => check("migrations", "Migrations Doctrine", CheckStatus::Warning, format!("{n} migration(s) en attente"))
                                .why("Des migrations n'ont pas été exécutées.", "Exécutez-les depuis Symfony › Doctrine après vérification (action confirmée)."),
                        });
                    }
                    Ok(Err(e)) => {
                        let msg = e.to_string();
                        if !msg.contains("not defined") && !msg.contains("There are no commands") {
                            checks.push(check("migrations", "Migrations Doctrine", CheckStatus::Warning, msg)
                                .why("Impossible de lire l'état des migrations (base de données injoignable ?).", "Vérifiez DATABASE_URL et que la base est démarrée."));
                        }
                    }
                    Err(_) => checks.push(check(
                        "migrations",
                        "Migrations Doctrine",
                        CheckStatus::Warning,
                        "délai dépassé",
                    )),
                }
            }
        }

        // URLs
        if running {
            for url in &cfg.health.urls {
                checks.push(match devpilot_workflow::check_http(url, None).await {
                    Ok(m) => check("url", "URL locale", CheckStatus::Ok, m),
                    Err(e) => check("url", "URL locale", CheckStatus::Warning, e.to_string()).why(
                        "L'application ne répond pas.",
                        "Consultez les logs du serveur web.",
                    ),
                });
            }
        }

        let errors = checks
            .iter()
            .filter(|c| c.status == CheckStatus::Error)
            .count();
        let warnings = checks
            .iter()
            .filter(|c| c.status == CheckStatus::Warning)
            .count();
        Ok(DoctorReport {
            project: slug.into(),
            environment: cfg.environment().label(),
            checks,
            errors,
            warnings,
        })
    }

    /// Applique une correction proposée par le Doctor. Action explicite et confirmée.
    pub async fn run_fix(
        &self,
        slug: &str,
        fix: &str,
        confirmed: bool,
        cancel: &CancellationToken,
    ) -> Result<String> {
        devpilot_security::require_confirmation(
            devpilot_security::Risk::Sensitive,
            confirmed,
            &format!("correction `{fix}`"),
        )?;
        let cfg = self.project(slug)?;
        match fix {
            "composer.install" => {
                let c = devpilot_symfony::Composer {
                    target: self.php_target(&cfg),
                };
                let out = c
                    .run("install", &[], true, self.sink().as_ref(), cancel)
                    .await?;
                self.record(Some(slug), &out);
                out.into_result().map(|_| "composer install terminé".into())
            }
            "frontend.install" => {
                let env = cfg
                    .environment_for(cfg.frontend.execution)
                    .unwrap_or_else(|| cfg.environment());
                let spec = devpilot_symfony::frontend_spec(
                    &frontend_dir(&cfg),
                    cfg.frontend.package_manager.program(),
                    "install",
                )?
                .timeout(Duration::from_secs(1800));
                let out = executor_for(&env)
                    .run(&spec, self.sink().as_ref(), cancel)
                    .await?;
                self.record(Some(slug), &out);
                out.into_result()
                    .map(|_| "dépendances front installées".into())
            }
            "docker.desktop_start" => {
                devpilot_docker::start_desktop()?;
                Ok("Docker Desktop lancé".into())
            }
            other => Err(DevPilotError::Forbidden(format!(
                "correction inconnue : {other}"
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_constraints() {
        assert_eq!(satisfies("8.3.4", ">=8.2"), Some(true));
        assert_eq!(satisfies("8.1.0", ">=8.2"), Some(false));
        assert_eq!(satisfies("8.3.1", "^8.1"), Some(true));
        assert_eq!(satisfies("9.0.0", "^8.1"), Some(false));
        assert_eq!(satisfies("7.4.3", "^7.4 || ^8.0"), Some(true));
        assert_eq!(satisfies("v20.11.0", ">=18"), Some(true));
        assert_eq!(satisfies("8.2.1", "8.2.*"), Some(true));
    }

    #[tokio::test]
    async fn doctor_on_missing_path() {
        let (e, _d) = crate::test_engine();
        let cfg = ProjectConfig::new("Fantôme", r"C:\n-existe-pas\projet");
        e.add_project(cfg).unwrap();
        let r = e.doctor("fantome").await.unwrap();
        assert!(r
            .checks
            .iter()
            .any(|c| c.id == "path" && c.status == CheckStatus::Error));
        assert!(r.errors >= 1);
    }
}
