//! Sécurité transverse :
//! - stockage des secrets dans le Gestionnaire d'identifiants Windows (jamais en clair) ;
//! - masquage des secrets dans les journaux et exports ;
//! - niveaux de risque des actions et règle de confirmation.

use devpilot_core::{DevPilotError, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

const SERVICE: &str = "DevPilot";

/// Coffre de secrets adossé au gestionnaire d'identifiants du système.
pub struct SecretStore;

impl SecretStore {
    fn entry(key: &str) -> Result<keyring::Entry> {
        keyring::Entry::new(SERVICE, key).map_err(|e| DevPilotError::Secret(e.to_string()))
    }

    pub fn set(key: &str, secret: &str) -> Result<()> {
        Self::entry(key)?
            .set_password(secret)
            .map_err(|e| DevPilotError::Secret(e.to_string()))
    }

    pub fn get(key: &str) -> Result<Option<String>> {
        match Self::entry(key)?.get_password() {
            Ok(s) => Ok(Some(s)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(DevPilotError::Secret(e.to_string())),
        }
    }

    pub fn delete(key: &str) -> Result<()> {
        match Self::entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(DevPilotError::Secret(e.to_string())),
        }
    }

    /// Clé normalisée d'un token GitLab : `gitlab:<hôte>:<compte>`.
    pub fn gitlab_key(host: &str, account: &str) -> String {
        format!("gitlab:{}:{}", host.to_ascii_lowercase(), account)
    }
}

fn patterns() -> &'static [Regex] {
    static P: OnceLock<Vec<Regex>> = OnceLock::new();
    P.get_or_init(|| {
        [
            r"glpat-[A-Za-z0-9_\-]{10,}",
            r"gl(?:dt|rt|cbt|ptt|oas)-[A-Za-z0-9_\-]{10,}",
            r"(?i)(bearer\s+)[A-Za-z0-9._\-~+/]{8,}=*",
            r"(?i)((?:private-token|authorization|x-api-key|api[_-]?key)\s*[:=]\s*)[^\s,;]+",
            r"(?i)((?:password|passwd|pwd|secret|token)\s*[=:]\s*)[^\s&,;]+",
            r"(://[^:/@\s]+:)[^@/\s]+(@)",
        ]
        .iter()
        .map(|p| Regex::new(p).unwrap())
        .collect()
    })
}

/// Masque les secrets connus (tokens GitLab, en-têtes d'authentification,
/// mots de passe dans les DSN/URL) avant journalisation ou export.
pub fn redact(input: &str) -> String {
    let p = patterns();
    let mut s = p[0].replace_all(input, "glpat-***").into_owned();
    s = p[1].replace_all(&s, "gl***").into_owned();
    s = p[2].replace_all(&s, "${1}***").into_owned();
    s = p[3].replace_all(&s, "${1}***").into_owned();
    s = p[4].replace_all(&s, "${1}***").into_owned();
    s = p[5].replace_all(&s, "${1}***${2}").into_owned();
    s
}

/// Niveau de risque d'une action, qui détermine la confirmation requise.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Risk {
    /// Lecture seule.
    Safe,
    /// Modifie un état local réversible (démarrer/arrêter un service).
    Normal,
    /// Modification difficile à annuler (migration, push, suppression d'un conteneur).
    Sensitive,
    /// Perte de données possible (volume, base, force push, déploiement).
    Destructive,
}

impl Risk {
    pub fn needs_confirmation(self) -> bool {
        self >= Risk::Sensitive
    }
}

/// Vérifie qu'une action risquée a été explicitement confirmée.
pub fn require_confirmation(risk: Risk, confirmed: bool, what: &str) -> Result<()> {
    if risk.needs_confirmation() && !confirmed {
        Err(DevPilotError::ConfirmationRequired(what.to_string()))
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tokens_and_passwords() {
        let s = redact("token glpat-abcdefghijklmnop12 et PRIVATE-TOKEN: abc123456");
        assert!(!s.contains("abcdefghijklmnop12"));
        assert!(!s.contains("abc123456"));
        let s = redact("DATABASE_URL=postgresql://app:S3cr3t!@db:5432/app");
        assert!(!s.contains("S3cr3t"), "{s}");
        assert!(s.contains("postgresql://app:***@db"));
        let s = redact("Authorization: Bearer eyJhbGciOi.payload.sig");
        assert!(!s.contains("eyJhbGciOi"), "{s}");
        assert_eq!(redact("rien à masquer"), "rien à masquer");
    }

    #[test]
    fn confirmation_policy() {
        assert!(require_confirmation(Risk::Normal, false, "x").is_ok());
        assert!(require_confirmation(Risk::Destructive, false, "x").is_err());
        assert!(require_confirmation(Risk::Destructive, true, "x").is_ok());
    }
}
