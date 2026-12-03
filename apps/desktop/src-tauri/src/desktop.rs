//! Intégration poste de travail : démarrage automatique, raccourci global,
//! instance unique.

use crate::AppState;
use devpilot_engine::core::{DevPilotError, ErrorReport};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub const DEFAULT_SHORTCUT: &str = "Ctrl+Alt+D";
/// Argument passé quand Windows lance DevPilot à l'ouverture de session.
pub const AUTOSTART_ARG: &str = "--autostart";

type R<T> = Result<T, ErrorReport>;

fn err(m: impl Into<String>) -> ErrorReport {
    DevPilotError::Other(m.into()).report()
}

/// Valide un raccourci saisi par l'utilisateur (« Ctrl+Alt+D »…).
pub fn parse_shortcut(s: &str) -> Result<Shortcut, String> {
    let s = s.trim();
    if s.is_empty() {
        return Err("raccourci vide".into());
    }
    let sc: Shortcut = s
        .parse()
        .map_err(|e| format!("raccourci invalide « {s} » : {e}"))?;
    // Un raccourci global sans modificateur volerait une touche à tout le système.
    if sc.mods.is_empty() {
        return Err(
            "le raccourci doit contenir au moins un modificateur (Ctrl, Alt, Shift…)".into(),
        );
    }
    Ok(sc)
}

/// Affiche la fenêtre principale ou la masque si elle a déjà le focus.
pub fn toggle_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let focused = w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false);
        if focused {
            let _ = w.hide();
        } else {
            crate::show_main(app);
        }
    }
}

fn saved_shortcut(app: &AppHandle) -> Option<String> {
    let st = app.state::<AppState>();
    match st.engine.store().get_setting::<String>("global_shortcut") {
        Ok(Some(s)) => Some(s),
        Ok(None) => Some(DEFAULT_SHORTCUT.into()),
        Err(_) => Some(DEFAULT_SHORTCUT.into()),
    }
    .filter(|s| !s.is_empty())
}

fn register(app: &AppHandle, s: &str) -> Result<(), String> {
    let sc = parse_shortcut(s)?;
    let gs = app.global_shortcut();
    gs.unregister_all().map_err(|e| e.to_string())?;
    gs.on_shortcut(sc, |app, _sc, ev| {
        if ev.state() == ShortcutState::Pressed {
            toggle_main(app);
        }
    })
    .map_err(|e| format!("raccourci « {s} » indisponible (déjà utilisé ?) : {e}"))
}

/// Au démarrage : enregistre le raccourci sauvegardé (sans bloquer en cas d'échec).
pub fn init(app: &AppHandle) {
    if let Some(s) = saved_shortcut(app) {
        if let Err(e) = register(app, &s) {
            tracing::warn!("raccourci global : {e}");
        }
    }
}

#[tauri::command]
pub fn desktop_settings(app: AppHandle) -> R<serde_json::Value> {
    let autostart = app.autolaunch().is_enabled().unwrap_or(false);
    Ok(serde_json::json!({
        "autostart": autostart,
        "shortcut": saved_shortcut(&app).unwrap_or_default(),
        "default_shortcut": DEFAULT_SHORTCUT,
    }))
}

#[tauri::command]
pub fn set_autostart(app: AppHandle, enabled: bool) -> R<()> {
    let al = app.autolaunch();
    if enabled { al.enable() } else { al.disable() }
        .map_err(|e| err(format!("démarrage automatique : {e}")))
}

/// Chaîne vide = raccourci désactivé.
#[tauri::command]
pub fn set_global_shortcut(app: AppHandle, state: State<'_, AppState>, shortcut: String) -> R<()> {
    let s = shortcut.trim().to_string();
    if s.is_empty() {
        app.global_shortcut()
            .unregister_all()
            .map_err(|e| err(e.to_string()))?;
    } else {
        register(&app, &s).map_err(|m| {
            // Restaure l'ancien raccourci si le nouveau est refusé.
            if let Some(old) = saved_shortcut(&app) {
                let _ = register(&app, &old);
            }
            err(m)
        })?;
    }
    state
        .engine
        .store()
        .set_setting("global_shortcut", &s)
        .map_err(|x| x.report())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcut_validation() {
        assert!(parse_shortcut("Ctrl+Alt+D").is_ok());
        assert!(parse_shortcut("CommandOrControl+Shift+K").is_ok());
        assert!(parse_shortcut("D").is_err(), "sans modificateur");
        assert!(parse_shortcut("").is_err());
        assert!(parse_shortcut("Ctrl+Truc").is_err());
    }
}
