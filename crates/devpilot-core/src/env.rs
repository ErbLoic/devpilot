use serde::{Deserialize, Serialize};
use std::fmt;

/// Environnement dans lequel une commande d'un projet est exécutée.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ExecEnvironment {
    /// Windows natif (ou l'OS hôte en dehors de Windows).
    #[default]
    Windows,
    /// Distribution WSL2 nommée. `None` = distribution par défaut.
    Wsl { distribution: Option<String> },
}

impl ExecEnvironment {
    pub fn is_wsl(&self) -> bool {
        matches!(self, ExecEnvironment::Wsl { .. })
    }
    pub fn label(&self) -> String {
        match self {
            ExecEnvironment::Windows => "Windows".into(),
            ExecEnvironment::Wsl {
                distribution: Some(d),
            } => format!("WSL ({d})"),
            ExecEnvironment::Wsl { distribution: None } => "WSL (défaut)".into(),
        }
    }
}

impl fmt::Display for ExecEnvironment {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.label())
    }
}

/// Distribution WSL détectée.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WslDistro {
    pub name: String,
    pub state: String,
    pub version: u8,
    pub is_default: bool,
}

impl WslDistro {
    pub fn is_running(&self) -> bool {
        self.state.eq_ignore_ascii_case("running")
    }
}
