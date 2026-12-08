//! Commandes Tauri : fines enveloppes autour de `devpilot-engine`.

use crate::AppState;
use devpilot_engine::config::{EnvKind, ProjectConfig};
use devpilot_engine::core::{DevPilotError, ErrorReport};
use devpilot_engine::docker::{ContainerAction, PruneTarget};
use devpilot_engine::executor::{CancellationToken, ProcessInfo};
use devpilot_engine::git::gitlab::MrScope;
use devpilot_engine::lifecycle::StartOptions;
use devpilot_engine::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Mutex, OnceLock};
use tauri::State;

type R<T> = Result<T, ErrorReport>;

fn e(err: DevPilotError) -> ErrorReport {
    err.report()
}

fn j<T: Serialize>(v: T) -> R<Value> {
    serde_json::to_value(v).map_err(|x| e(x.into()))
}

/// Tâches longues annulables depuis l'interface (`task_id` fourni par le frontend).
fn tasks() -> &'static Mutex<HashMap<String, CancellationToken>> {
    static T: OnceLock<Mutex<HashMap<String, CancellationToken>>> = OnceLock::new();
    T.get_or_init(Default::default)
}

fn task(id: &Option<String>) -> CancellationToken {
    let t = CancellationToken::new();
    if let Some(id) = id {
        tasks().lock().unwrap().insert(id.clone(), t.clone());
    }
    t
}

fn done(id: &Option<String>) {
    if let Some(id) = id {
        tasks().lock().unwrap().remove(id);
    }
}

fn eng<'a>(s: &'a State<'_, AppState>) -> &'a Engine {
    &s.engine
}

// ------------------------------------------------------------------ général

#[tauri::command]
async fn cancel_task(task_id: String) -> R<bool> {
    Ok(tasks()
        .lock()
        .unwrap()
        .remove(&task_id)
        .map(|t| t.cancel())
        .is_some())
}

#[tauri::command]
async fn app_info(s: State<'_, AppState>) -> R<Value> {
    let en = eng(&s);
    Ok(json!({
        "version": devpilot_engine::core::VERSION,
        "config_dir": en.paths().config_dir,
        "data_dir": en.paths().data_dir,
        "portable": en.paths().portable,
    }))
}

#[tauri::command]
async fn overview(s: State<'_, AppState>) -> R<Value> {
    j(eng(&s).overview().await.map_err(e)?)
}

#[tauri::command]
async fn get_setting(s: State<'_, AppState>, key: String) -> R<Option<Value>> {
    eng(&s).store().get_setting(&key).map_err(e)
}

#[tauri::command]
async fn set_setting(s: State<'_, AppState>, key: String, value: Value) -> R<()> {
    const ALLOWED: &[&str] = &[
        "theme",
        "accent",
        "active_project",
        "close_to_tray",
        "sidebar_collapsed",
        "refresh_interval",
        "gitlab_refresh",
        "notifications",
        "snippets",
        "api_collections",
    ];
    if !ALLOWED.contains(&key.as_str()) {
        return Err(e(DevPilotError::Forbidden(format!(
            "préférence inconnue : {key}"
        ))));
    }
    eng(&s).store().set_setting(&key, &value).map_err(e)
}

#[tauri::command]
async fn reset_settings(s: State<'_, AppState>) -> R<()> {
    eng(&s).store().reset_settings().map_err(e)
}

#[tauri::command]
async fn notifications(s: State<'_, AppState>, unread_only: bool) -> R<Value> {
    j(eng(&s).store().notifications(200, unread_only).map_err(e)?)
}

#[tauri::command]
async fn mark_notifications_read(s: State<'_, AppState>, id: Option<i64>) -> R<()> {
    eng(&s).store().mark_notifications_read(id).map_err(e)
}

#[tauri::command]
async fn history(s: State<'_, AppState>, limit: usize) -> R<Value> {
    j(eng(&s).store().recent_commands(limit, None).map_err(e)?)
}

// ----------------------------------------------------------------- projets

#[tauri::command]
async fn list_projects(s: State<'_, AppState>, include_archived: bool) -> R<Value> {
    let en = eng(&s);
    let list = en.list_projects(include_archived).map_err(e)?;
    let running = en.running_projects().await.unwrap_or_default();
    j(list.into_iter().map(|p| json!({ "slug": p.slug, "archived": p.archived, "running": running.contains(&p.slug), "updated_at": p.updated_at, "config": p.config })).collect::<Vec<_>>())
}

#[tauri::command]
async fn get_project(s: State<'_, AppState>, slug: String) -> R<Value> {
    let cfg = eng(&s).project(&slug).map_err(e)?;
    Ok(
        json!({ "config": cfg, "toml": cfg.to_toml().map_err(e)?, "fs_path": Engine::fs_path(&cfg) }),
    )
}

#[tauri::command]
async fn scan_project(s: State<'_, AppState>, path: String, wsl: Option<String>) -> R<Value> {
    let env = if wsl.is_some() {
        EnvKind::Wsl
    } else {
        EnvKind::Windows
    };
    let d = eng(&s).scan(&path, env, wsl).map_err(e)?;
    let toml = d.proposal.to_toml().map_err(e)?;
    Ok(json!({ "detection": d, "toml": toml }))
}

#[tauri::command]
async fn validate_project_toml(toml: String) -> R<Value> {
    j(ProjectConfig::from_toml(&toml).map_err(e)?)
}

#[tauri::command]
async fn add_project(s: State<'_, AppState>, toml: String) -> R<Value> {
    let cfg = ProjectConfig::from_toml(&toml).map_err(e)?;
    j(eng(&s).add_project(cfg).map_err(e)?)
}

/// Ajout depuis le formulaire guidé : configuration structurée, validée comme le TOML.
#[tauri::command]
async fn add_project_config(s: State<'_, AppState>, config: ProjectConfig) -> R<Value> {
    let cfg = ProjectConfig::from_toml(&config.to_toml().map_err(e)?).map_err(e)?;
    j(eng(&s).add_project(cfg).map_err(e)?)
}

#[tauri::command]
async fn update_project_config(
    s: State<'_, AppState>,
    slug: String,
    config: ProjectConfig,
) -> R<()> {
    let toml = config.to_toml().map_err(e)?;
    update_project(s, slug, toml).await
}

/// TOML équivalent à une configuration (mode avancé du formulaire).
#[tauri::command]
async fn project_config_toml(config: ProjectConfig) -> R<String> {
    config.to_toml().map_err(e)
}

#[tauri::command]
async fn update_project(s: State<'_, AppState>, slug: String, toml: String) -> R<()> {
    let cfg = ProjectConfig::from_toml(&toml).map_err(e)?;
    if cfg.slug() != slug {
        return Err(e(DevPilotError::InvalidConfig(
            "le slug ne peut pas être modifié ; dupliquez le projet".into(),
        )));
    }
    eng(&s).update_project(&cfg).map_err(e)
}

#[tauri::command]
async fn duplicate_project(s: State<'_, AppState>, slug: String, name: String) -> R<Value> {
    j(eng(&s).duplicate_project(&slug, &name).map_err(e)?)
}

#[tauri::command]
async fn archive_project(s: State<'_, AppState>, slug: String, archived: bool) -> R<()> {
    eng(&s).archive_project(&slug, archived).map_err(e)
}

#[tauri::command]
async fn remove_project(s: State<'_, AppState>, slug: String) -> R<()> {
    eng(&s).remove_project(&slug).map_err(e)
}

#[tauri::command]
async fn start_project(
    s: State<'_, AppState>,
    slug: String,
    dry_run: bool,
    build: bool,
    skip: Option<Vec<String>>,
    task_id: Option<String>,
) -> R<Value> {
    let c = task(&task_id);
    let r = eng(&s)
        .start_project(
            &slug,
            &StartOptions {
                dry_run,
                processes: true,
                build,
                skip: skip.unwrap_or_default(),
                ..Default::default()
            },
            &c,
        )
        .await;
    done(&task_id);
    j(r.map_err(e)?)
}

/// Correction connue proposée après un échec de démarrage (liste fermée).
#[tauri::command]
async fn project_quick_fix(
    s: State<'_, AppState>,
    slug: String,
    id: String,
    confirmed: bool,
) -> R<String> {
    eng(&s)
        .run_quick_fix(&slug, &id, confirmed)
        .await
        .map_err(e)
}

#[tauri::command]
async fn stop_project(
    s: State<'_, AppState>,
    slug: String,
    dry_run: bool,
    task_id: Option<String>,
) -> R<Value> {
    let c = task(&task_id);
    let r = eng(&s).stop_project(&slug, dry_run, &c).await;
    done(&task_id);
    j(r.map_err(e)?)
}

#[tauri::command]
async fn restart_project(
    s: State<'_, AppState>,
    slug: String,
    task_id: Option<String>,
) -> R<Value> {
    let c = task(&task_id);
    let r = eng(&s)
        .restart_project(
            &slug,
            &StartOptions {
                processes: true,
                ..Default::default()
            },
            &c,
        )
        .await;
    done(&task_id);
    j(r.map_err(e)?)
}

#[tauri::command]
async fn doctor(s: State<'_, AppState>, slug: String) -> R<Value> {
    j(eng(&s).doctor(&slug).await.map_err(e)?)
}

#[tauri::command]
async fn run_fix(
    s: State<'_, AppState>,
    slug: String,
    fix: String,
    confirmed: bool,
    task_id: Option<String>,
) -> R<String> {
    let c = task(&task_id);
    let r = eng(&s).run_fix(&slug, &fix, confirmed, &c).await;
    done(&task_id);
    r.map_err(e)
}

#[tauri::command]
async fn open_project(s: State<'_, AppState>, slug: String, target: String) -> R<String> {
    let en = eng(&s);
    let cfg = en.project(&slug).map_err(e)?;
    match target.as_str() {
        "ide" => en.open_ide(&cfg).map_err(e),
        "terminal" => en.open_terminal(&cfg).map(|_| "terminal".into()).map_err(e),
        "browser" => en.open_browser(&cfg).map_err(e),
        "folder" => en.open_folder(&cfg).map(|_| "dossier".into()).map_err(e),
        _ => Err(e(DevPilotError::Forbidden(target))),
    }
}

#[tauri::command]
async fn open_url(url: String) -> R<()> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(e(DevPilotError::Forbidden(
            "seules les URL http(s) peuvent être ouvertes".into(),
        )));
    }
    devpilot_engine::workflow::open_target(&url).map_err(e)
}

#[tauri::command]
async fn detect_ides() -> R<Value> {
    j(devpilot_engine::ide::detect_ides())
}

// ---------------------------------------------------------------- processus

#[tauri::command]
async fn processes_list(s: State<'_, AppState>) -> R<Vec<ProcessInfo>> {
    Ok(eng(&s).processes().list())
}

#[tauri::command]
async fn process_logs(s: State<'_, AppState>, id: String, last: usize) -> R<Vec<String>> {
    Ok(eng(&s)
        .processes()
        .get(&id)
        .map(|p| p.logs(last))
        .unwrap_or_default())
}

#[tauri::command]
async fn process_stop(s: State<'_, AppState>, id: String) -> R<()> {
    let en = eng(&s);
    en.processes()
        .stop(&id, std::time::Duration::from_secs(5))
        .await
        .map_err(e)?;
    en.store().mark_process_stopped(&id).map_err(e)
}

// ------------------------------------------------------------------- Docker

fn docker_of(en: &Engine, slug: &Option<String>) -> R<devpilot_engine::docker::Docker> {
    Ok(match slug {
        Some(s) => en.docker_for(&en.project(s).map_err(e)?),
        None => en.docker_default(),
    })
}

#[tauri::command]
async fn docker_status(s: State<'_, AppState>) -> R<Value> {
    j(eng(&s).docker_default().status().await)
}

#[tauri::command]
async fn docker_list(s: State<'_, AppState>, kind: String, slug: Option<String>) -> R<Value> {
    let d = docker_of(eng(&s), &slug)?;
    match kind.as_str() {
        "containers" => j(d.containers(true).await.map_err(e)?),
        "stats" => j(d.stats().await.map_err(e)?),
        "images" => j(d.images().await.map_err(e)?),
        "volumes" => j(d.volumes().await.map_err(e)?),
        "networks" => j(d.networks().await.map_err(e)?),
        "contexts" => j(d.contexts().await.map_err(e)?),
        "df" => j(d.disk_usage().await.map_err(e)?),
        _ => Err(e(DevPilotError::Forbidden(kind))),
    }
}

#[tauri::command]
async fn docker_container_action(s: State<'_, AppState>, id: String, action: String) -> R<()> {
    let a = match action.as_str() {
        "start" => ContainerAction::Start,
        "stop" => ContainerAction::Stop,
        "restart" => ContainerAction::Restart,
        "pause" => ContainerAction::Pause,
        "unpause" => ContainerAction::Unpause,
        _ => return Err(e(DevPilotError::Forbidden(action))),
    };
    eng(&s)
        .docker_default()
        .container_action(&id, a)
        .await
        .map_err(e)
}

#[tauri::command]
async fn docker_remove(
    s: State<'_, AppState>,
    kind: String,
    id: String,
    confirmed: bool,
    typed_name: Option<String>,
) -> R<()> {
    let d = eng(&s).docker_default();
    match kind.as_str() {
        "container" => d.remove_container(&id, confirmed).await,
        "image" => d.remove_image(&id, confirmed).await,
        "network" => d.remove_network(&id, confirmed).await,
        "volume" => d.remove_volume(&id, typed_name.as_deref()).await,
        _ => Err(DevPilotError::Forbidden(kind)),
    }
    .map_err(e)
}

#[tauri::command]
async fn docker_inspect(s: State<'_, AppState>, kind: String, id: String) -> R<Value> {
    eng(&s)
        .docker_default()
        .inspect(&kind, &id)
        .await
        .map_err(e)
}

#[tauri::command]
async fn docker_logs(s: State<'_, AppState>, id: String, tail: usize) -> R<String> {
    let l = eng(&s).docker_default().logs(&id, tail).await.map_err(e)?;
    Ok(devpilot_engine::security::redact(&l))
}

#[tauri::command]
async fn docker_prune(
    s: State<'_, AppState>,
    targets: Vec<PruneTarget>,
    confirmed: bool,
) -> R<Vec<String>> {
    eng(&s)
        .docker_default()
        .prune(&targets, confirmed)
        .await
        .map_err(e)
}

#[tauri::command]
async fn docker_start_desktop(s: State<'_, AppState>) -> R<Value> {
    devpilot_engine::docker::start_desktop().map_err(e)?;
    j(devpilot_engine::docker::wait_until_ready(
        &eng(&s).docker_default(),
        std::time::Duration::from_secs(180),
    )
    .await
    .map_err(e)?)
}

#[tauri::command]
async fn compose_ps(s: State<'_, AppState>, slug: String) -> R<Value> {
    let en = eng(&s);
    let cfg = en.project(&slug).map_err(e)?;
    let c = en.compose_for(&cfg);
    let (ps, deps) = tokio::join!(c.ps(), c.dependencies());
    Ok(json!({ "services": ps.map_err(e)?, "dependencies": deps.unwrap_or_default() }))
}

#[tauri::command]
async fn compose_action(
    s: State<'_, AppState>,
    slug: String,
    action: String,
    services: Vec<String>,
    task_id: Option<String>,
) -> R<Value> {
    let en = eng(&s);
    let cfg = en.project(&slug).map_err(e)?;
    let c = en.compose_for(&cfg);
    let cancel = task(&task_id);
    let sink = en.sink().as_ref();
    let r = match action.as_str() {
        "up" => c.up(&services, false, sink, &cancel).await,
        "build" if !services.is_empty() => c.up(&services, true, sink, &cancel).await,
        "down" => c.down(sink, &cancel).await,
        other => c.simple(other, &services, sink, &cancel).await,
    };
    done(&task_id);
    let o = r.map_err(e)?;
    en.record(Some(&slug), &o);
    j(o)
}

#[tauri::command]
async fn compose_logs(
    s: State<'_, AppState>,
    slug: String,
    services: Vec<String>,
    tail: usize,
) -> R<String> {
    let en = eng(&s);
    let cfg = en.project(&slug).map_err(e)?;
    let l = en
        .compose_for(&cfg)
        .logs(&services, tail)
        .await
        .map_err(e)?;
    Ok(devpilot_engine::security::redact(&l))
}

// ------------------------------------------------------------------ Symfony

#[tauri::command]
async fn symfony_info(s: State<'_, AppState>, slug: String, what: String) -> R<Value> {
    let en = eng(&s);
    let cfg = en.project(&slug).map_err(e)?;
    let sf = en.symfony_for(&cfg).map_err(e)?;
    match what.as_str() {
        "routes" => j(sf.routes().await.map_err(e)?),
        "commands" => j(sf.commands().await.map_err(e)?),
        "about" => j(sf.about().await.map_err(e)?),
        "migrations" => j(sf.migrations_status().await.map_err(e)?),
        "migrations_list" => j(sf.migrations_list().await.map_err(e)?),
        "php" => {
            let json = std::fs::read_to_string(Engine::fs_path(&cfg).join("composer.json"))
                .ok()
                .and_then(|t| serde_json::from_str(&t).ok());
            j(
                devpilot_engine::symfony::php_info(&en.php_target(&cfg), json.as_ref())
                    .await
                    .map_err(e)?,
            )
        }
        _ => Err(e(DevPilotError::Forbidden(what))),
    }
}

#[tauri::command]
async fn symfony_console(
    s: State<'_, AppState>,
    slug: String,
    args: Vec<String>,
    confirmed: bool,
    task_id: Option<String>,
) -> R<Value> {
    let en = eng(&s);
    let cfg = en.project(&slug).map_err(e)?;
    let sf = en.symfony_for(&cfg).map_err(e)?;
    let c = task(&task_id);
    let r = sf.console(&args, confirmed, en.sink().as_ref(), &c).await;
    done(&task_id);
    let o = r.map_err(e)?;
    en.record(Some(&slug), &o);
    j(o)
}

#[tauri::command]
async fn composer_run(
    s: State<'_, AppState>,
    slug: String,
    sub: String,
    args: Vec<String>,
    confirmed: bool,
    task_id: Option<String>,
) -> R<Value> {
    let en = eng(&s);
    let cfg = en.project(&slug).map_err(e)?;
    let c = devpilot_engine::symfony::Composer {
        target: en.php_target(&cfg),
    };
    let cancel = task(&task_id);
    let r = c
        .run(&sub, &args, confirmed, en.sink().as_ref(), &cancel)
        .await;
    done(&task_id);
    let o = r.map_err(e)?;
    en.record(Some(&slug), &o);
    j(o)
}

#[tauri::command]
async fn quality(
    s: State<'_, AppState>,
    slug: String,
    tools: Option<Vec<String>>,
    tests: bool,
    task_id: Option<String>,
) -> R<Value> {
    let en = eng(&s);
    let c = task(&task_id);
    let r = if tests {
        en.run_tests(&slug, &c).await
    } else {
        en.run_quality(&slug, tools.as_deref(), &c).await
    };
    done(&task_id);
    j(r.map_err(e)?)
}

// ---------------------------------------------------------------------- Git

#[tauri::command]
async fn git_overview(s: State<'_, AppState>, fetch: bool) -> R<Value> {
    let en = eng(&s);
    let projects = en.list_projects(false).map_err(e)?;
    let futs = projects.iter().map(|p| {
        let g = en.git_for(&p.config);
        let slug = p.slug.clone();
        async move {
            let fetch_error = if fetch {
                g.fetch().await.err().map(|x| x.to_string())
            } else {
                None
            };
            match g.status().await {
                Ok(st) => json!({ "project": slug, "status": st, "fetch_error": fetch_error }),
                Err(x) => json!({ "project": slug, "error": x.to_string() }),
            }
        }
    });
    let mut out = Vec::new();
    for f in futs {
        out.push(f.await);
    }
    Ok(Value::Array(out))
}

#[tauri::command]
async fn git_query(
    s: State<'_, AppState>,
    slug: String,
    what: String,
    arg: Option<String>,
) -> R<Value> {
    let en = eng(&s);
    let g = en.git_for(&en.project(&slug).map_err(e)?);
    match what.as_str() {
        "status" => j(g.status().await.map_err(e)?),
        "branches" => j(g.branches().await.map_err(e)?),
        "log" => j(g.log(100).await.map_err(e)?),
        "tags" => j(g.tags().await.map_err(e)?),
        "graph" => j(g
            .graph(arg.as_deref().and_then(|a| a.parse().ok()).unwrap_or(400))
            .await
            .map_err(e)?),
        "show" => j(g.show(arg.as_deref().unwrap_or("")).await.map_err(e)?),
        "remotes" => j(g.remotes().await.map_err(e)?),
        "operation" => j(g.operation_in_progress().await.map_err(e)?),
        "diff" => j(g.diff(false, arg.as_deref()).await.map_err(e)?),
        "diff_staged" => j(g.diff(true, arg.as_deref()).await.map_err(e)?),
        _ => Err(e(DevPilotError::Forbidden(what))),
    }
}

#[tauri::command]
async fn git_action(
    s: State<'_, AppState>,
    slug: String,
    action: String,
    arg: Option<String>,
    paths: Option<Vec<String>>,
    confirmed: bool,
) -> R<String> {
    let en = eng(&s);
    let g = en.git_for(&en.project(&slug).map_err(e)?);
    let arg_req = || {
        arg.clone()
            .ok_or_else(|| e(DevPilotError::InvalidConfig("argument manquant".into())))
    };
    match action.as_str() {
        "fetch" => g.fetch().await.map_err(e),
        "pull" => g.pull().await.map_err(e),
        "push" => g
            .push(arg.as_deref() == Some("set-upstream"), confirmed)
            .await
            .map_err(e),
        "switch" => g.switch(&arg_req()?).await.map(|_| "ok".into()).map_err(e),
        "create_branch" => g
            .create_branch(&arg_req()?, None)
            .await
            .map(|_| "ok".into())
            .map_err(e),
        "delete_branch" => g
            .delete_branch(&arg_req()?, confirmed)
            .await
            .map(|_| "ok".into())
            .map_err(e),
        "stage" => g
            .stage(&paths.unwrap_or_default())
            .await
            .map(|_| "ok".into())
            .map_err(e),
        "unstage" => g
            .unstage(&paths.unwrap_or_default())
            .await
            .map(|_| "ok".into())
            .map_err(e),
        "commit" => g.commit(&arg_req()?, false, confirmed).await.map_err(e),
        "amend" => g.commit(&arg_req()?, true, confirmed).await.map_err(e),
        "stash" => g.stash("push", arg.as_deref()).await.map_err(e),
        "stash_pop" => g.stash("pop", None).await.map_err(e),
        "merge" | "rebase" | "cherry-pick" => g
            .integrate(&action, &arg_req()?, confirmed)
            .await
            .map_err(e),
        "abort" | "continue" => g.finish_operation(&action).await.map_err(e),
        _ => Err(e(DevPilotError::Forbidden(action))),
    }
}

// ------------------------------------------------------------------- GitLab

#[tauri::command]
async fn gitlab_accounts(s: State<'_, AppState>, verify: bool) -> R<Value> {
    j(eng(&s).gitlab_status(verify).await.map_err(e)?)
}

#[tauri::command]
async fn gitlab_login(
    s: State<'_, AppState>,
    url: String,
    token: String,
    make_default: bool,
) -> R<Value> {
    j(eng(&s)
        .gitlab_login(&url, &token, make_default)
        .await
        .map_err(e)?)
}

#[tauri::command]
async fn gitlab_logout(s: State<'_, AppState>, url: String, username: String) -> R<()> {
    eng(&s).gitlab_logout(&url, &username).map_err(e)
}

async fn gl_project(
    en: &Engine,
    slug: &Option<String>,
) -> R<(devpilot_engine::git::gitlab::GitLab, Option<String>)> {
    match slug {
        Some(s) => {
            let cfg = en.project(s).map_err(e)?;
            let (c, p) = en.gitlab_project_of(&cfg).await.map_err(e)?;
            Ok((c, Some(p)))
        }
        None => Ok((en.gitlab_client(None).map_err(e)?, None)),
    }
}

#[tauri::command]
async fn gitlab_merge_requests(
    s: State<'_, AppState>,
    slug: Option<String>,
    scope: MrScope,
    state: String,
) -> R<Value> {
    let (c, p) = gl_project(eng(&s), &slug).await?;
    j(c.merge_requests(scope, &state, p.as_deref())
        .await
        .map_err(e)?)
}

#[tauri::command]
async fn gitlab_mr_detail(s: State<'_, AppState>, slug: String, iid: u64) -> R<Value> {
    let (c, p) = gl_project(eng(&s), &Some(slug)).await?;
    let p = p.unwrap_or_default();
    let (mr, appr, disc, diffs) = tokio::join!(
        c.merge_request(&p, iid),
        c.mr_approvals(&p, iid),
        c.mr_discussions(&p, iid),
        c.mr_changes(&p, iid)
    );
    Ok(
        json!({ "mr": mr.map_err(e)?, "approvals": appr.ok(), "discussions": disc.unwrap_or_default(), "diffs": diffs.unwrap_or_default() }),
    )
}

#[tauri::command]
async fn gitlab_mr_action(
    s: State<'_, AppState>,
    slug: String,
    iid: u64,
    action: String,
    body: Option<String>,
    confirmed: bool,
) -> R<Value> {
    let (c, p) = gl_project(eng(&s), &Some(slug)).await?;
    let p = p.unwrap_or_default();
    match action.as_str() {
        "approve" => j(c.approve(&p, iid).await.map_err(e)?),
        "merge" => j(c.merge(&p, iid, confirmed).await.map_err(e)?),
        "comment" => j(c
            .comment_merge_request(&p, iid, body.as_deref().unwrap_or(""))
            .await
            .map_err(e)?),
        "ready" | "draft" => {
            let mr = c.merge_request(&p, iid).await.map_err(e)?;
            let title = mr
                .title
                .trim_start_matches("Draft:")
                .trim_start_matches("[Draft]")
                .trim()
                .to_string();
            let title = if action == "draft" {
                format!("Draft: {title}")
            } else {
                title
            };
            j(c.update_merge_request(&p, iid, json!({ "title": title }))
                .await
                .map_err(e)?)
        }
        _ => Err(e(DevPilotError::Forbidden(action))),
    }
}

#[tauri::command]
async fn gitlab_create_mr(
    s: State<'_, AppState>,
    slug: String,
    title: Option<String>,
    description: Option<String>,
    issue: Option<u64>,
    draft: bool,
    confirmed: bool,
) -> R<Value> {
    j(eng(&s)
        .create_mr_for_current_branch(&slug, title, description, issue, &[], draft, confirmed)
        .await
        .map_err(e)?)
}

#[tauri::command]
async fn gitlab_pipelines(
    s: State<'_, AppState>,
    slug: String,
    git_ref: Option<String>,
) -> R<Value> {
    let (c, p) = gl_project(eng(&s), &Some(slug)).await?;
    j(
        c.pipelines(&p.unwrap_or_default(), git_ref.as_deref(), None)
            .await
            .map_err(e)?,
    )
}

#[tauri::command]
async fn gitlab_pipeline_jobs(s: State<'_, AppState>, slug: String, id: u64) -> R<Value> {
    let (c, p) = gl_project(eng(&s), &Some(slug)).await?;
    let jobs = c
        .pipeline_jobs(&p.unwrap_or_default(), id)
        .await
        .map_err(e)?;
    j(jobs
        .into_iter()
        .map(|jb| {
            let dep = jb.is_deployment();
            json!({ "job": jb, "deployment": dep })
        })
        .collect::<Vec<_>>())
}

#[tauri::command]
async fn gitlab_job_log(s: State<'_, AppState>, slug: String, id: u64) -> R<String> {
    let (c, p) = gl_project(eng(&s), &Some(slug)).await?;
    Ok(devpilot_engine::security::redact(
        &c.job_log(&p.unwrap_or_default(), id).await.map_err(e)?,
    ))
}

#[tauri::command]
async fn gitlab_ci_action(
    s: State<'_, AppState>,
    slug: String,
    action: String,
    id: u64,
    confirmed: bool,
) -> R<Value> {
    let (c, p) = gl_project(eng(&s), &Some(slug)).await?;
    let p = p.unwrap_or_default();
    match action.as_str() {
        "retry_job" => j(c.retry_job(&p, id, confirmed).await.map_err(e)?),
        "play_job" => j(c.play_job(&p, id, confirmed).await.map_err(e)?),
        "retry_pipeline" => j(c.retry_pipeline(&p, id, confirmed).await.map_err(e)?),
        "cancel_pipeline" => j(c.cancel_pipeline(&p, id, confirmed).await.map_err(e)?),
        _ => Err(e(DevPilotError::Forbidden(action))),
    }
}

#[tauri::command]
async fn gitlab_issues(
    s: State<'_, AppState>,
    slug: Option<String>,
    assigned_to_me: bool,
    state: String,
    search: Option<String>,
) -> R<Value> {
    let (c, p) = gl_project(eng(&s), &slug).await?;
    j(
        c.issues(assigned_to_me, &state, p.as_deref(), search.as_deref())
            .await
            .map_err(e)?,
    )
}

#[tauri::command]
async fn gitlab_start_issue(
    s: State<'_, AppState>,
    slug: String,
    iid: u64,
    kind: Option<String>,
    create: bool,
) -> R<Value> {
    j(eng(&s)
        .start_issue(&slug, iid, kind.as_deref(), create)
        .await
        .map_err(e)?)
}

#[tauri::command]
async fn gitlab_ci_lint(s: State<'_, AppState>, slug: String) -> R<Value> {
    let en = eng(&s);
    let cfg = en.project(&slug).map_err(e)?;
    let content = std::fs::read_to_string(Engine::fs_path(&cfg).join(".gitlab-ci.yml"))
        .map_err(|x| e(x.into()))?;
    let (c, p) = en.gitlab_project_of(&cfg).await.map_err(e)?;
    let r = c.ci_lint(&p, &content).await.map_err(e)?;
    Ok(json!({ "content": content, "result": r }))
}

// ------------------------------------------------------------ notifications forges

#[tauri::command]
async fn forge_notif_settings(s: State<'_, AppState>) -> R<Value> {
    j(eng(&s).forge_notif_settings().map_err(e)?)
}

#[tauri::command]
async fn save_forge_notif_settings(
    s: State<'_, AppState>,
    settings: devpilot_engine::notify::ForgeNotifSettings,
) -> R<()> {
    eng(&s).save_forge_notif_settings(&settings).map_err(e)
}

#[tauri::command]
async fn poll_forges(s: State<'_, AppState>) -> R<Value> {
    j(eng(&s).poll_forges().await.map_err(e)?)
}

#[tauri::command]
async fn ci_overview(s: State<'_, AppState>, slug: String, lint: bool) -> R<Value> {
    j(eng(&s).ci_overview(&slug, lint).await.map_err(e)?)
}

#[tauri::command]
async fn gitlab_registry(s: State<'_, AppState>, slug: String) -> R<Value> {
    let (c, p) = gl_project(eng(&s), &Some(slug)).await?;
    let p = p.unwrap_or_default();
    let repos = c.registry_repositories(&p).await.map_err(e)?;
    let mut out = Vec::new();
    for r in repos.into_iter().take(20) {
        let id = r["id"].as_u64().unwrap_or(0);
        let tags = c.registry_tags(&p, id).await.unwrap_or_default();
        out.push(json!({ "repository": r, "tags": tags }));
    }
    Ok(Value::Array(out))
}

// ---------------------------------------------------------- Database Manager

use devpilot_engine::db::DbConnection;

#[tauri::command]
async fn db_connections(s: State<'_, AppState>) -> R<Value> {
    let en = eng(&s);
    let list = en.db_connections().map_err(e)?;
    j(list
        .into_iter()
        .map(|c| {
            let local = c.is_local();
            json!({ "connection": c, "local": local })
        })
        .collect::<Vec<_>>())
}

#[tauri::command]
async fn db_save(
    s: State<'_, AppState>,
    connection: DbConnection,
    password: Option<String>,
) -> R<()> {
    eng(&s)
        .save_db_connection(connection, password.as_deref())
        .map_err(e)
}

#[tauri::command]
async fn db_remove(s: State<'_, AppState>, name: String) -> R<()> {
    eng(&s).remove_db_connection(&name).map_err(e)
}

#[tauri::command]
async fn db_action(
    s: State<'_, AppState>,
    name: String,
    action: String,
    database: Option<String>,
    table: Option<String>,
    sql: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
    confirmed: bool,
) -> R<Value> {
    let en = eng(&s);
    let d = database.as_deref().filter(|x| !x.is_empty());
    match action.as_str() {
        "test" => j(en.db_test(&name).await.map_err(e)?),
        "databases" => j(en.db_databases(&name).await.map_err(e)?),
        "tables" => j(en.db_tables(&name, d).await.map_err(e)?),
        "columns" => j(en
            .db_columns(&name, d, table.as_deref().unwrap_or(""))
            .await
            .map_err(e)?),
        "browse" => j(en
            .db_browse(
                &name,
                d,
                table.as_deref().unwrap_or(""),
                limit.unwrap_or(100),
                offset.unwrap_or(0),
            )
            .await
            .map_err(e)?),
        "query" => j(en
            .db_query(&name, d, sql.as_deref().unwrap_or(""), confirmed)
            .await
            .map_err(e)?),
        "history" => j(en.db_history().map_err(e)?),
        "dump" => {
            let dir = en.paths().backups_dir();
            std::fs::create_dir_all(&dir).map_err(|x| e(x.into()))?;
            let ext = if en
                .db_connections()
                .map_err(e)?
                .iter()
                .any(|c| c.name == name && c.kind == devpilot_engine::db::DbKind::Sqlite)
            {
                "db"
            } else {
                "sql"
            };
            let dest = dir.join(format!(
                "{}-{}.{ext}",
                devpilot_engine::core::slugify(&name),
                chrono::Local::now().format("%Y%m%d-%H%M%S")
            ));
            j(en.db_dump(&name, d, &dest).await.map_err(e)?)
        }
        "backups" => j(en.db_backups(&name, d).await.map_err(e)?),
        "restore" => {
            // Uniquement un fichier listé du dossier de sauvegardes (pas de chemin arbitraire).
            let file = sql.unwrap_or_default();
            if !en
                .db_backups(&name, d)
                .await
                .map_err(e)?
                .iter()
                .any(|b| b.file == file)
            {
                return Err(e(DevPilotError::Forbidden(format!(
                    "sauvegarde inconnue : {file}"
                ))));
            }
            let local = en.paths().backups_dir().join(&file);
            // SQL Server : chemin côté serveur, issu de l'historique msdb.
            let src = if local.is_file() {
                local
            } else {
                std::path::PathBuf::from(&file)
            };
            j(en.db_restore(&name, d, &src, confirmed).await.map_err(e)?)
        }
        _ => Err(e(DevPilotError::Forbidden(action))),
    }
}

#[tauri::command]
async fn db_suggestions(s: State<'_, AppState>) -> R<Value> {
    j(eng(&s).db_suggestions().await.map_err(e)?)
}

// --------------------------------------------------------------- API Client

/// Envoi d'une requête HTTP (toujours à l'initiative de l'utilisateur).
#[tauri::command]
async fn http_send(
    s: State<'_, AppState>,
    request: devpilot_engine::http::HttpRequest,
) -> R<Value> {
    let r = devpilot_engine::http::send(&request).await.map_err(e)?;
    let line = format!("{} {}", request.method.to_ascii_uppercase(), request.url);
    let _ = eng(&s).store().record_command(
        &devpilot_engine::core::new_run_id(),
        None,
        &line,
        "API Client",
        Some(if r.status < 400 {
            0
        } else {
            i32::from(r.status)
        }),
        r.duration_ms,
    );
    j(r)
}

fn api_secret_key(name: &str) -> R<String> {
    if name.is_empty() || name.len() > 200 || name.chars().any(|c| c.is_control()) {
        return Err(e(DevPilotError::InvalidConfig(
            "nom de secret invalide".into(),
        )));
    }
    Ok(format!("api:{name}"))
}

/// Variables secrètes de l'API Client : Gestionnaire d'identifiants Windows.
#[tauri::command]
async fn api_secret_set(name: String, value: Option<String>) -> R<()> {
    let k = api_secret_key(&name)?;
    match value {
        Some(v) if !v.is_empty() => devpilot_engine::security::SecretStore::set(&k, &v),
        _ => devpilot_engine::security::SecretStore::delete(&k),
    }
    .map_err(e)
}

#[tauri::command]
async fn api_secret_get(name: String) -> R<Option<String>> {
    devpilot_engine::security::SecretStore::get(&api_secret_key(&name)?).map_err(e)
}

// ------------------------------------------------------------------- GitHub

#[tauri::command]
async fn project_forge(
    s: State<'_, AppState>,
    slug: String,
) -> R<Option<devpilot_engine::github::Forge>> {
    let en = eng(&s);
    let cfg = en.project(&slug).map_err(e)?;
    Ok(en.forge_of(&cfg).await)
}

#[tauri::command]
async fn github_accounts(s: State<'_, AppState>, verify: bool) -> R<Value> {
    j(eng(&s).github_status(verify).await.map_err(e)?)
}

#[tauri::command]
async fn github_login(
    s: State<'_, AppState>,
    host: String,
    token: String,
    make_default: bool,
) -> R<Value> {
    j(eng(&s)
        .github_login(&host, &token, make_default)
        .await
        .map_err(e)?)
}

#[tauri::command]
async fn github_logout(s: State<'_, AppState>, host: String, username: String) -> R<()> {
    eng(&s).github_logout(&host, &username).map_err(e)
}

async fn gh_repo(
    en: &Engine,
    slug: &Option<String>,
) -> R<(devpilot_engine::git::github::GitHub, Option<String>)> {
    match slug {
        Some(sl) => {
            let cfg = en.project(sl).map_err(e)?;
            let (c, r) = en.github_repo_of(&cfg).await.map_err(e)?;
            Ok((c, Some(r)))
        }
        None => Ok((en.github_client(None).map_err(e)?, None)),
    }
}

#[tauri::command]
async fn github_prs(
    s: State<'_, AppState>,
    slug: Option<String>,
    scope: devpilot_engine::git::github::PrScope,
    state: String,
) -> R<Value> {
    let (c, r) = gh_repo(eng(&s), &slug).await?;
    j(c.pull_requests(scope, &state, r.as_deref())
        .await
        .map_err(e)?)
}

#[tauri::command]
async fn github_pr_action(
    s: State<'_, AppState>,
    slug: String,
    number: u64,
    action: String,
    body: Option<String>,
    method: Option<String>,
    confirmed: bool,
) -> R<Value> {
    let (c, r) = gh_repo(eng(&s), &Some(slug)).await?;
    let r = r.unwrap_or_default();
    match action.as_str() {
        "approve" => j(c.approve(&r, number).await.map_err(e)?),
        "comment" => j(c
            .comment(&r, number, body.as_deref().unwrap_or(""))
            .await
            .map_err(e)?),
        "merge" => j(c
            .merge(&r, number, method.as_deref().unwrap_or("squash"), confirmed)
            .await
            .map_err(e)?),
        _ => Err(e(DevPilotError::Forbidden(action))),
    }
}

#[tauri::command]
async fn github_pr_detail(s: State<'_, AppState>, slug: String, number: u64) -> R<Value> {
    let (c, r) = gh_repo(eng(&s), &Some(slug)).await?;
    let r = r.unwrap_or_default();
    let (pr, reviews, files, comments) = tokio::join!(
        c.pull_request(&r, number),
        c.pr_reviews(&r, number),
        c.pr_files(&r, number),
        c.comments(&r, number)
    );
    Ok(
        json!({ "pr": pr.map_err(e)?, "reviews": reviews.unwrap_or_default(), "files": files.unwrap_or_default(), "comments": comments.unwrap_or_default() }),
    )
}

#[tauri::command]
async fn github_create_pr(
    s: State<'_, AppState>,
    slug: String,
    title: Option<String>,
    body: Option<String>,
    issue: Option<u64>,
    draft: bool,
    confirmed: bool,
) -> R<Value> {
    j(eng(&s)
        .create_pr_for_current_branch(&slug, title, body, issue, draft, confirmed)
        .await
        .map_err(e)?)
}

#[tauri::command]
async fn github_runs(s: State<'_, AppState>, slug: String, branch: Option<String>) -> R<Value> {
    let (c, r) = gh_repo(eng(&s), &Some(slug)).await?;
    let runs = c
        .workflow_runs(&r.unwrap_or_default(), branch.as_deref())
        .await
        .map_err(e)?;
    j(runs
        .into_iter()
        .map(|x| {
            let st = x.effective_status();
            json!({ "run": x, "status": st })
        })
        .collect::<Vec<_>>())
}

#[tauri::command]
async fn github_run_jobs(s: State<'_, AppState>, slug: String, id: u64) -> R<Value> {
    let (c, r) = gh_repo(eng(&s), &Some(slug)).await?;
    let jobs = c.run_jobs(&r.unwrap_or_default(), id).await.map_err(e)?;
    j(jobs
        .into_iter()
        .map(|jb| {
            let dep = jb.is_deployment();
            json!({ "job": jb, "deployment": dep })
        })
        .collect::<Vec<_>>())
}

#[tauri::command]
async fn github_job_log(s: State<'_, AppState>, slug: String, id: u64) -> R<String> {
    let (c, r) = gh_repo(eng(&s), &Some(slug)).await?;
    Ok(devpilot_engine::security::redact(
        &c.job_log(&r.unwrap_or_default(), id).await.map_err(e)?,
    ))
}

#[tauri::command]
async fn github_run_action(
    s: State<'_, AppState>,
    slug: String,
    action: String,
    id: u64,
    confirmed: bool,
) -> R<()> {
    let (c, r) = gh_repo(eng(&s), &Some(slug)).await?;
    let r = r.unwrap_or_default();
    match action.as_str() {
        "rerun" => c.rerun(&r, id, false, confirmed).await,
        "rerun_failed" => c.rerun(&r, id, true, confirmed).await,
        "cancel" => c.cancel_run(&r, id, confirmed).await,
        _ => Err(DevPilotError::Forbidden(action)),
    }
    .map_err(e)
}

#[tauri::command]
async fn github_issues(
    s: State<'_, AppState>,
    slug: Option<String>,
    assigned_to_me: bool,
    state: String,
) -> R<Value> {
    let (c, r) = gh_repo(eng(&s), &slug).await?;
    let list = c
        .issues(r.as_deref(), assigned_to_me, &state)
        .await
        .map_err(e)?;
    j(list
        .into_iter()
        .map(|i| {
            let repo = i.repository();
            json!({ "issue": i, "repository": repo })
        })
        .collect::<Vec<_>>())
}

#[tauri::command]
async fn github_start_issue(
    s: State<'_, AppState>,
    slug: String,
    number: u64,
    kind: Option<String>,
    create: bool,
) -> R<Value> {
    j(eng(&s)
        .start_github_issue(&slug, number, kind.as_deref(), create)
        .await
        .map_err(e)?)
}

// ---------------------------------------------------------- Workday / flows

#[tauri::command]
async fn workday_profiles(s: State<'_, AppState>) -> R<Value> {
    j(eng(&s).workday_profiles().map_err(e)?)
}

#[tauri::command]
async fn save_workday_profiles(
    s: State<'_, AppState>,
    profiles: Vec<devpilot_engine::workday::WorkdayProfile>,
) -> R<()> {
    eng(&s).save_workday_profiles(&profiles).map_err(e)
}

#[tauri::command]
async fn workday_status(s: State<'_, AppState>) -> R<Value> {
    j(eng(&s).store().current_workday().map_err(e)?)
}

#[tauri::command]
async fn workday_start(
    s: State<'_, AppState>,
    profile: Option<String>,
    dry_run: bool,
    task_id: Option<String>,
) -> R<Value> {
    let c = task(&task_id);
    let r = eng(&s)
        .start_workday(profile.as_deref(), dry_run, true, &c)
        .await;
    done(&task_id);
    j(r.map_err(e)?)
}

#[tauri::command]
async fn workday_stop(s: State<'_, AppState>, dry_run: bool, task_id: Option<String>) -> R<Value> {
    let c = task(&task_id);
    let r = eng(&s).stop_workday(dry_run, &c).await;
    done(&task_id);
    j(r.map_err(e)?)
}

#[tauri::command]
async fn workflows(s: State<'_, AppState>) -> R<Value> {
    Ok(
        json!({ "workflows": eng(&s).list_workflows().map_err(e)?, "actions": devpilot_engine::ACTIONS, "dir": eng(&s).paths().workflows_dir() }),
    )
}

#[tauri::command]
async fn workflow_get(s: State<'_, AppState>, name: String) -> R<Value> {
    let w = eng(&s).load_workflow(&name).map_err(e)?;
    Ok(json!({ "workflow": w, "toml": w.to_toml().map_err(e)? }))
}

#[tauri::command]
async fn workflow_save(s: State<'_, AppState>, toml: String) -> R<String> {
    let w = devpilot_engine::workflow::Workflow::from_toml(&toml).map_err(e)?;
    Ok(eng(&s).save_workflow(&w).map_err(e)?.display().to_string())
}

#[tauri::command]
async fn workflow_run(
    s: State<'_, AppState>,
    name: String,
    dry_run: bool,
    vars: BTreeMap<String, String>,
    task_id: Option<String>,
) -> R<Value> {
    let c = task(&task_id);
    let r = eng(&s).run_workflow(&name, dry_run, &vars, &c).await;
    done(&task_id);
    j(r.map_err(e)?)
}

#[tauri::command]
async fn report_daily(s: State<'_, AppState>, days: Option<i64>) -> R<Value> {
    let since = days.map(|d| chrono::Utc::now() - chrono::Duration::days(d));
    let r = eng(&s).daily_report(since).await.map_err(e)?;
    Ok(json!({ "report": r, "markdown": r.to_markdown() }))
}

#[tauri::command]
async fn add_note(s: State<'_, AppState>, text: String) -> R<()> {
    eng(&s).store().add_note(&text).map_err(e)
}

// ------------------------------------------------------------------ Système

#[tauri::command]
async fn system_snapshot() -> R<Value> {
    j(devpilot_engine::monitor::snapshot().await)
}

#[tauri::command]
async fn system_processes(limit: usize) -> R<Value> {
    j(devpilot_engine::monitor::processes(limit).await)
}

#[tauri::command]
async fn ports(s: State<'_, AppState>, all: bool, wsl: Option<String>) -> R<Value> {
    let mut p = devpilot_engine::monitor::windows_ports(!all)
        .await
        .map_err(e)?;
    if let Some(d) = wsl {
        let ex = devpilot_engine::executor::WslExecutor::new(Some(d));
        p.extend(devpilot_engine::monitor::wsl_ports(&ex).await.map_err(e)?);
    }
    let projects = eng(&s).list_projects(false).map_err(e)?;
    j(p.into_iter()
        .map(|x| {
            let owner: Vec<String> = projects
                .iter()
                .filter(|pr| pr.config.project.ports.contains(&x.port))
                .map(|pr| pr.slug.clone())
                .collect();
            json!({ "port": x, "projects": owner })
        })
        .collect::<Vec<_>>())
}

#[tauri::command]
async fn kill_process(pid: u32, confirmed: bool) -> R<String> {
    devpilot_engine::monitor::kill_process(pid, confirmed)
        .await
        .map_err(e)
}

#[tauri::command]
async fn wsl_status() -> R<Value> {
    j(devpilot_engine::executor::wsl::status().await)
}

pub fn handlers() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        cancel_task,
        crate::desktop::desktop_settings,
        crate::desktop::set_autostart,
        crate::desktop::set_global_shortcut,
        forge_notif_settings,
        github_pr_detail,
        http_send,
        db_connections,
        db_save,
        db_remove,
        db_action,
        db_suggestions,
        crate::terminal::pty_open,
        crate::terminal::pty_write,
        crate::terminal::pty_resize,
        crate::terminal::pty_close,
        crate::terminal::open_windows_terminal,
        api_secret_set,
        api_secret_get,
        ci_overview,
        gitlab_registry,
        save_forge_notif_settings,
        poll_forges,
        project_forge,
        github_accounts,
        github_login,
        github_logout,
        github_prs,
        github_pr_action,
        github_create_pr,
        github_runs,
        github_run_jobs,
        github_job_log,
        github_run_action,
        github_issues,
        github_start_issue,
        app_info,
        overview,
        get_setting,
        set_setting,
        reset_settings,
        notifications,
        mark_notifications_read,
        history,
        list_projects,
        get_project,
        scan_project,
        validate_project_toml,
        add_project,
        add_project_config,
        update_project_config,
        project_config_toml,
        update_project,
        duplicate_project,
        archive_project,
        remove_project,
        start_project,
        project_quick_fix,
        stop_project,
        restart_project,
        doctor,
        run_fix,
        open_project,
        open_url,
        detect_ides,
        processes_list,
        process_logs,
        process_stop,
        docker_status,
        docker_list,
        docker_container_action,
        docker_remove,
        docker_inspect,
        docker_logs,
        docker_prune,
        docker_start_desktop,
        compose_ps,
        compose_action,
        compose_logs,
        symfony_info,
        symfony_console,
        composer_run,
        quality,
        git_overview,
        git_query,
        git_action,
        gitlab_accounts,
        gitlab_login,
        gitlab_logout,
        gitlab_merge_requests,
        gitlab_mr_detail,
        gitlab_mr_action,
        gitlab_create_mr,
        gitlab_pipelines,
        gitlab_pipeline_jobs,
        gitlab_job_log,
        gitlab_ci_action,
        gitlab_issues,
        gitlab_start_issue,
        gitlab_ci_lint,
        workday_profiles,
        save_workday_profiles,
        workday_status,
        workday_start,
        workday_stop,
        workflows,
        workflow_get,
        workflow_save,
        workflow_run,
        report_daily,
        add_note,
        system_snapshot,
        system_processes,
        ports,
        kill_process,
        wsl_status
    ]
}
