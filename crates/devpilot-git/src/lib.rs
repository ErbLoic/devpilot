//! Git et GitLab.
//!
//! - [`local`] : opérations Git exécutées avec le `git` de l'environnement du
//!   projet (Windows ou WSL) pour respecter hooks, identités, clés SSH et
//!   helpers d'authentification. Aucune opération destructive silencieuse.
//! - [`gitlab`] : client GitLab REST v4 (multi-instances, token dans le
//!   Gestionnaire d'identifiants Windows, TLS toujours vérifié avec le magasin
//!   de certificats système, proxy via `HTTPS_PROXY`).

pub mod github;
pub mod gitlab;
pub mod local;
pub mod remote;

pub use local::{BranchInfo, CommitInfo, Git, RepoStatus};
pub use remote::{parse_remote, RemoteRef};

/// Nom de branche à partir d'un ticket : `{type}/{iid}-{slug}`.
pub fn branch_name(template: &str, kind: &str, iid: u64, title: &str) -> String {
    let mut slug = devpilot_core::slugify(title);
    if slug.len() > 40 {
        slug.truncate(40);
        slug = slug.trim_end_matches('-').to_string();
        if let Some(i) = slug.rfind('-') {
            if i > 20 {
                slug.truncate(i);
            }
        }
    }
    template
        .replace("{type}", kind)
        .replace("{iid}", &iid.to_string())
        .replace("{slug}", &slug)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn branch_names() {
        assert_eq!(
            branch_name("{type}/{iid}-{slug}", "feature", 123, "User management"),
            "feature/123-user-management"
        );
        assert_eq!(
            branch_name(
                "{type}/{iid}-{slug}",
                "fix",
                456,
                "Erreur de connexion (login)"
            ),
            "fix/456-erreur-de-connexion-login"
        );
        let long = branch_name(
            "{type}/{iid}-{slug}",
            "feature",
            1,
            "Un titre vraiment très long qui dépasse largement la limite fixée",
        );
        assert!(long.len() <= "feature/1-".len() + 40, "{long}");
        assert!(!long.ends_with('-'));
    }
}
