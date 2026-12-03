//! Conversion fiable des chemins entre Windows et WSL.

/// Chemin Windows → chemin vu depuis WSL.
///
/// - `C:\Dev\app` → `/mnt/c/Dev/app`
/// - `\\wsl.localhost\Ubuntu\home\u\p` (ou `\\wsl$\…`) → `/home/u/p`
/// - un chemin déjà POSIX est renvoyé tel quel.
pub fn windows_to_wsl(path: &str) -> String {
    if path.starts_with('/') {
        return path.to_string();
    }
    let normalized = path.replace('/', "\\");
    for prefix in ["\\\\wsl.localhost\\", "\\\\wsl$\\"] {
        if let Some(rest) = strip_prefix_ci(&normalized, prefix) {
            // rest = "Ubuntu\home\u\p"
            let mut parts = rest.splitn(2, '\\');
            let _distro = parts.next();
            let tail = parts.next().unwrap_or("");
            return format!("/{}", tail.replace('\\', "/"))
                .trim_end_matches('/')
                .to_string()
                .or_root();
        }
    }
    let bytes: Vec<char> = normalized.chars().collect();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == ':' {
        let drive = bytes[0].to_ascii_lowercase();
        let rest: String = bytes[2..].iter().collect();
        let rest = rest.replace('\\', "/");
        let rest = rest.trim_end_matches('/');
        return format!("/mnt/{drive}{rest}");
    }
    normalized.replace('\\', "/")
}

/// Chemin WSL → chemin accessible depuis Windows.
///
/// - `/mnt/c/Dev/app` → `C:\Dev\app`
/// - `/home/u/p` + distro `Ubuntu` → `\\wsl.localhost\Ubuntu\home\u\p`
pub fn wsl_to_windows(path: &str, distro: &str) -> String {
    if let Some(rest) = path.strip_prefix("/mnt/") {
        let mut chars = rest.chars();
        if let Some(d) = chars.next() {
            let after: String = chars.collect();
            if d.is_ascii_alphabetic() && (after.is_empty() || after.starts_with('/')) {
                let tail = after.replace('/', "\\");
                let tail = if tail.is_empty() {
                    "\\".to_string()
                } else {
                    tail
                };
                return format!("{}:{}", d.to_ascii_uppercase(), tail);
            }
        }
    }
    format!("\\\\wsl.localhost\\{}{}", distro, path.replace('/', "\\"))
}

/// Indique si un chemin projet est un chemin Linux natif (hors `/mnt/<lecteur>`).
pub fn is_linux_native(path: &str) -> bool {
    path.starts_with('/') && !path.starts_with("/mnt/")
        || path.to_ascii_lowercase().starts_with("\\\\wsl")
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() >= prefix.len()
        && s.is_char_boundary(prefix.len())
        && s[..prefix.len()].eq_ignore_ascii_case(prefix)
    {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

trait OrRoot {
    fn or_root(self) -> String;
}
impl OrRoot for String {
    fn or_root(self) -> String {
        if self.is_empty() {
            "/".into()
        } else {
            self
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_paths() {
        assert_eq!(
            windows_to_wsl(r"C:\Dev\mon projet"),
            "/mnt/c/Dev/mon projet"
        );
        assert_eq!(windows_to_wsl(r"d:\Données\été\"), "/mnt/d/Données/été");
        assert_eq!(wsl_to_windows("/mnt/c/Dev/app", "Ubuntu"), r"C:\Dev\app");
        assert_eq!(wsl_to_windows("/mnt/c", "Ubuntu"), r"C:\");
    }

    #[test]
    fn unc_paths() {
        assert_eq!(
            windows_to_wsl(r"\\wsl.localhost\Ubuntu\home\dev\p"),
            "/home/dev/p"
        );
        assert_eq!(windows_to_wsl(r"\\wsl$\Debian\srv"), "/srv");
        assert_eq!(
            wsl_to_windows("/home/dev/p", "Ubuntu"),
            r"\\wsl.localhost\Ubuntu\home\dev\p"
        );
    }

    #[test]
    fn native_detection() {
        assert!(is_linux_native("/home/dev"));
        assert!(!is_linux_native("/mnt/c/dev"));
        assert!(!is_linux_native(r"C:\dev"));
    }

    #[test]
    fn roundtrip_unicode() {
        let p = r"C:\Utilisateurs\Zoé\Projets 2026\api";
        let w = windows_to_wsl(p);
        assert_eq!(wsl_to_windows(&w, "Ubuntu"), p);
    }
}
