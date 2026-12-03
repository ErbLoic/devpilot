use serde::{Deserialize, Serialize};

/// Remote Git décomposé : hôte + chemin du projet (`groupe/sous-groupe/projet`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteRef {
    pub host: String,
    pub path: String,
}

impl RemoteRef {
    /// URL HTTPS de l'instance (hypothèse : l'interface web est servie en HTTPS).
    pub fn instance_url(&self) -> String {
        format!("https://{}", self.host)
    }
    pub fn web_url(&self) -> String {
        format!("https://{}/{}", self.host, self.path)
    }
}

/// Analyse les formes courantes :
/// `git@host:group/proj.git`, `ssh://git@host:2222/group/proj.git`,
/// `https://host/group/sub/proj.git`, `https://user@host/group/proj`.
pub fn parse_remote(url: &str) -> Option<RemoteRef> {
    let url = url.trim();
    let (host, path) = if let Some(rest) = url.strip_prefix("ssh://") {
        let rest = rest.split_once('@').map(|(_, r)| r).unwrap_or(rest);
        let (hostport, path) = rest.split_once('/')?;
        (hostport.split(':').next()?.to_string(), path.to_string())
    } else if url.starts_with("http://") || url.starts_with("https://") {
        let u = url::Url::parse(url).ok()?;
        let mut host = u.host_str()?.to_string();
        if let Some(p) = u.port() {
            host = format!("{host}:{p}");
        }
        (host, u.path().trim_start_matches('/').to_string())
    } else if let Some((user_host, path)) = url.split_once(':') {
        // scp-like : git@host:group/proj.git
        if user_host.contains('/') || path.starts_with("//") {
            return None;
        }
        let host = user_host
            .split_once('@')
            .map(|(_, h)| h)
            .unwrap_or(user_host);
        (host.to_string(), path.to_string())
    } else {
        return None;
    };
    let path = path
        .trim_end_matches('/')
        .trim_end_matches(".git")
        .to_string();
    if host.is_empty() || path.is_empty() || !path.contains('/') {
        return None;
    }
    Some(RemoteRef {
        host: host.to_ascii_lowercase(),
        path,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_remotes() {
        let r = parse_remote("git@gitlab.example.com:group/sub/api.git").unwrap();
        assert_eq!(
            (r.host.as_str(), r.path.as_str()),
            ("gitlab.example.com", "group/sub/api")
        );
        let r = parse_remote("ssh://git@gitlab.interne:2222/equipe/app.git").unwrap();
        assert_eq!(
            (r.host.as_str(), r.path.as_str()),
            ("gitlab.interne", "equipe/app")
        );
        let r = parse_remote("https://oauth2@gitlab.com/g/p.git").unwrap();
        assert_eq!(r.web_url(), "https://gitlab.com/g/p");
        assert!(parse_remote(r"C:\repos\local").is_none());
        assert!(parse_remote("/srv/git/repo.git").is_none());
    }
}
