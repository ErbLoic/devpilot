use serde::{Deserialize, Serialize};
use thiserror::Error;

pub type Result<T, E = DevPilotError> = std::result::Result<T, E>;

/// Erreurs métier de DevPilot. Chaque variante porte assez de contexte pour
/// produire un [`ErrorReport`] compréhensible.
#[derive(Debug, Error)]
pub enum DevPilotError {
    #[error("projet introuvable : {0}")]
    ProjectNotFound(String),
    #[error("configuration invalide : {0}")]
    InvalidConfig(String),
    #[error("outil introuvable dans {env} : {tool}")]
    ToolNotFound { tool: String, env: String },
    #[error("la commande `{command}` a échoué (code {code:?})")]
    CommandFailed {
        command: String,
        code: Option<i32>,
        stderr: String,
    },
    #[error("la commande `{command}` a dépassé le délai de {seconds}s")]
    Timeout { command: String, seconds: u64 },
    #[error("opération annulée")]
    Cancelled,
    #[error("WSL indisponible : {0}")]
    WslUnavailable(String),
    #[error("Docker indisponible : {0}")]
    DockerUnavailable(String),
    #[error("action refusée : {0}")]
    Forbidden(String),
    #[error("confirmation requise : {0}")]
    ConfirmationRequired(String),
    #[error("stockage : {0}")]
    Storage(String),
    #[error("réseau : {0}")]
    Network(String),
    #[error("GitLab : {0}")]
    GitLab(String),
    #[error("GitHub : {0}")]
    GitHub(String),
    #[error("secret : {0}")]
    Secret(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Other(String),
}

impl DevPilotError {
    /// Code de sortie CLI cohérent par catégorie d'erreur.
    pub fn exit_code(&self) -> i32 {
        match self {
            DevPilotError::InvalidConfig(_) => 2,
            DevPilotError::ProjectNotFound(_) => 3,
            DevPilotError::ToolNotFound { .. }
            | DevPilotError::WslUnavailable(_)
            | DevPilotError::DockerUnavailable(_) => 4,
            DevPilotError::CommandFailed { .. } => 5,
            DevPilotError::Timeout { .. } => 6,
            DevPilotError::Cancelled => 130,
            DevPilotError::Forbidden(_) | DevPilotError::ConfirmationRequired(_) => 7,
            DevPilotError::Network(_) | DevPilotError::GitLab(_) | DevPilotError::GitHub(_) => 8,
            _ => 1,
        }
    }

    /// Cause probable et solution possible, affichées à l'utilisateur.
    pub fn hint(&self) -> Option<&'static str> {
        Some(match self {
            DevPilotError::ProjectNotFound(_) => "Listez les projets avec `devpilot project list`.",
            DevPilotError::ToolNotFound { .. } => {
                "Installez l'outil dans l'environnement du projet ou ajustez son PATH."
            }
            DevPilotError::WslUnavailable(_) => {
                "Vérifiez `wsl --status` et que la distribution configurée existe."
            }
            DevPilotError::DockerUnavailable(_) => {
                "Démarrez Docker Desktop puis relancez `devpilot docker status`."
            }
            DevPilotError::Timeout { .. } => "Augmentez le délai avec --timeout.",
            DevPilotError::ConfirmationRequired(_) => {
                "Relancez avec --yes pour confirmer explicitement."
            }
            DevPilotError::Secret(_) => "Vérifiez l'accès au Gestionnaire d'identifiants Windows.",
            DevPilotError::GitHub(_) => {
                "Vérifiez le token (`devpilot github auth status`) et ses permissions sur le dépôt."
            }
            DevPilotError::GitLab(_) => {
                "Vérifiez l'URL de l'instance, le token (`devpilot gitlab auth status`) et le VPN."
            }
            _ => return None,
        })
    }

    pub fn report(&self) -> ErrorReport {
        let details = match self {
            DevPilotError::CommandFailed { stderr, .. } if !stderr.is_empty() => {
                Some(stderr.clone())
            }
            _ => None,
        };
        ErrorReport {
            message: self.to_string(),
            hint: self.hint().map(str::to_string),
            exit_code: self.exit_code(),
            details,
        }
    }
}

impl From<serde_json::Error> for DevPilotError {
    fn from(e: serde_json::Error) -> Self {
        DevPilotError::Other(format!("JSON : {e}"))
    }
}

/// Erreur sérialisable transmise au frontend et à la sortie JSON de la CLI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErrorReport {
    pub message: String,
    pub hint: Option<String>,
    pub exit_code: i32,
    pub details: Option<String>,
}
