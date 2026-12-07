//! Application graphique DevPilot.
//!
//! La couche Tauri ne contient aucune logique métier : chaque commande délègue
//! à `devpilot-engine`, exactement comme la CLI. Aucune commande générique
//! d'exécution arbitraire n'est exposée au frontend.

mod commands;
mod desktop;
mod terminal;

use devpilot_engine::core::{Event, EventSink};
use devpilot_engine::Engine;
use std::sync::{Arc, OnceLock};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};

/// Relaie les événements du moteur vers le frontend (`devpilot://event`).
struct TauriSink {
    app: OnceLock<AppHandle>,
}

impl EventSink for TauriSink {
    fn emit(&self, event: Event) {
        if let Some(app) = self.app.get() {
            let _ = app.emit("devpilot://event", &event);
        }
    }
}

pub struct AppState {
    pub engine: Engine,
}

pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("DEVPILOT_LOG")
                .unwrap_or_else(|_| "info".into()),
        )
        .init();

    let sink = Arc::new(TauriSink {
        app: OnceLock::new(),
    });
    let engine = Engine::open(sink.clone()).expect("initialisation du stockage DevPilot");

    let engine_for_watch = engine.clone();
    tauri::Builder::default()
        // Doit être le premier plugin : une 2e instance réveille la première.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![desktop::AUTOSTART_ARG]),
        ))
        .manage(AppState {
            engine: engine.clone(),
        })
        .setup(move |app| {
            let _ = sink.app.set(app.handle().clone());
            build_tray(app.handle())?;
            spawn_forge_watcher(app.handle().clone(), engine_for_watch.clone());
            desktop::init(app.handle());
            // Lancé à l'ouverture de session : rester discret dans la zone de notification.
            // (fenêtre créée masquée dans tauri.conf.json, sans flash).
            if !std::env::args().any(|a| a == desktop::AUTOSTART_ARG) {
                show_main(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Réduction dans la zone de notification si l'option est activée.
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                let to_tray = state
                    .engine
                    .store()
                    .get_setting::<bool>("close_to_tray")
                    .ok()
                    .flatten()
                    .unwrap_or(true);
                if to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(commands::handlers())
        .build(tauri::generate_context!())
        .expect("construction de l'application")
        .run(move |_app, event| {
            if let tauri::RunEvent::Exit = event {
                terminal::close_all();
                // Arrêt propre des processus démarrés par cette instance.
                let e = engine.clone();
                tauri::async_runtime::block_on(async move {
                    e.processes()
                        .stop_all(std::time::Duration::from_secs(5))
                        .await;
                    for p in e.processes().list() {
                        let _ = e.store().mark_process_stopped(&p.id);
                    }
                });
            }
        });
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Ouvrir DevPilot", true, None::<&str>)?;
    let start = MenuItem::with_id(app, "workday_start", "Start Workday", true, None::<&str>)?;
    let stop = MenuItem::with_id(app, "workday_stop", "Stop Workday", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quitter", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(
        app,
        &[
            &open,
            &sep,
            &start,
            &stop,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("icône"))
        .tooltip("DevPilot")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            "open" => show_main(app),
            "workday_start" | "workday_stop" => {
                // Délégué au frontend pour afficher la progression et le résumé.
                show_main(app);
                let _ = app.emit("devpilot://tray", ev.id().as_ref());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                ..
            } = ev
            {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// Vérifie périodiquement GitHub/GitLab (si des comptes existent) et affiche les
/// nouveautés en notifications Windows. Aucun appel réseau sans compte configuré.
fn spawn_forge_watcher(app: AppHandle, engine: Engine) {
    use tauri_plugin_notification::NotificationExt;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        loop {
            let settings = engine.forge_notif_settings().unwrap_or_default();
            let has_accounts = engine
                .store()
                .forge_accounts("github")
                .map(|a| !a.is_empty())
                .unwrap_or(false)
                || engine
                    .store()
                    .gitlab_accounts()
                    .map(|a| !a.is_empty())
                    .unwrap_or(false);
            if settings.enabled && has_accounts {
                match engine.poll_forges().await {
                    Ok(news) if !news.is_empty() => {
                        if settings.windows_toasts {
                            for n in news.iter().take(5) {
                                let _ = app
                                    .notification()
                                    .builder()
                                    .title(&n.title)
                                    .body(&n.body)
                                    .show();
                            }
                        }
                        let _ = app.emit("devpilot://notifications", news.len());
                    }
                    Ok(_) => {}
                    Err(e) => tracing::warn!(error = %e, "vérification GitHub/GitLab impossible"),
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(
                settings.interval_minutes.max(2) * 60,
            ))
            .await;
        }
    });
}
