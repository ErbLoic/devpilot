//! Affichage : texte lisible (avec ou sans couleurs) ou JSON pour les scripts.
//! En mode JSON, stdout ne contient que le résultat ; tout le reste va sur stderr.

use devpilot_engine::core::{Event, EventKind, EventSink};
use serde::Serialize;
use std::io::{IsTerminal, Write};

#[derive(Clone, Copy)]
pub struct Out {
    pub json: bool,
    pub quiet: bool,
    pub color: bool,
    pub verbose: bool,
}

impl Out {
    pub fn paint(&self, code: &str, s: &str) -> String {
        if self.color {
            format!("\x1b[{code}m{s}\x1b[0m")
        } else {
            s.to_string()
        }
    }
    pub fn ok(&self, s: &str) -> String {
        self.paint("32", s)
    }
    pub fn warn(&self, s: &str) -> String {
        self.paint("33", s)
    }
    pub fn err(&self, s: &str) -> String {
        self.paint("31", s)
    }
    pub fn dim(&self, s: &str) -> String {
        self.paint("2", s)
    }
    pub fn bold(&self, s: &str) -> String {
        self.paint("1", s)
    }

    pub fn status_badge(&self, status: &str) -> String {
        match status {
            "ok" | "running" | "healthy" | "success" => self.ok(status),
            "warning" | "skipped" | "simulated" | "paused" | "pending" | "manual" => {
                self.warn(status)
            }
            "error" | "failed" | "exited" | "dead" | "unhealthy" | "cancelled" | "canceled" => {
                self.err(status)
            }
            other => other.to_string(),
        }
    }

    /// Écrit le résultat : JSON brut ou rendu texte fourni.
    pub fn result<T: Serialize>(&self, value: &T, human: impl FnOnce() -> String) {
        if self.json {
            println!(
                "{}",
                serde_json::to_string_pretty(value).unwrap_or_default()
            );
        } else if !self.quiet {
            let s = human();
            if !s.is_empty() {
                println!("{}", s.trim_end());
            }
        }
    }

    /// Message d'information (stderr en mode JSON).
    pub fn info(&self, s: &str) {
        if self.quiet {
            return;
        }
        if self.json {
            eprintln!("{s}");
        } else {
            println!("{s}");
        }
    }
}

/// Tableau texte simple, colonnes alignées.
pub fn table(headers: &[&str], rows: Vec<Vec<String>>) -> String {
    if rows.is_empty() {
        return "(aucun élément)".into();
    }
    let strip = |s: &str| {
        let mut out = String::new();
        let mut esc = false;
        for c in s.chars() {
            if c == '\x1b' {
                esc = true;
            } else if esc {
                if c == 'm' {
                    esc = false;
                }
            } else {
                out.push(c);
            }
        }
        out.chars().count()
    };
    let mut w: Vec<usize> = headers.iter().map(|h| h.chars().count()).collect();
    for r in &rows {
        for (i, c) in r.iter().enumerate() {
            if i < w.len() {
                w[i] = w[i].max(strip(c).min(60));
            }
        }
    }
    let mut s = String::new();
    for (i, h) in headers.iter().enumerate() {
        s.push_str(&format!("{:<width$}  ", h.to_uppercase(), width = w[i]));
    }
    s.push('\n');
    for r in rows {
        for (i, c) in r.iter().enumerate() {
            let pad = w.get(i).copied().unwrap_or(0).saturating_sub(strip(c));
            s.push_str(c);
            s.push_str(&" ".repeat(pad + 2));
        }
        s.push('\n');
    }
    s
}

pub fn human_bytes(b: u64) -> String {
    let units = ["o", "Ko", "Mo", "Go", "To"];
    let mut v = b as f64;
    let mut i = 0;
    while v >= 1024.0 && i < units.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    format!("{v:.1} {}", units[i])
}

/// Diffuse en temps réel la sortie des commandes (sur stderr en mode JSON).
pub struct CliSink {
    pub out: Out,
}

impl EventSink for CliSink {
    fn emit(&self, e: Event) {
        if self.out.quiet {
            return;
        }
        let line = match &e.kind {
            EventKind::Stdout { line } => line.clone(),
            EventKind::Stderr { line } => self.out.dim(line),
            EventKind::StepStarted { step } => format!("{} {}", self.out.dim("›"), step),
            // Le récapitulatif final reprend ces lignes : affichées seulement en --verbose.
            EventKind::StepFinished { .. } if !self.out.verbose => return,
            EventKind::StepFinished {
                step,
                status,
                message,
            } => {
                format!(
                    "  {} {} {}",
                    self.out.status_badge(status),
                    step,
                    self.out.dim(message.as_deref().unwrap_or(""))
                )
            }
            EventKind::Warning { message } => self.out.warn(message),
            EventKind::Info { message } => message.clone(),
            EventKind::Exited { .. } => return,
        };
        if self.out.json {
            let _ = writeln!(std::io::stderr(), "{line}");
        } else {
            let _ = writeln!(std::io::stdout(), "{line}");
        }
    }
}

/// Demande une confirmation interactive. Hors terminal interactif : refus.
pub fn confirm(question: &str, yes: bool) -> bool {
    if yes {
        return true;
    }
    if !std::io::stdin().is_terminal() {
        return false;
    }
    eprint!("{question} [o/N] ");
    let _ = std::io::stderr().flush();
    let mut s = String::new();
    if std::io::stdin().read_line(&mut s).is_err() {
        return false;
    }
    matches!(s.trim().to_lowercase().as_str(), "o" | "oui" | "y" | "yes")
}
