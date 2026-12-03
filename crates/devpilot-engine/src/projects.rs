//! Gestion des configurations de projets.

use crate::Engine;
use devpilot_config::{detect_project, Detection, EnvKind, ProjectConfig};
use devpilot_core::{slugify, DevPilotError, Result};
use devpilot_executor::paths;
use devpilot_storage::ProjectRecord;
use std::path::{Path, PathBuf};

impl Engine {
    pub fn list_projects(&self, include_archived: bool) -> Result<Vec<ProjectRecord>> {
        self.store().list_projects(include_archived)
    }

    /// Analyse un dossier et propose une configuration (non enregistrée).
    ///
    /// `path` : chemin Windows (`C:\…`, `\\wsl.localhost\…`) ou chemin Linux
    /// (`/home/…`) pour un projet WSL.
    pub fn scan(
        &self,
        path: &str,
        env: EnvKind,
        distribution: Option<String>,
    ) -> Result<Detection> {
        let (fs_path, config_path) = match env {
            EnvKind::Windows => {
                if path.starts_with('/') {
                    return Err(DevPilotError::InvalidConfig(
                        "un chemin Linux nécessite l'environnement WSL".into(),
                    ));
                }
                (
                    PathBuf::from(path),
                    path.trim_end_matches(['\\', '/']).to_string(),
                )
            }
            EnvKind::Wsl => {
                let linux = paths::windows_to_wsl(path);
                let distro = distribution.clone().ok_or_else(|| {
                    DevPilotError::InvalidConfig("précisez la distribution WSL du projet".into())
                })?;
                let fs = if path.starts_with('/') {
                    PathBuf::from(paths::wsl_to_windows(&linux, &distro))
                } else {
                    PathBuf::from(path)
                };
                (fs, linux)
            }
        };
        detect_project(&fs_path, &config_path, env, distribution)
    }

    /// Enregistre une nouvelle configuration (refuse d'écraser un slug existant).
    pub fn add_project(&self, mut cfg: ProjectConfig) -> Result<ProjectConfig> {
        if cfg.project.slug.is_empty() {
            cfg.project.slug = slugify(&cfg.project.name);
        }
        if self.store().project_exists(cfg.slug())? {
            return Err(DevPilotError::InvalidConfig(format!(
                "un projet `{}` existe déjà",
                cfg.slug()
            )));
        }
        self.store().save_project(&cfg)?;
        Ok(cfg)
    }

    pub fn update_project(&self, cfg: &ProjectConfig) -> Result<()> {
        if !self.store().project_exists(cfg.slug())? {
            return Err(DevPilotError::ProjectNotFound(cfg.slug().into()));
        }
        self.store().save_project(cfg)
    }

    pub fn duplicate_project(&self, slug: &str, new_name: &str) -> Result<ProjectConfig> {
        let mut cfg = self.project(slug)?;
        cfg.project.name = new_name.to_string();
        cfg.project.slug = slugify(new_name);
        self.add_project(cfg)
    }

    pub fn archive_project(&self, slug: &str, archived: bool) -> Result<()> {
        self.store().set_archived(slug, archived)
    }

    /// Supprime la configuration. Les fichiers du projet ne sont jamais touchés.
    pub fn remove_project(&self, slug: &str) -> Result<()> {
        self.store().delete_project(slug)
    }

    pub fn export_project(&self, slug: &str) -> Result<String> {
        self.project(slug)?.to_toml()
    }

    pub fn import_project_file(&self, file: &Path, overwrite: bool) -> Result<ProjectConfig> {
        let text = std::fs::read_to_string(file)?;
        let cfg = ProjectConfig::from_toml(&text)?;
        if overwrite && self.store().project_exists(cfg.slug())? {
            self.store().save_project(&cfg)?;
            Ok(cfg)
        } else {
            self.add_project(cfg)
        }
    }

    /// Projet actif : argument explicite, sinon préférence `active_project`,
    /// sinon dossier courant correspondant à un projet.
    pub fn resolve_project(&self, explicit: Option<&str>) -> Result<ProjectConfig> {
        if let Some(s) = explicit {
            return self.project(s);
        }
        if let Ok(cwd) = std::env::current_dir() {
            let cwd = cwd.to_string_lossy().to_ascii_lowercase();
            for p in self.list_projects(false)? {
                let fs = Engine::fs_path(&p.config)
                    .to_string_lossy()
                    .to_ascii_lowercase();
                if !fs.is_empty() && cwd.starts_with(&fs) {
                    return Ok(p.config);
                }
            }
        }
        if let Some(active) = self.store().get_setting::<String>("active_project")? {
            if let Ok(p) = self.project(&active) {
                return Ok(p);
            }
        }
        Err(DevPilotError::InvalidConfig(
            "aucun projet précisé : utilisez --project <slug>".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use crate::test_engine;
    use devpilot_config::EnvKind;

    #[test]
    fn scan_add_duplicate_remove() {
        let (e, _d) = test_engine();
        let dir = tempfile::Builder::new()
            .prefix("Mon Projet ")
            .tempdir()
            .unwrap();
        std::fs::write(
            dir.path().join("composer.json"),
            r#"{"require":{"symfony/framework-bundle":"7.*"}}"#,
        )
        .unwrap();
        let det = e
            .scan(&dir.path().to_string_lossy(), EnvKind::Windows, None)
            .unwrap();
        assert_eq!(det.project_type, "symfony");
        let cfg = e.add_project(det.proposal.clone()).unwrap();
        assert!(e.add_project(det.proposal).is_err(), "doublon refusé");
        e.duplicate_project(cfg.slug(), "Copie").unwrap();
        assert_eq!(e.list_projects(false).unwrap().len(), 2);
        e.remove_project("copie").unwrap();
        assert!(
            dir.path().join("composer.json").exists(),
            "fichiers intacts"
        );
        assert!(e.scan("/home/x", EnvKind::Windows, None).is_err());
    }
}
