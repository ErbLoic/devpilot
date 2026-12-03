//! Types partagés par tous les modules DevPilot : erreurs métier, environnements
//! d'exécution, identifiants et événements.

pub mod env;
pub mod error;
pub mod event;

pub use env::{ExecEnvironment, WslDistro};
pub use error::{DevPilotError, ErrorReport, Result};
pub use event::{Event, EventKind, EventSink, NullSink, SharedSink};

/// Version de DevPilot (identique pour la CLI et la GUI).
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Identifiant d'exécution associé à chaque tâche (journaux structurés).
pub fn new_run_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..12].to_string()
}

/// Transforme un nom en identifiant court (`Mon Projet` → `mon-projet`).
pub fn slugify(input: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for c in input.chars().flat_map(char::to_lowercase) {
        let c = match c {
            'à' | 'â' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'î' | 'ï' => 'i',
            'ô' | 'ö' => 'o',
            'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            other => other,
        };
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            dash = false;
        } else if !dash && !out.is_empty() {
            out.push('-');
            dash = true;
        }
    }
    out.trim_end_matches('-').to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugify_handles_accents_and_spaces() {
        assert_eq!(slugify("Mon Projet Été"), "mon-projet-ete");
        assert_eq!(slugify("  api__v2 "), "api-v2");
    }

    #[test]
    fn exit_codes_are_stable() {
        assert_eq!(DevPilotError::ProjectNotFound("x".into()).exit_code(), 3);
        assert_eq!(DevPilotError::Cancelled.exit_code(), 130);
    }
}
