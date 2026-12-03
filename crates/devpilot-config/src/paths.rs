use devpilot_core::{DevPilotError, Result};
use std::path::{Path, PathBuf};

/// Emplacements de stockage.
///
/// - Mode standard : configuration dans `%APPDATA%\DevPilot`, données (SQLite,
///   journaux) dans `%LOCALAPPDATA%\DevPilot`.
/// - Mode portable : tout dans `<dossier de l'exécutable>\data` si un fichier
///   `devpilot.portable` est présent à côté de l'exécutable.
/// - `DEVPILOT_HOME` force un dossier unique (tests, environnements isolés).
#[derive(Debug, Clone)]
pub struct AppPaths {
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
    pub portable: bool,
}

impl AppPaths {
    pub fn resolve() -> Result<Self> {
        if let Ok(home) = std::env::var("DEVPILOT_HOME") {
            return Self::at(Path::new(&home), false);
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                if dir.join("devpilot.portable").exists() {
                    return Self::at(&dir.join("data"), true);
                }
            }
        }
        let dirs = directories::ProjectDirs::from("", "", "DevPilot").ok_or_else(|| {
            DevPilotError::Storage("impossible de déterminer les dossiers utilisateur".into())
        })?;
        let p = Self {
            config_dir: dirs.config_dir().to_path_buf(),
            data_dir: dirs.data_local_dir().to_path_buf(),
            portable: false,
        };
        p.ensure()?;
        Ok(p)
    }

    pub fn at(root: &Path, portable: bool) -> Result<Self> {
        let p = Self {
            config_dir: root.join("config"),
            data_dir: root.join("data"),
            portable,
        };
        p.ensure()?;
        Ok(p)
    }

    fn ensure(&self) -> Result<()> {
        std::fs::create_dir_all(&self.config_dir)?;
        std::fs::create_dir_all(&self.data_dir)?;
        std::fs::create_dir_all(self.logs_dir())?;
        Ok(())
    }

    pub fn database(&self) -> PathBuf {
        self.data_dir.join("devpilot.db")
    }
    pub fn logs_dir(&self) -> PathBuf {
        self.data_dir.join("logs")
    }
    pub fn backups_dir(&self) -> PathBuf {
        self.data_dir.join("backups")
    }
    pub fn workflows_dir(&self) -> PathBuf {
        self.config_dir.join("workflows")
    }
}
