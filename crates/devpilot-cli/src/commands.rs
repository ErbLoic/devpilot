//! Exécution des sous-commandes. Chaque commande délègue à `devpilot-engine`.

use crate::output::{confirm, human_bytes, table, CliSink, Out};
use crate::*;
use devpilot_engine::config::{EnvKind, ProjectConfig};
use devpilot_engine::core::{DevPilotError, Result};
use devpilot_engine::docker::{ContainerAction, PruneTarget};
use devpilot_engine::doctor::CheckStatus;
use devpilot_engine::executor::CancellationToken;
use devpilot_engine::git::gitlab::MrScope;
use devpilot_engine::lifecycle::{LifecycleReport, StartOptions};
use devpilot_engine::Engine;
use std::collections::BTreeMap;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

pub(crate) struct Ctx<'a> {
    pub(crate) e: Engine,
    pub(crate) g: &'a Global,
    pub(crate) out: Out,
    pub(crate) cancel: CancellationToken,
}

impl Ctx<'_> {
    pub(crate) fn project(&self, explicit: Option<&String>) -> Result<ProjectConfig> {
        self.e
            .resolve_project(explicit.or(self.g.project.as_ref()).map(|s| s.as_str()))
    }

    /// Exécute `f(confirmé)` ; si une confirmation est requise, la demande
    /// interactivement (ou échoue en mode non interactif sans --yes).
    pub(crate) async fn confirmed<T, F, Fut>(&self, f: F) -> Result<T>
    where
        F: Fn(bool) -> Fut,
        Fut: Future<Output = Result<T>>,
    {
        match f(self.g.yes).await {
            Err(DevPilotError::ConfirmationRequired(msg)) if !self.g.yes => {
                if confirm(&format!("Confirmer : {msg} ?"), false) {
                    f(true).await
                } else {
                    Err(DevPilotError::ConfirmationRequired(msg))
                }
            }
            r => r,
        }
    }
}

pub async fn dispatch(cli: &Cli, out: Out) -> Result<u8> {
    let sink = Arc::new(CliSink { out });
    let e = Engine::open(sink)?;
    let cancel = CancellationToken::new();
    let c2 = cancel.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            c2.cancel();
        }
    });
    let ctx = Ctx {
        e,
        g: &cli.global,
        out,
        cancel,
    };
    match &cli.cmd {
        Cmd::Gui => gui(&ctx),
        Cmd::Status => status(&ctx).await,
        Cmd::Doctor => doctor(&ctx, None, None).await,
        Cmd::Project(p) => project(&ctx, p).await,
        Cmd::Workday(w) => workday(&ctx, w).await,
        Cmd::Docker(d) => docker(&ctx, d).await,
        Cmd::Symfony(s) => symfony(&ctx, s).await,
        Cmd::Composer { sub, args } => {
            let cfg = ctx.project(None)?;
            let c = devpilot_engine::symfony::Composer {
                target: ctx.e.php_target(&cfg),
            };
            let o = ctx
                .confirmed(|y| c.run(sub, args, y, ctx.e.sink().as_ref(), &ctx.cancel))
                .await?;
            ctx.e.record(Some(cfg.slug()), &o);
            finish_output(&ctx, &o)
        }
        Cmd::Php => {
            let cfg = ctx.project(None)?;
            let json = std::fs::read_to_string(Engine::fs_path(&cfg).join("composer.json"))
                .ok()
                .and_then(|t| serde_json::from_str(&t).ok());
            let info =
                devpilot_engine::symfony::php_info(&ctx.e.php_target(&cfg), json.as_ref()).await?;
            out.result(&info, || {
                format!(
                    "PHP {}\nBinaire : {}\nExtensions ({}) : {}\nManquantes : {}",
                    info.version.clone().unwrap_or_default(),
                    info.binary.clone().unwrap_or_default(),
                    info.extensions.len(),
                    info.extensions.join(", "),
                    if info.missing_extensions.is_empty() {
                        "aucune".into()
                    } else {
                        out.err(&info.missing_extensions.join(", "))
                    }
                )
            });
            Ok(0)
        }
        Cmd::Git(g) => git(&ctx, g).await,
        Cmd::Gitlab(g) => gitlab(&ctx, g).await,
        Cmd::Github(g) => crate::github::github(&ctx, g).await,
        Cmd::Db(d) => db(&ctx, d).await,
        Cmd::Ci { lint } => {
            let cfg = ctx.project(None)?;
            let ov = ctx.e.ci_overview(cfg.slug(), *lint).await?;
            out.result(&ov, || {
                let mut s = String::new();
                if !ov.triggers.is_empty() {
                    s.push_str(&format!(
                        "Déclencheurs : {}
",
                        ov.triggers.join(", ")
                    ));
                }
                if !ov.includes.is_empty() {
                    s.push_str(&format!(
                        "Includes : {}
",
                        ov.includes.join(", ")
                    ));
                }
                for st in &ov.stages {
                    s.push_str(&format!(
                        "
{}
",
                        out.bold(st)
                    ));
                    for j in ov.jobs.iter().filter(|j| &j.stage == st) {
                        s.push_str(&format!(
                            "  • {}{}{}
",
                            j.name,
                            if j.needs.is_empty() {
                                String::new()
                            } else {
                                out.dim(&format!(" ← {}", j.needs.join(", ")))
                            },
                            j.when
                                .as_ref()
                                .map(|w| out.warn(&format!(" [{w}]")))
                                .unwrap_or_default()
                        ));
                    }
                }
                if !ov.variables.is_empty() {
                    s.push_str(&format!(
                        "
Variables référencées : {}
",
                        ov.variables.join(", ")
                    ));
                }
                if let Some(l) = &ov.lint {
                    s.push_str(&format!(
                        "
CI Lint : {}
",
                        if l["valid"].as_bool() == Some(true) {
                            out.ok("valide")
                        } else {
                            out.err("invalide")
                        }
                    ));
                }
                if let Some(e) = &ov.lint_error {
                    s.push_str(&format!(
                        "
CI Lint indisponible : {e}
"
                    ));
                }
                s
            });
            Ok(0)
        }
        Cmd::Quality(q) => quality(&ctx, q).await,
        Cmd::Test(TestCmd::Run) => {
            let cfg = ctx.project(None)?;
            let r = ctx.e.run_tests(cfg.slug(), &ctx.cancel).await?;
            print_quality(&ctx, &r)
        }
        Cmd::Ports(p) => ports(&ctx, p).await,
        Cmd::Wsl(_) => {
            let st = devpilot_engine::executor::wsl::status().await;
            out.result(&st, || {
                let mut s = format!(
                    "WSL : {}\n",
                    if st.installed {
                        out.ok("installé")
                    } else {
                        out.warn("non installé")
                    }
                );
                if let Some(e) = &st.error {
                    s.push_str(&format!("{}\n", out.dim(e)));
                }
                s + &table(
                    &["distribution", "état", "version", "défaut"],
                    st.distributions
                        .iter()
                        .map(|d| {
                            vec![
                                d.name.clone(),
                                out.status_badge(&d.state.to_lowercase()),
                                d.version.to_string(),
                                if d.is_default {
                                    "*".into()
                                } else {
                                    String::new()
                                },
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        Cmd::Workflow(w) => workflow(&ctx, w).await,
        Cmd::Logs {
            follow,
            tail,
            services,
        } => {
            let cfg = ctx.project(None)?;
            if !cfg.docker.enabled {
                return Err(DevPilotError::InvalidConfig(
                    "ce projet n'utilise pas Docker Compose".into(),
                ));
            }
            let compose = ctx.e.compose_for(&cfg);
            if *follow {
                let spec = compose.follow_logs_spec(services)?;
                let ex = ctx.e.executor(&cfg);
                match ex.run(&spec, ctx.e.sink().as_ref(), &ctx.cancel).await {
                    Ok(_) | Err(DevPilotError::Cancelled) => Ok(0),
                    Err(e) => Err(e),
                }
            } else {
                let text = compose.logs(services, *tail).await?;
                out.result(&serde_json::json!({ "logs": text }), || {
                    devpilot_engine::security::redact(&text)
                });
                Ok(0)
            }
        }
        Cmd::Report(ReportCmd::Daily { format, days }) => {
            let since = days.map(|d| chrono::Utc::now() - chrono::Duration::days(d));
            let r = ctx.e.daily_report(since).await?;
            match (format, out.json) {
                (_, true) | (ReportFormat::Json, _) => {
                    println!("{}", serde_json::to_string_pretty(&r).unwrap_or_default())
                }
                (ReportFormat::Markdown, _) => println!("{}", r.to_markdown()),
                (ReportFormat::Text, _) => println!("{}", r.to_text()),
            }
            Ok(0)
        }
        Cmd::Notifications {
            unread,
            mark_read,
            poll,
        } => {
            if *poll {
                let news = ctx.e.poll_forges().await?;
                out.info(&format!(
                    "{} nouvelle(s) notification(s) GitHub/GitLab.",
                    news.len()
                ));
            }
            if *mark_read {
                ctx.e.store().mark_notifications_read(None)?;
            }
            let n = ctx.e.store().notifications(50, *unread)?;
            out.result(&n, || {
                table(
                    &["date", "niveau", "source", "titre", "détail"],
                    n.iter()
                        .map(|x| {
                            vec![
                                x.at.with_timezone(&chrono::Local)
                                    .format("%d/%m %H:%M")
                                    .to_string(),
                                out.status_badge(&x.level),
                                x.source.clone(),
                                x.title.clone(),
                                x.body.clone(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        Cmd::Note { text } => {
            ctx.e.store().add_note(&text.join(" "))?;
            out.info("Note ajoutée au rapport du jour.");
            Ok(0)
        }
        Cmd::System { processes } => {
            if *processes {
                let p = devpilot_engine::monitor::processes(30).await;
                out.result(&p, || {
                    table(
                        &["pid", "nom", "cpu %", "mémoire"],
                        p.iter()
                            .map(|x| {
                                vec![
                                    x.pid.to_string(),
                                    x.name.clone(),
                                    format!("{:.1}", x.cpu_percent),
                                    human_bytes(x.memory),
                                ]
                            })
                            .collect(),
                    )
                });
            } else {
                let s = devpilot_engine::monitor::snapshot().await;
                out.result(&s, || {
                    let mut t = format!(
                        "{} — {}\nCPU : {:.1} % ({} cœurs)\nRAM : {} / {}\nUptime : {} h\n\n",
                        s.hostname.clone().unwrap_or_default(),
                        s.os.clone().unwrap_or_default(),
                        s.cpu_percent,
                        s.cpu_count,
                        human_bytes(s.memory_used),
                        human_bytes(s.memory_total),
                        s.uptime_secs / 3600
                    );
                    t.push_str(&table(
                        &["disque", "libre", "total"],
                        s.disks
                            .iter()
                            .map(|d| {
                                vec![
                                    d.mount.clone(),
                                    human_bytes(d.available),
                                    human_bytes(d.total),
                                ]
                            })
                            .collect(),
                    ));
                    t
                });
            }
            Ok(0)
        }
        Cmd::Backup { dest } => {
            let dest = match dest {
                Some(d) => std::path::PathBuf::from(d),
                None => {
                    let dir = ctx.e.paths().backups_dir();
                    std::fs::create_dir_all(&dir)?;
                    dir.join(format!(
                        "devpilot-{}.db",
                        chrono::Local::now().format("%Y%m%d-%H%M%S")
                    ))
                }
            };
            ctx.e.store().backup_to(&dest)?;
            out.result(&serde_json::json!({ "backup": dest }), || {
                format!("Sauvegarde : {}", dest.display())
            });
            Ok(0)
        }
        Cmd::Completions { shell } => {
            use clap::CommandFactory;
            clap_complete::generate(
                *shell,
                &mut Cli::command(),
                "devpilot",
                &mut std::io::stdout(),
            );
            Ok(0)
        }
    }
}

fn finish_output(ctx: &Ctx<'_>, o: &devpilot_engine::executor::CommandOutput) -> Result<u8> {
    if ctx.out.json {
        println!("{}", serde_json::to_string_pretty(o).unwrap_or_default());
    }
    Ok(if o.success() { 0 } else { 5 })
}

fn gui(ctx: &Ctx) -> Result<u8> {
    let exe = std::env::current_exe()?;
    let dir = exe.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let candidates = [
        dir.join("DevPilot.exe"),
        dir.join("..").join("DevPilot.exe"),
        dir.join("devpilot-desktop.exe"),
    ];
    let gui =
        candidates
            .iter()
            .find(|p| p.exists())
            .ok_or_else(|| DevPilotError::ToolNotFound {
                tool: "DevPilot.exe".into(),
                env: dir.display().to_string(),
            })?;
    devpilot_engine::executor::spawn_detached(&mut std::process::Command::new(gui))?;
    ctx.out.info("DevPilot lancé.");
    Ok(0)
}

async fn status(ctx: &Ctx<'_>) -> Result<u8> {
    let o = ctx.e.overview().await?;
    let out = ctx.out;
    out.result(&o, || {
        let d = &o.docker;
        let docker = if d.daemon_running {
            out.ok(&format!("opérationnel (serveur {}, compose {})", d.server_version.clone().unwrap_or_default(), d.compose_version.clone().unwrap_or("?".into())))
        } else if d.cli_installed {
            out.err(&format!("arrêté — {}", d.error.clone().unwrap_or_default()))
        } else {
            out.warn("non installé")
        };
        let wsl = if o.wsl.installed {
            let run = o.wsl.distributions.iter().filter(|x| x.is_running()).count();
            format!("{} distribution(s), {run} démarrée(s)", o.wsl.distributions.len())
        } else {
            out.dim("non installé")
        };
        let mut s = format!(
            "{} {}\n\nProjets     : {} configuré(s), {} démarré(s) {}\nDocker      : {docker}\nConteneurs  : {}\nWSL         : {wsl}\nCPU         : {:.1} %\nRAM         : {} / {}\nPorts       : {} en écoute\nWorkday     : {}\n",
            out.bold("DevPilot"),
            o.version,
            o.projects,
            o.running_projects.len(),
            out.dim(&o.running_projects.join(", ")),
            match (o.containers_running, o.containers_unhealthy) {
                (Some(r), Some(u)) => format!("{r} actif(s){}", if u > 0 { out.err(&format!(", {u} en erreur")) } else { String::new() }),
                _ => out.dim("indisponible"),
            },
            o.system.cpu_percent,
            human_bytes(o.system.memory_used),
            human_bytes(o.system.memory_total),
            o.listening_ports,
            if o.workday_active { out.ok("en cours") } else { out.dim("inactif") },
        );
        if !o.recent_commands.is_empty() {
            s.push_str("\nDernières commandes :\n");
            for h in o.recent_commands.iter().take(5) {
                let code = h.exit_code.map(|c| if c == 0 { out.ok("✓") } else { out.err("✗") }).unwrap_or_default();
                s.push_str(&format!("  {code} {} {}\n", h.command, out.dim(&h.project.clone().unwrap_or_default())));
            }
        }
        if !o.notifications.is_empty() {
            s.push_str(&format!("\n{} notification(s) non lue(s) — `devpilot notifications`\n", o.notifications.len()));
        }
        s
    });
    Ok(0)
}

fn print_lifecycle(ctx: &Ctx<'_>, reports: &[LifecycleReport]) -> u8 {
    let out = ctx.out;
    out.result(&reports, || {
        reports
            .iter()
            .map(|r| {
                let mut s = format!(
                    "{} {} {}\n",
                    out.bold(&r.action),
                    r.project,
                    if r.dry_run {
                        out.warn("(simulation)")
                    } else {
                        String::new()
                    }
                );
                for st in &r.steps {
                    let time = st
                        .duration_ms
                        .map(|d| format!(" ({:.1} s)", d as f64 / 1000.0))
                        .unwrap_or_default();
                    s.push_str(&format!(
                        "  {:<10} {:<28} {}{}\n",
                        out.status_badge(&st.status),
                        st.step,
                        out.dim(&st.message),
                        out.dim(&time)
                    ));
                    if st.status == "error" || st.status == "warning" {
                        if let Some(o) = &st.output {
                            for l in o.lines().rev().take(15).collect::<Vec<_>>().into_iter().rev() {
                                s.push_str(&format!("      │ {}\n", out.dim(l)));
                            }
                        }
                        if let Some(h) = &st.hint {
                            s.push_str(&format!("      → {h}\n"));
                        }
                        for f in st.fixes.iter().filter(|f| f.action == "open_url") {
                            s.push_str(&format!("      → {} : {}\n", f.label, f.arg.as_deref().unwrap_or("")));
                        }
                        if st.fixes.iter().any(|f| f.action == "skip") {
                            s.push_str(&format!(
                                "      → pour ignorer cette étape : devpilot project start --skip \"{}\"\n",
                                st.step
                            ));
                        }
                    }
                }
                s
            })
            .collect::<Vec<_>>()
            .join("\n")
    });
    if reports.iter().all(|r| r.success) {
        0
    } else {
        5
    }
}

async fn doctor(ctx: &Ctx<'_>, slug: Option<&String>, fix: Option<&String>) -> Result<u8> {
    let cfg = ctx.project(slug)?;
    if let Some(f) = fix {
        let msg = ctx
            .confirmed(|y| ctx.e.run_fix(cfg.slug(), f, y, &ctx.cancel))
            .await?;
        ctx.out.info(&msg);
        return Ok(0);
    }
    let r = ctx.e.doctor(cfg.slug()).await?;
    let out = ctx.out;
    out.result(&r, || {
        let mut s = format!(
            "{} {} ({})\n\n",
            out.bold("Project Doctor —"),
            r.project,
            r.environment
        );
        for c in &r.checks {
            let badge = match c.status {
                CheckStatus::Ok => out.ok("OK     "),
                CheckStatus::Warning => out.warn("WARNING"),
                CheckStatus::Error => out.err("ERROR  "),
                CheckStatus::NotApplicable => out.dim("N/A    "),
            };
            s.push_str(&format!("{badge} {:<26} {}\n", c.title, c.message));
            if c.status != CheckStatus::Ok {
                if let Some(cause) = &c.cause {
                    s.push_str(&format!("        {} {cause}\n", out.dim("cause :")));
                }
                if let Some(sol) = &c.solution {
                    s.push_str(&format!("        {} {sol}\n", out.dim("solution :")));
                }
                if let Some(f) = &c.fix {
                    s.push_str(&format!(
                        "        {} devpilot project doctor {} --fix {f}\n",
                        out.dim("correction :"),
                        r.project
                    ));
                }
            }
        }
        s.push_str(&format!(
            "\n{} erreur(s), {} avertissement(s)\n",
            r.errors, r.warnings
        ));
        s
    });
    Ok(if r.errors > 0 { 1 } else { 0 })
}

async fn project(ctx: &Ctx<'_>, cmd: &ProjectCmd) -> Result<u8> {
    let out = ctx.out;
    match cmd {
        ProjectCmd::List { archived } => {
            let list = ctx.e.list_projects(*archived)?;
            let running = ctx.e.running_projects().await.unwrap_or_default();
            out.result(&list, || {
                table(
                    &["slug", "nom", "env", "type", "état", "chemin"],
                    list.iter()
                        .map(|p| {
                            let c = &p.config;
                            vec![
                                p.slug.clone(),
                                c.project.name.clone(),
                                c.environment().label(),
                                c.project.tags.join(","),
                                if p.archived {
                                    out.dim("archivé")
                                } else if running.contains(&p.slug) {
                                    out.ok("démarré")
                                } else {
                                    out.dim("arrêté")
                                },
                                c.project.path.clone(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        ProjectCmd::Scan { path, wsl } => {
            let env = if wsl.is_some() {
                EnvKind::Wsl
            } else {
                EnvKind::Windows
            };
            let d = ctx.e.scan(path, env, wsl.clone())?;
            out.result(&d, || {
                format!(
                    "Type : {}\nMarqueurs : {}\nServices Compose : {}\nScripts package.json : {}\nVariables .env (noms) : {}\n{}\n--- Configuration proposée ---\n{}",
                    d.project_type,
                    d.markers.join(", "),
                    d.compose_services.join(", "),
                    d.package_scripts.join(", "),
                    d.env_keys.len(),
                    d.notes.iter().map(|n| format!("• {n}")).collect::<Vec<_>>().join("\n"),
                    d.proposal.to_toml().unwrap_or_default()
                )
            });
            Ok(0)
        }
        ProjectCmd::Add { path, name, wsl } => {
            let env = if wsl.is_some() {
                EnvKind::Wsl
            } else {
                EnvKind::Windows
            };
            let d = ctx.e.scan(path, env, wsl.clone())?;
            let mut cfg = d.proposal;
            if let Some(n) = name {
                cfg.project.name = n.clone();
                cfg.project.slug = devpilot_engine::core::slugify(n);
            }
            if !out.json && !out.quiet {
                println!(
                    "{}\n{}",
                    out.bold("Configuration détectée :"),
                    cfg.to_toml()?
                );
                for n in &d.notes {
                    println!("{} {n}", out.warn("•"));
                }
            }
            if !confirm(
                &format!("Enregistrer le projet `{}` ?", cfg.slug()),
                ctx.g.yes,
            ) {
                return Err(DevPilotError::ConfirmationRequired(
                    "ajout du projet".into(),
                ));
            }
            let cfg = ctx.e.add_project(cfg)?;
            out.result(&cfg, || {
                format!(
                    "{} projet `{}` ajouté. Modifiez-le avec `devpilot project export {}`.",
                    out.ok("✓"),
                    cfg.slug(),
                    cfg.slug()
                )
            });
            Ok(0)
        }
        ProjectCmd::Info { slug } => {
            let cfg = ctx.project(slug.as_ref())?;
            out.result(&cfg, || cfg.to_toml().unwrap_or_default());
            Ok(0)
        }
        ProjectCmd::Start {
            slug,
            attach,
            build,
            services,
            skip,
        } => {
            let cfg = ctx.project(slug.as_ref())?;
            let opts = StartOptions {
                dry_run: ctx.g.dry_run,
                processes: *attach,
                services: services.clone(),
                build: *build,
                skip_health: false,
                skip: skip.clone(),
            };
            let r = ctx.e.start_project(cfg.slug(), &opts, &ctx.cancel).await?;
            let code = print_lifecycle(ctx, std::slice::from_ref(&r));
            if *attach && !ctx.g.dry_run && !ctx.e.processes().list().is_empty() {
                out.info(&out.dim("Processus attachés — Ctrl+C pour les arrêter."));
                ctx.cancel.cancelled().await;
                ctx.e.processes().stop_all(Duration::from_secs(5)).await;
                for p in ctx.e.processes().list() {
                    let _ = ctx.e.store().mark_process_stopped(&p.id);
                }
                out.info("Processus arrêtés.");
            }
            Ok(code)
        }
        ProjectCmd::Stop { slug } => {
            let cfg = ctx.project(slug.as_ref())?;
            let r = ctx
                .e
                .stop_project(cfg.slug(), ctx.g.dry_run, &ctx.cancel)
                .await?;
            Ok(print_lifecycle(ctx, &[r]))
        }
        ProjectCmd::Restart { slug } => {
            let cfg = ctx.project(slug.as_ref())?;
            let r = ctx
                .e
                .restart_project(
                    cfg.slug(),
                    &StartOptions {
                        dry_run: ctx.g.dry_run,
                        ..Default::default()
                    },
                    &ctx.cancel,
                )
                .await?;
            Ok(print_lifecycle(ctx, &r))
        }
        ProjectCmd::Doctor { slug, fix } => doctor(ctx, slug.as_ref(), fix.as_ref()).await,
        ProjectCmd::Open { slug, with } => {
            let cfg = ctx.project(slug.as_ref())?;
            let msg = match with {
                OpenTarget::Ide => format!("{} ouvert", ctx.e.open_ide(&cfg)?),
                OpenTarget::Terminal => ctx
                    .e
                    .open_terminal(&cfg)
                    .map(|_| "terminal ouvert".to_string())?,
                OpenTarget::Browser => ctx.e.open_browser(&cfg)?,
                OpenTarget::Folder => ctx
                    .e
                    .open_folder(&cfg)
                    .map(|_| "dossier ouvert".to_string())?,
            };
            out.info(&msg);
            Ok(0)
        }
        ProjectCmd::Export { slug, output } => {
            let cfg = ctx.project(slug.as_ref())?;
            let toml = ctx.e.export_project(cfg.slug())?;
            match output {
                Some(f) => {
                    std::fs::write(f, toml)?;
                    out.info(&format!("Exporté vers {f}"));
                }
                None => print!("{toml}"),
            }
            Ok(0)
        }
        ProjectCmd::Import { file, overwrite } => {
            let cfg = ctx
                .e
                .import_project_file(std::path::Path::new(file), *overwrite)?;
            out.result(&cfg, || {
                format!("{} projet `{}` importé", out.ok("✓"), cfg.slug())
            });
            Ok(0)
        }
        ProjectCmd::Duplicate { slug, name } => {
            let c = ctx.e.duplicate_project(slug, name)?;
            out.info(&format!("Projet `{}` créé.", c.slug()));
            Ok(0)
        }
        ProjectCmd::Archive { slug, restore } => {
            ctx.e.archive_project(slug, !restore)?;
            out.info(if *restore {
                "Projet restauré."
            } else {
                "Projet archivé."
            });
            Ok(0)
        }
        ProjectCmd::Remove { slug } => {
            if !confirm(
                &format!(
                    "Supprimer la configuration `{slug}` (les fichiers du projet sont conservés) ?"
                ),
                ctx.g.yes,
            ) {
                return Err(DevPilotError::ConfirmationRequired(
                    "suppression de la configuration".into(),
                ));
            }
            ctx.e.remove_project(slug)?;
            out.info("Configuration supprimée. Aucun fichier du projet n'a été touché.");
            Ok(0)
        }
        ProjectCmd::Use { slug } => {
            ctx.e.project(slug)?;
            ctx.e.store().set_setting("active_project", slug)?;
            out.info(&format!("Projet actif : {slug}"));
            Ok(0)
        }
    }
}

async fn workday(ctx: &Ctx<'_>, cmd: &WorkdayCmd) -> Result<u8> {
    let out = ctx.out;
    let print = |r: &devpilot_engine::workday::WorkdayResult| {
        out.result(r, || {
            let mut s = format!(
                "{} {}\n",
                out.bold(&r.report.workflow),
                if r.report.dry_run {
                    out.warn("(simulation)")
                } else {
                    String::new()
                }
            );
            for st in &r.report.steps {
                let status = serde_json::to_value(st.status)
                    .ok()
                    .and_then(|v| v.as_str().map(String::from))
                    .unwrap_or_default();
                s.push_str(&format!(
                    "  {:<10} {:<36} {}\n",
                    out.status_badge(&status),
                    st.name,
                    out.dim(st.message.as_deref().unwrap_or(""))
                ));
            }
            s.push_str(&format!(
                "\nTerminé en {:.1} s\n",
                r.report.duration_ms as f64 / 1000.0
            ));
            s
        });
        if r.report.success {
            0
        } else {
            5
        }
    };
    match cmd {
        WorkdayCmd::Start { profile, attach } => {
            let r = ctx
                .e
                .start_workday(profile.as_deref(), ctx.g.dry_run, *attach, &ctx.cancel)
                .await?;
            let code = print(&r);
            if *attach && !ctx.g.dry_run && !ctx.e.processes().list().is_empty() {
                out.info(&out.dim("Processus attachés — Ctrl+C pour les arrêter."));
                ctx.cancel.cancelled().await;
                ctx.e.processes().stop_all(Duration::from_secs(5)).await;
                for p in ctx.e.processes().list() {
                    let _ = ctx.e.store().mark_process_stopped(&p.id);
                }
            }
            Ok(code)
        }
        WorkdayCmd::Stop => {
            let r = ctx.e.stop_workday(ctx.g.dry_run, &ctx.cancel).await?;
            Ok(print(&r))
        }
        WorkdayCmd::Status => {
            let s = ctx.e.store().current_workday()?;
            out.result(&s, || match &s {
                Some(w) => format!(
                    "Workday « {} » en cours depuis {} — projets : {}",
                    w.profile,
                    w.started_at.with_timezone(&chrono::Local).format("%H:%M"),
                    w.projects.join(", ")
                ),
                None => "Aucune journée en cours.".into(),
            });
            Ok(0)
        }
        WorkdayCmd::Profiles => {
            let p = ctx.e.workday_profiles()?;
            out.result(&p, || {
                table(
                    &["profil", "projets", "docker auto", "ide", "navigateur"],
                    p.iter()
                        .map(|x| {
                            vec![
                                x.name.clone(),
                                if x.projects.is_empty() {
                                    out.dim("(tous)")
                                } else {
                                    x.projects.join(",")
                                },
                                x.start_docker_desktop.to_string(),
                                x.open_ide.to_string(),
                                x.open_browser.to_string(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
    }
}

async fn docker(ctx: &Ctx<'_>, cmd: &DockerCmd) -> Result<u8> {
    let out = ctx.out;
    let d = match ctx.g.project.as_ref() {
        Some(_) => ctx.e.docker_for(&ctx.project(None)?),
        None => ctx.e.docker_default(),
    };
    match cmd {
        DockerCmd::Status => {
            let st = d.status().await;
            out.result(&st, || format!(
                "CLI       : {}\nDaemon    : {}\nServeur   : {} {}\nCompose   : {}\nContexte  : {}\nDesktop   : {}{}",
                st.cli_version.clone().unwrap_or_else(|| out.err("absente")),
                if st.daemon_running { out.ok("opérationnel") } else { out.err("arrêté") },
                st.server_version.clone().unwrap_or_default(),
                st.server_os.clone().unwrap_or_default(),
                st.compose_version.clone().unwrap_or_else(|| "?".into()),
                st.context.clone().unwrap_or_else(|| "default".into()),
                if st.desktop_installed { "installé" } else { "non détecté" },
                st.error.as_ref().map(|e| format!("\n{}", out.dim(e))).unwrap_or_default()
            ));
            Ok(if st.daemon_running { 0 } else { 4 })
        }
        DockerCmd::Ps { all } => {
            let c = d.containers(*all).await?;
            out.result(&c, || {
                table(
                    &["id", "nom", "image", "état", "santé", "ports", "compose"],
                    c.iter()
                        .map(|x| {
                            vec![
                                x.id.clone(),
                                x.name.clone(),
                                x.image.clone(),
                                out.status_badge(&x.state),
                                x.health
                                    .as_deref()
                                    .map(|h| out.status_badge(h))
                                    .unwrap_or_default(),
                                x.ports.clone(),
                                x.compose_project.clone().unwrap_or_default(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        DockerCmd::Stats => {
            let s = d.stats().await?;
            out.result(&s, || {
                table(
                    &["nom", "cpu %", "mémoire", "mem %", "réseau"],
                    s.iter()
                        .map(|x| {
                            vec![
                                x.name.clone(),
                                format!("{:.1}", x.cpu_percent),
                                x.mem_usage.clone(),
                                format!("{:.1}", x.mem_percent),
                                x.net_io.clone(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        DockerCmd::Images => {
            let i = d.images().await?;
            out.result(&i, || {
                table(
                    &["id", "dépôt", "tag", "taille", "créée"],
                    i.iter()
                        .map(|x| {
                            vec![
                                x.id.clone(),
                                x.repository.clone(),
                                x.tag.clone(),
                                x.size.clone(),
                                x.created_since.clone(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        DockerCmd::Volumes => {
            let v = d.volumes().await?;
            out.result(&v, || {
                table(
                    &["nom", "driver", "projet", "utilisé", "données ?"],
                    v.iter()
                        .map(|x| {
                            vec![
                                x.name.clone(),
                                x.driver.clone(),
                                x.compose_project.clone().unwrap_or_default(),
                                if x.in_use {
                                    "oui".into()
                                } else {
                                    out.warn("non")
                                },
                                if x.may_contain_database {
                                    out.warn("base possible")
                                } else {
                                    String::new()
                                },
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        DockerCmd::Networks => {
            let n = d.networks().await?;
            out.result(&n, || {
                table(
                    &["id", "nom", "driver", "portée"],
                    n.iter()
                        .map(|x| {
                            vec![
                                x.id.clone(),
                                x.name.clone(),
                                x.driver.clone(),
                                x.scope.clone(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        DockerCmd::Contexts => {
            let c = d.contexts().await?;
            out.result(&c, || {
                table(
                    &["contexte", "actif", "endpoint"],
                    c.iter()
                        .map(|x| {
                            vec![
                                x.name.clone(),
                                if x.current { "*".into() } else { String::new() },
                                x.endpoint.clone(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        DockerCmd::Start { id }
        | DockerCmd::Stop { id }
        | DockerCmd::Restart { id }
        | DockerCmd::Pause { id }
        | DockerCmd::Unpause { id } => {
            let action = match cmd {
                DockerCmd::Start { .. } => ContainerAction::Start,
                DockerCmd::Stop { .. } => ContainerAction::Stop,
                DockerCmd::Restart { .. } => ContainerAction::Restart,
                DockerCmd::Pause { .. } => ContainerAction::Pause,
                _ => ContainerAction::Unpause,
            };
            d.container_action(id, action).await?;
            out.info(&format!("{} {} : {id}", out.ok("✓"), action.verb()));
            Ok(0)
        }
        DockerCmd::Rm { id } => {
            ctx.confirmed(|y| d.remove_container(id, y)).await?;
            out.info(&format!("Conteneur {id} supprimé."));
            Ok(0)
        }
        DockerCmd::Inspect { id, kind } => {
            let v = d.inspect(kind, id).await?;
            println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
            Ok(0)
        }
        DockerCmd::Logs { id, follow, tail } => {
            if *follow {
                let spec = d.follow_logs_spec(id, *tail)?;
                match d
                    .executor()
                    .run(&spec, ctx.e.sink().as_ref(), &ctx.cancel)
                    .await
                {
                    Ok(_) | Err(DevPilotError::Cancelled) => Ok(0),
                    Err(e) => Err(e),
                }
            } else {
                let l = d.logs(id, *tail).await?;
                out.result(&serde_json::json!({ "logs": l }), || l.clone());
                Ok(0)
            }
        }
        DockerCmd::Pull { image } => {
            d.pull(image).await?;
            out.info(&format!("{image} téléchargée."));
            Ok(0)
        }
        DockerCmd::VolumeRm { name } => {
            out.info(&out.warn(&format!(
                "Suppression DÉFINITIVE du volume `{name}` et de ses données."
            )));
            let typed = if ctx.g.yes {
                Some(name.clone())
            } else {
                eprint!("Retapez le nom du volume pour confirmer : ");
                let mut s = String::new();
                std::io::stdin().read_line(&mut s)?;
                Some(s.trim().to_string())
            };
            d.remove_volume(name, typed.as_deref()).await?;
            out.info("Volume supprimé.");
            Ok(0)
        }
        DockerCmd::Df => {
            let u = d.disk_usage().await?;
            out.result(&u, || {
                table(
                    &["type", "total", "actifs", "taille", "récupérable"],
                    u.iter()
                        .map(|x| {
                            vec![
                                x.kind.clone(),
                                x.total.clone(),
                                x.active.clone(),
                                x.size.clone(),
                                x.reclaimable.clone(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        DockerCmd::Prune {
            containers,
            images,
            build_cache,
        } => {
            let mut targets = Vec::new();
            if *containers {
                targets.push(PruneTarget::StoppedContainers);
            }
            if *images {
                targets.push(PruneTarget::DanglingImages);
            }
            if *build_cache {
                targets.push(PruneTarget::BuildCache);
            }
            if ctx.g.dry_run || targets.is_empty() {
                let u = d.disk_usage().await?;
                out.result(&u, || {
                    format!(
                        "{}\n{}\n\nAucune suppression effectuée. Choisissez --containers, --images et/ou --build-cache (les volumes ne sont jamais concernés).",
                        out.warn("Simulation — espace récupérable :"),
                        table(&["type", "taille", "récupérable"], u.iter().map(|x| vec![x.kind.clone(), x.size.clone(), x.reclaimable.clone()]).collect())
                    )
                });
                return Ok(0);
            }
            let r = ctx.confirmed(|y| d.prune(&targets, y)).await?;
            out.result(&r, || r.join("\n"));
            Ok(0)
        }
        DockerCmd::StartDesktop => {
            devpilot_engine::docker::start_desktop()?;
            out.info("Docker Desktop lancé, attente du daemon…");
            let st =
                devpilot_engine::docker::wait_until_ready(&d, Duration::from_secs(180)).await?;
            out.info(&format!(
                "{} Docker {} opérationnel",
                out.ok("✓"),
                st.server_version.unwrap_or_default()
            ));
            Ok(0)
        }
        DockerCmd::Compose(c) => compose(ctx, c).await,
    }
}

async fn compose(ctx: &Ctx<'_>, cmd: &ComposeCmd) -> Result<u8> {
    let cfg = ctx.project(None)?;
    let c = ctx.e.compose_for(&cfg);
    let sink = ctx.e.sink().as_ref();
    let out = ctx.out;
    if ctx.g.dry_run
        && !matches!(
            cmd,
            ComposeCmd::Ps | ComposeCmd::Config | ComposeCmd::Deps | ComposeCmd::Logs { .. }
        )
    {
        out.info(&format!(
            "{} docker compose {:?}",
            out.warn("Simulation :"),
            c.spec(["…"]).args
        ));
        return Ok(0);
    }
    let o = match cmd {
        ComposeCmd::Up { services, build } => {
            let s = if services.is_empty() {
                cfg.docker.services.clone()
            } else {
                services.clone()
            };
            c.up(&s, *build, sink, &ctx.cancel).await?
        }
        ComposeCmd::Down => c.down(sink, &ctx.cancel).await?,
        ComposeCmd::Start { services } => c.simple("start", services, sink, &ctx.cancel).await?,
        ComposeCmd::Stop { services } => c.simple("stop", services, sink, &ctx.cancel).await?,
        ComposeCmd::Restart { services } => {
            c.simple("restart", services, sink, &ctx.cancel).await?
        }
        ComposeCmd::Build { services } => c.simple("build", services, sink, &ctx.cancel).await?,
        ComposeCmd::Pull { services } => c.simple("pull", services, sink, &ctx.cancel).await?,
        ComposeCmd::Ps => {
            let s = c.ps().await?;
            out.result(&s, || {
                table(
                    &["service", "conteneur", "état", "santé", "ports"],
                    s.iter()
                        .map(|x| {
                            vec![
                                x.service.clone(),
                                x.name.clone(),
                                out.status_badge(&x.state),
                                out.status_badge(&x.health),
                                x.publishers.join(", "),
                            ]
                        })
                        .collect(),
                )
            });
            return Ok(0);
        }
        ComposeCmd::Config => {
            let v = c.config().await?;
            println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
            return Ok(0);
        }
        ComposeCmd::Deps => {
            let d = c.dependencies().await?;
            out.result(&d, || {
                table(
                    &["service", "dépend de"],
                    d.iter()
                        .map(|x| vec![x.service.clone(), x.depends_on.join(", ")])
                        .collect(),
                )
            });
            return Ok(0);
        }
        ComposeCmd::Logs { services, tail } => {
            let l = c.logs(services, *tail).await?;
            out.result(&serde_json::json!({ "logs": l }), || l.clone());
            return Ok(0);
        }
        ComposeCmd::Exec { service, command } => {
            let spec = c.exec_spec(service, command)?;
            ctx.e.executor(&cfg).run(&spec, sink, &ctx.cancel).await?
        }
    };
    ctx.e.record(Some(cfg.slug()), &o);
    finish_output(ctx, &o)
}

async fn symfony(ctx: &Ctx<'_>, cmd: &SymfonyCmd) -> Result<u8> {
    let cfg = ctx.project(None)?;
    let sf = ctx.e.symfony_for(&cfg)?;
    let out = ctx.out;
    let sink = ctx.e.sink().as_ref();
    let (cfg, sf) = (&cfg, &sf);
    let run = |args: Vec<String>| async move {
        let o = ctx
            .confirmed(|y| sf.console(&args, y, sink, &ctx.cancel))
            .await?;
        ctx.e.record(Some(cfg.slug()), &o);
        finish_output(ctx, &o)
    };
    match cmd {
        SymfonyCmd::Routes { filter } => {
            let mut r = sf.routes().await?;
            if let Some(f) = filter {
                let f = f.to_lowercase();
                r.retain(|x| {
                    x.name.to_lowercase().contains(&f) || x.path.to_lowercase().contains(&f)
                });
            }
            out.result(&r, || {
                table(
                    &["nom", "méthodes", "chemin", "contrôleur"],
                    r.iter()
                        .map(|x| {
                            vec![
                                x.name.clone(),
                                x.methods.join("|"),
                                x.path.clone(),
                                x.controller.clone().unwrap_or_default(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        SymfonyCmd::Commands => {
            let c = sf.commands().await?;
            out.result(&c, || {
                table(
                    &["commande", "description"],
                    c.iter()
                        .map(|x| vec![x.name.clone(), x.description.clone()])
                        .collect(),
                )
            });
            Ok(0)
        }
        SymfonyCmd::About => {
            let a = sf.about().await?;
            out.result(&serde_json::json!({ "about": a }), || a.clone());
            Ok(0)
        }
        SymfonyCmd::CacheClear => run(vec!["cache:clear".into()]).await,
        SymfonyCmd::Migrations(MigrationsCmd::Status) => {
            let s = sf.migrations_status().await?;
            out.result(&serde_json::json!({ "status": s }), || s.clone());
            Ok(0)
        }
        SymfonyCmd::Migrations(MigrationsCmd::List) => {
            let s = sf.migrations_list().await?;
            out.result(&serde_json::json!({ "migrations": s }), || s.clone());
            Ok(0)
        }
        SymfonyCmd::Migrations(MigrationsCmd::Migrate) => {
            out.info(&out.warn(&format!("Cible : {} — {}", cfg.slug(), sf.target.label())));
            run(vec!["doctrine:migrations:migrate".into()]).await
        }
        SymfonyCmd::Console { args } => run(args.clone()).await,
    }
}

async fn git(ctx: &Ctx<'_>, cmd: &GitCmd) -> Result<u8> {
    let out = ctx.out;
    match cmd {
        GitCmd::Status { all } | GitCmd::Fetch { all } if *all => {
            let projects = ctx.e.list_projects(false)?;
            let fetch = matches!(cmd, GitCmd::Fetch { .. });
            let futs = projects.iter().map(|p| {
                let g = ctx.e.git_for(&p.config);
                async move {
                    let f = if fetch {
                        Some(g.fetch().await.map(|_| ()).map_err(|e| e.to_string()))
                    } else {
                        None
                    };
                    (p.slug.clone(), g.status().await, f)
                }
            });
            let res = futures_join(futs).await;
            let rows: Vec<serde_json::Value> = res.iter().map(|(s, st, f)| serde_json::json!({ "project": s, "status": st.as_ref().ok(), "error": st.as_ref().err().map(|e| e.to_string()), "fetch_error": f.as_ref().and_then(|x| x.as_ref().err()) })).collect();
            out.result(&rows, || {
                table(
                    &[
                        "projet",
                        "branche",
                        "↑",
                        "↓",
                        "modifs",
                        "non suivis",
                        "stash",
                        "dernier commit",
                    ],
                    res.iter()
                        .map(|(s, st, f)| match st {
                            Ok(st) if st.is_repo => vec![
                                s.clone(),
                                st.branch.clone().unwrap_or_else(|| "détachée".into()),
                                st.ahead.to_string(),
                                if st.behind > 0 {
                                    out.warn(&st.behind.to_string())
                                } else {
                                    "0".into()
                                },
                                if st.conflicts > 0 {
                                    out.err(&format!("{} conflit(s)", st.conflicts))
                                } else {
                                    (st.modified + st.staged).to_string()
                                },
                                st.untracked.to_string(),
                                st.stashes.to_string(),
                                st.last_commit
                                    .as_ref()
                                    .map(|c| c.subject.chars().take(40).collect())
                                    .unwrap_or_default(),
                            ]
                            .into_iter()
                            .chain(
                                f.as_ref()
                                    .and_then(|x| x.as_ref().err())
                                    .map(|e| out.err(e)),
                            )
                            .collect(),
                            Ok(_) => vec![s.clone(), out.dim("pas un dépôt")],
                            Err(e) => vec![s.clone(), out.err(&e.to_string())],
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        _ => {
            let cfg = ctx.project(None)?;
            let g = ctx.e.git_for(&cfg);
            match cmd {
                GitCmd::Status { .. } => {
                    let st = g.status().await?;
                    out.result(&st, || {
                        let mut s = format!(
                            "{} {} ↑{} ↓{}{}\n",
                            out.bold("Branche :"),
                            st.branch.clone().unwrap_or_else(|| "HEAD détachée".into()),
                            st.ahead,
                            st.behind,
                            st.upstream
                                .as_ref()
                                .map(|u| out.dim(&format!(" ({u})")))
                                .unwrap_or_default()
                        );
                        for f in &st.files {
                            s.push_str(&format!("  {} {}\n", out.warn(&f.code), f.path));
                        }
                        if st.clean {
                            s.push_str(&out.ok("Working tree propre\n"));
                        }
                        s
                    });
                }
                GitCmd::Fetch { .. } => out.info(&g.fetch().await?),
                GitCmd::Pull => out.info(&g.pull().await?),
                GitCmd::Push { set_upstream } => {
                    out.info(&ctx.confirmed(|y| g.push(*set_upstream, y)).await?)
                }
                GitCmd::Branches => {
                    let b = g.branches().await?;
                    out.result(&b, || {
                        table(
                            &["", "branche", "upstream", "dernier commit"],
                            b.iter()
                                .map(|x| {
                                    vec![
                                        if x.current { "*".into() } else { String::new() },
                                        if x.remote {
                                            out.dim(&x.name)
                                        } else {
                                            x.name.clone()
                                        },
                                        x.upstream.clone().unwrap_or_default(),
                                        x.last_commit_date.clone(),
                                    ]
                                })
                                .collect(),
                        )
                    });
                }
                GitCmd::Log { n } => {
                    let l = g.log(*n).await?;
                    out.result(&l, || {
                        table(
                            &["hash", "auteur", "date", "message"],
                            l.iter()
                                .map(|c| {
                                    vec![
                                        c.hash[..8.min(c.hash.len())].to_string(),
                                        c.author.clone(),
                                        c.date.clone(),
                                        c.subject.clone(),
                                    ]
                                })
                                .collect(),
                        )
                    });
                }
                GitCmd::Switch { branch } => g.switch(branch).await?,
                GitCmd::Branch { name, from } => g.create_branch(name, from.as_deref()).await?,
                GitCmd::Diff { staged, path } => {
                    println!("{}", g.diff(*staged, path.as_deref()).await?)
                }
                GitCmd::Commit { message, amend } => {
                    out.info(&ctx.confirmed(|y| g.commit(message, *amend, y)).await?)
                }
                GitCmd::Stash { op, message } => out.info(&g.stash(op, message.as_deref()).await?),
            }
            Ok(0)
        }
    }
}

async fn futures_join<F: Future>(it: impl Iterator<Item = F>) -> Vec<F::Output> {
    let mut v = Vec::new();
    let handles: Vec<_> = it.collect();
    for h in handles {
        v.push(h.await);
    }
    v
}

async fn gitlab(ctx: &Ctx<'_>, cmd: &GitlabCmd) -> Result<u8> {
    let out = ctx.out;
    let project = || async {
        let cfg = ctx.project(None)?;
        ctx.e.gitlab_project_of(&cfg).await
    };
    match cmd {
        GitlabCmd::Auth(AuthCmd::Login {
            url,
            token_stdin,
            default,
        }) => {
            let token = if *token_stdin {
                let mut s = String::new();
                std::io::stdin().read_line(&mut s)?;
                s.trim().to_string()
            } else if let Ok(t) = std::env::var("DEVPILOT_GITLAB_TOKEN") {
                t
            } else {
                eprint!("Personal Access Token (scopes : read_api, ou api pour les actions) : ");
                let mut s = String::new();
                std::io::stdin().read_line(&mut s)?;
                s.trim().to_string()
            };
            if token.is_empty() {
                return Err(DevPilotError::InvalidConfig("token vide".into()));
            }
            let u = ctx.e.gitlab_login(url, &token, *default).await?;
            out.result(&u, || format!("{} connecté à {url} en tant que {} — token stocké dans le Gestionnaire d'identifiants Windows.", out.ok("✓"), u.username));
            Ok(0)
        }
        GitlabCmd::Auth(AuthCmd::Logout { url, username }) => {
            ctx.e.gitlab_logout(url, username)?;
            out.info("Compte supprimé (token effacé).");
            Ok(0)
        }
        GitlabCmd::Auth(AuthCmd::Status { offline }) => {
            let s = ctx.e.gitlab_status(!offline).await?;
            out.result(&s, || {
                table(
                    &["instance", "compte", "défaut", "token", "valide", "version"],
                    s.iter()
                        .map(|a| {
                            vec![
                                a.url.clone(),
                                a.username.clone(),
                                if a.is_default {
                                    "*".into()
                                } else {
                                    String::new()
                                },
                                if a.token_stored {
                                    "stocké".into()
                                } else {
                                    out.err("absent")
                                },
                                match a.valid {
                                    Some(true) => out.ok("oui"),
                                    Some(false) => out.err(a.error.as_deref().unwrap_or("non")),
                                    None => "?".into(),
                                },
                                a.version.clone().unwrap_or_default(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        GitlabCmd::Projects(GlProjectsCmd::List { search }) => {
            let c = ctx.e.gitlab_client(None)?;
            let p = c.projects(search.as_deref()).await?;
            out.result(&p, || {
                table(
                    &["id", "projet", "branche par défaut"],
                    p.iter()
                        .map(|x| {
                            vec![
                                x.id.to_string(),
                                x.path_with_namespace.clone(),
                                x.default_branch.clone().unwrap_or_default(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        GitlabCmd::Issues(i) => {
            match i {
                IssuesCmd::List {
                    assigned_to_me,
                    state,
                    search,
                } => {
                    let (c, path) = if ctx.g.project.is_some() || !*assigned_to_me {
                        let (c, p) = project().await?;
                        (c, Some(p))
                    } else {
                        (ctx.e.gitlab_client(None)?, None)
                    };
                    let list = c
                        .issues(*assigned_to_me, state, path.as_deref(), search.as_deref())
                        .await?;
                    out.result(&list, || {
                        table(
                            &["#", "titre", "état", "labels", "échéance"],
                            list.iter()
                                .map(|x| {
                                    vec![
                                        x.iid.to_string(),
                                        x.title.clone(),
                                        x.state.clone(),
                                        x.labels.join(","),
                                        x.due_date.clone().unwrap_or_default(),
                                    ]
                                })
                                .collect(),
                        )
                    });
                }
                IssuesCmd::Show { iid } => {
                    let (c, p) = project().await?;
                    let x = c.issue(&p, *iid).await?;
                    out.result(&x, || {
                        format!(
                            "#{} {}\n{}\n{}\n\n{}",
                            x.iid,
                            out.bold(&x.title),
                            x.state,
                            x.web_url,
                            x.description.clone().unwrap_or_default()
                        )
                    });
                }
                IssuesCmd::Start { iid, kind } => {
                    let cfg = ctx.project(None)?;
                    let proposal = ctx
                        .e
                        .start_issue(cfg.slug(), *iid, kind.as_deref(), false)
                        .await?;
                    out.info(&format!(
                        "Ticket #{} : {}\nBranche proposée : {} (depuis {})",
                        iid,
                        proposal.issue.title,
                        out.bold(&proposal.branch),
                        proposal.base
                    ));
                    for w in &proposal.warnings {
                        out.info(&out.warn(w));
                    }
                    if ctx.g.dry_run {
                        return Ok(0);
                    }
                    if !confirm("Créer la branche et basculer dessus ?", ctx.g.yes) {
                        return Err(DevPilotError::ConfirmationRequired(
                            "création de la branche".into(),
                        ));
                    }
                    let r = ctx
                        .e
                        .start_issue(cfg.slug(), *iid, kind.as_deref(), true)
                        .await?;
                    for w in &r.warnings {
                        out.info(&out.warn(w));
                    }
                    out.result(&r, || {
                        format!(
                            "{} branche {} {}",
                            out.ok("✓"),
                            r.branch,
                            if r.created {
                                "créée"
                            } else {
                                "sélectionnée"
                            }
                        )
                    });
                }
                IssuesCmd::Create { title, description } => {
                    let (c, p) = project().await?;
                    let x = c
                        .create_issue(&p, title, description.as_deref().unwrap_or(""), &[])
                        .await?;
                    out.result(&x, || format!("Ticket #{} créé : {}", x.iid, x.web_url));
                }
                IssuesCmd::Close { iid } => {
                    let (c, p) = project().await?;
                    c.update_issue(&p, *iid, serde_json::json!({"state_event": "close"}))
                        .await?;
                    out.info(&format!("Ticket #{iid} fermé."));
                }
                IssuesCmd::Comment { iid, body } => {
                    let (c, p) = project().await?;
                    c.comment_issue(&p, *iid, body).await?;
                    out.info("Commentaire ajouté.");
                }
            }
            Ok(0)
        }
        GitlabCmd::Mr(m) => {
            match m {
                MrCmd::List {
                    mine,
                    review,
                    assigned,
                    state,
                } => {
                    let scope = if *review {
                        MrScope::Review
                    } else if *assigned {
                        MrScope::Assigned
                    } else if *mine {
                        MrScope::Mine
                    } else {
                        MrScope::All
                    };
                    let (c, path) = if scope == MrScope::All || ctx.g.project.is_some() {
                        let (c, p) = project().await?;
                        (c, Some(p))
                    } else {
                        (ctx.e.gitlab_client(None)?, None)
                    };
                    let list = c.merge_requests(scope, state, path.as_deref()).await?;
                    out.result(&list, || {
                        table(
                            &[
                                "!",
                                "titre",
                                "source → cible",
                                "état",
                                "pipeline",
                                "conflits",
                                "MAJ",
                            ],
                            list.iter()
                                .map(|x| {
                                    vec![
                                        x.iid.to_string(),
                                        format!(
                                            "{}{}",
                                            if x.draft {
                                                out.dim("[Draft] ")
                                            } else {
                                                String::new()
                                            },
                                            x.title
                                        ),
                                        format!("{} → {}", x.source_branch, x.target_branch),
                                        x.state.clone(),
                                        x.head_pipeline
                                            .as_ref()
                                            .map(|p| out.status_badge(&p.status))
                                            .unwrap_or_default(),
                                        if x.has_conflicts {
                                            out.err("oui")
                                        } else {
                                            String::new()
                                        },
                                        x.updated_at.chars().take(10).collect(),
                                    ]
                                })
                                .collect(),
                        )
                    });
                }
                MrCmd::Show { iid } => {
                    let (c, p) = project().await?;
                    let x = c.merge_request(&p, *iid).await?;
                    let appr = c.mr_approvals(&p, *iid).await.ok();
                    let disc = c.mr_discussions(&p, *iid).await.unwrap_or_default();
                    let unresolved = disc
                        .iter()
                        .filter(|d| {
                            d["notes"].as_array().is_some_and(|n| {
                                n.iter().any(|n| {
                                    n["resolvable"].as_bool() == Some(true)
                                        && n["resolved"].as_bool() == Some(false)
                                })
                            })
                        })
                        .count();
                    out.result(&x, || format!(
                        "!{} {}\n{} → {} · {}\nApprobations : {}\nDiscussions non résolues : {unresolved}\nPipeline : {}\n{}\n\n{}",
                        x.iid, out.bold(&x.title), x.source_branch, x.target_branch, x.state,
                        appr.as_ref().map(|a| format!("{}/{}", a["approved_by"].as_array().map(|v| v.len()).unwrap_or(0), a["approvals_required"].as_u64().unwrap_or(0))).unwrap_or("?".into()),
                        x.head_pipeline.as_ref().map(|p| out.status_badge(&p.status)).unwrap_or("—".into()),
                        x.web_url,
                        x.description.clone().unwrap_or_default()
                    ));
                }
                MrCmd::Create {
                    title,
                    description,
                    issue,
                    draft,
                } => {
                    let cfg = ctx.project(None)?;
                    let mr = ctx
                        .confirmed(|y| {
                            ctx.e.create_mr_for_current_branch(
                                cfg.slug(),
                                title.clone(),
                                description.clone(),
                                *issue,
                                &[],
                                *draft,
                                y,
                            )
                        })
                        .await?;
                    out.result(&mr, || {
                        format!("{} MR !{} créée : {}", out.ok("✓"), mr.iid, mr.web_url)
                    });
                }
                MrCmd::Approve { iid } => {
                    let (c, p) = project().await?;
                    c.approve(&p, *iid).await?;
                    out.info(&format!("MR !{iid} approuvée."));
                }
                MrCmd::Merge { iid } => {
                    let (c, p) = project().await?;
                    let mr = ctx.confirmed(|y| c.merge(&p, *iid, y)).await?;
                    out.info(&format!("MR !{} : {}", mr.iid, mr.state));
                }
                MrCmd::Comment { iid, body } => {
                    let (c, p) = project().await?;
                    c.comment_merge_request(&p, *iid, body).await?;
                    out.info("Commentaire ajouté.");
                }
            }
            Ok(0)
        }
        GitlabCmd::Pipelines(pcmd) => {
            let (c, p) = project().await?;
            match pcmd {
                PipelinesCmd::List { git_ref, status } => {
                    let l = c
                        .pipelines(&p, git_ref.as_deref(), status.as_deref())
                        .await?;
                    out.result(&l, || {
                        table(
                            &["id", "état", "ref", "sha", "durée", "date"],
                            l.iter()
                                .map(|x| {
                                    vec![
                                        x.id.to_string(),
                                        out.status_badge(&x.status),
                                        x.git_ref.clone(),
                                        x.sha.chars().take(8).collect(),
                                        x.duration.map(|d| format!("{d:.0}s")).unwrap_or_default(),
                                        x.created_at
                                            .clone()
                                            .unwrap_or_default()
                                            .chars()
                                            .take(16)
                                            .collect(),
                                    ]
                                })
                                .collect(),
                        )
                    });
                }
                PipelinesCmd::Show { id } => print_pipeline(ctx, &c, &p, *id).await?,
                PipelinesCmd::Watch { id } => {
                    let id = match id {
                        Some(i) => *i,
                        None => {
                            let cfg = ctx.project(None)?;
                            let branch = ctx.e.git_for(&cfg).status().await?.branch;
                            c.pipelines(&p, branch.as_deref(), None)
                                .await?
                                .first()
                                .map(|x| x.id)
                                .ok_or_else(|| {
                                    DevPilotError::GitLab(
                                        "aucun pipeline pour cette branche".into(),
                                    )
                                })?
                        }
                    };
                    loop {
                        let pl = c.pipeline(&p, id).await?;
                        out.info(&format!(
                            "Pipeline #{id} : {}",
                            out.status_badge(&pl.status)
                        ));
                        if ![
                            "created",
                            "waiting_for_resource",
                            "preparing",
                            "pending",
                            "running",
                        ]
                        .contains(&pl.status.as_str())
                        {
                            print_pipeline(ctx, &c, &p, id).await?;
                            ctx.e.notify(
                                if pl.status == "success" {
                                    "info"
                                } else {
                                    "error"
                                },
                                "gitlab",
                                &format!("Pipeline #{id} : {}", pl.status),
                                &pl.web_url,
                            );
                            return Ok(if pl.status == "success" { 0 } else { 5 });
                        }
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_secs(15)) => {}
                            _ = ctx.cancel.cancelled() => return Err(DevPilotError::Cancelled),
                        }
                    }
                }
                PipelinesCmd::Retry { id } => {
                    ctx.confirmed(|y| c.retry_pipeline(&p, *id, y)).await?;
                    out.info(&format!("Pipeline #{id} relancé."));
                }
                PipelinesCmd::Cancel { id } => {
                    ctx.confirmed(|y| c.cancel_pipeline(&p, *id, y)).await?;
                    out.info(&format!("Pipeline #{id} annulé."));
                }
                PipelinesCmd::Run { git_ref } => {
                    let r = match git_ref {
                        Some(r) => r.clone(),
                        None => ctx
                            .e
                            .git_for(&ctx.project(None)?)
                            .status()
                            .await?
                            .branch
                            .ok_or_else(|| {
                                DevPilotError::InvalidConfig("branche inconnue".into())
                            })?,
                    };
                    let pl = ctx.confirmed(|y| c.trigger_pipeline(&p, &r, y)).await?;
                    out.info(&format!("Pipeline #{} déclenché : {}", pl.id, pl.web_url));
                }
            }
            Ok(0)
        }
        GitlabCmd::Jobs(j) => {
            let (c, p) = project().await?;
            match j {
                JobsCmd::Logs { id } => {
                    let log = c.job_log(&p, *id).await?;
                    println!("{}", devpilot_engine::security::redact(&strip_ansi(&log)));
                }
                JobsCmd::Retry { id } => {
                    let job = ctx.confirmed(|y| c.retry_job(&p, *id, y)).await?;
                    out.info(&format!("Job relancé : #{} {}", job.id, job.name));
                }
                JobsCmd::Play { id } => {
                    let job = ctx.confirmed(|y| c.play_job(&p, *id, y)).await?;
                    out.info(&format!("Job lancé : #{} {}", job.id, job.name));
                }
            }
            Ok(0)
        }
        GitlabCmd::Registry => {
            let (c, p) = project().await?;
            let repos = c.registry_repositories(&p).await?;
            out.result(&repos, || {
                table(
                    &["id", "image", "tags", "créé"],
                    repos
                        .iter()
                        .map(|r| {
                            vec![
                                r["id"].to_string(),
                                r["location"].as_str().unwrap_or_default().to_string(),
                                r["tags_count"].to_string(),
                                r["created_at"]
                                    .as_str()
                                    .unwrap_or_default()
                                    .chars()
                                    .take(10)
                                    .collect(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        GitlabCmd::Ci(CiCmd::Lint) => {
            let cfg = ctx.project(None)?;
            let file = Engine::fs_path(&cfg).join(".gitlab-ci.yml");
            let content = std::fs::read_to_string(&file).map_err(|_| {
                DevPilotError::InvalidConfig(format!("{} introuvable", file.display()))
            })?;
            let (c, p) = ctx.e.gitlab_project_of(&cfg).await?;
            let r = c.ci_lint(&p, &content).await?;
            let valid = r["valid"].as_bool().unwrap_or(false);
            out.result(&r, || {
                let mut s = if valid {
                    out.ok("✓ .gitlab-ci.yml valide")
                } else {
                    out.err("✗ .gitlab-ci.yml invalide")
                };
                for e in r["errors"].as_array().into_iter().flatten() {
                    s.push_str(&format!(
                        "\n  {} {}",
                        out.err("erreur"),
                        e.as_str().unwrap_or_default()
                    ));
                }
                for w in r["warnings"].as_array().into_iter().flatten() {
                    s.push_str(&format!(
                        "\n  {} {}",
                        out.warn("avert."),
                        w.as_str().unwrap_or_default()
                    ));
                }
                s
            });
            Ok(if valid { 0 } else { 1 })
        }
    }
}

async fn print_pipeline(
    ctx: &Ctx<'_>,
    c: &devpilot_engine::git::gitlab::GitLab,
    p: &str,
    id: u64,
) -> Result<()> {
    let out = ctx.out;
    let pl = c.pipeline(p, id).await?;
    let jobs = c.pipeline_jobs(p, id).await?;
    let mut stages: Vec<String> = Vec::new();
    for j in &jobs {
        if !stages.contains(&j.stage) {
            stages.push(j.stage.clone());
        }
    }
    out.result(&serde_json::json!({ "pipeline": pl, "jobs": jobs }), || {
        let mut s = format!(
            "Pipeline #{} {} — {} ({})\n",
            pl.id,
            out.status_badge(&pl.status),
            pl.git_ref,
            pl.web_url
        );
        for st in stages.iter().rev() {
            s.push_str(&format!("\n{}\n", out.bold(st)));
            for j in jobs.iter().filter(|j| &j.stage == st) {
                s.push_str(&format!(
                    "  {:<10} #{:<10} {}{}\n",
                    out.status_badge(&j.status),
                    j.id,
                    j.name,
                    if j.is_deployment() {
                        out.warn(" [déploiement]")
                    } else {
                        String::new()
                    }
                ));
            }
        }
        s
    });
    Ok(())
}

pub(crate) fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            for n in chars.by_ref() {
                if n.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

async fn quality(ctx: &Ctx<'_>, cmd: &QualityCmd) -> Result<u8> {
    let cfg = ctx.project(None)?;
    match cmd {
        QualityCmd::List => {
            let t = ctx.e.quality_tools(&cfg);
            ctx.out.result(&t, || {
                t.iter()
                    .map(|x| x.id.clone())
                    .collect::<Vec<_>>()
                    .join("\n")
            });
            Ok(0)
        }
        QualityCmd::Run { tools } => {
            let r = ctx
                .e
                .run_quality(cfg.slug(), tools.as_deref(), &ctx.cancel)
                .await?;
            print_quality(ctx, &r)
        }
    }
}

fn print_quality(ctx: &Ctx<'_>, r: &[devpilot_engine::extras::QualityResult]) -> Result<u8> {
    let out = ctx.out;
    out.result(&r, || {
        table(
            &["outil", "résultat", "durée"],
            r.iter()
                .map(|x| {
                    vec![
                        x.tool.clone(),
                        if x.success {
                            out.ok("succès")
                        } else {
                            out.err("échec")
                        },
                        format!("{:.1} s", x.duration_ms as f64 / 1000.0),
                    ]
                })
                .collect(),
        )
    });
    Ok(if r.iter().all(|x| x.success) { 0 } else { 5 })
}

async fn ports(ctx: &Ctx<'_>, cmd: &PortsCmd) -> Result<u8> {
    let out = ctx.out;
    match cmd {
        PortsCmd::List { all, wsl } => {
            let mut p = devpilot_engine::monitor::windows_ports(!*all).await?;
            if let Some(d) = wsl {
                let ex = devpilot_engine::executor::WslExecutor::new(Some(d.clone()));
                p.extend(devpilot_engine::monitor::wsl_ports(&ex).await?);
            }
            out.result(&p, || {
                table(
                    &[
                        "port",
                        "proto",
                        "adresse",
                        "état",
                        "pid",
                        "processus",
                        "env",
                    ],
                    p.iter()
                        .map(|x| {
                            vec![
                                x.port.to_string(),
                                x.protocol.clone(),
                                x.local_address.clone(),
                                x.state.clone(),
                                x.pid.map(|p| p.to_string()).unwrap_or_default(),
                                x.process.clone().unwrap_or_default(),
                                x.environment.clone(),
                            ]
                        })
                        .collect(),
                )
            });
            Ok(0)
        }
        PortsCmd::Inspect { port } => {
            let p: Vec<_> = devpilot_engine::monitor::windows_ports(false)
                .await?
                .into_iter()
                .filter(|x| x.port == *port)
                .collect();
            let projects: Vec<String> = ctx
                .e
                .list_projects(false)?
                .into_iter()
                .filter(|x| x.config.project.ports.contains(port))
                .map(|x| x.slug)
                .collect();
            out.result(
                &serde_json::json!({ "port": port, "sockets": p, "projects": projects }),
                || {
                    if p.is_empty() {
                        format!("Port {port} libre côté Windows.")
                    } else {
                        let mut s = table(
                            &["proto", "adresse", "état", "pid", "processus"],
                            p.iter()
                                .map(|x| {
                                    vec![
                                        x.protocol.clone(),
                                        x.local_address.clone(),
                                        x.state.clone(),
                                        x.pid.map(|p| p.to_string()).unwrap_or_default(),
                                        x.process.clone().unwrap_or_default(),
                                    ]
                                })
                                .collect(),
                        );
                        if !projects.is_empty() {
                            s.push_str(&format!("\nPort déclaré par : {}", projects.join(", ")));
                        }
                        s
                    }
                },
            );
            Ok(0)
        }
        PortsCmd::Kill { pid } => {
            let name = ctx
                .confirmed(|y| devpilot_engine::monitor::kill_process(*pid, y))
                .await?;
            out.info(&format!("{name} ({pid}) terminé."));
            Ok(0)
        }
    }
}

async fn workflow(ctx: &Ctx<'_>, cmd: &WorkflowCmd) -> Result<u8> {
    let out = ctx.out;
    match cmd {
        WorkflowCmd::List => {
            let l = ctx.e.list_workflows()?;
            out.result(&l, || {
                format!(
                    "{}\n{}",
                    table(
                        &["nom", "fichier", "étapes", "description"],
                        l.iter()
                            .map(|w| vec![
                                w.name.clone(),
                                w.file.clone(),
                                w.steps.to_string(),
                                w.error
                                    .as_ref()
                                    .map(|e| out.err(e))
                                    .unwrap_or_else(|| w.description.clone())
                            ])
                            .collect()
                    ),
                    out.dim(&format!(
                        "Dossier : {}",
                        ctx.e.paths().workflows_dir().display()
                    ))
                )
            });
            Ok(0)
        }
        WorkflowCmd::Show { name } => {
            let w = ctx.e.load_workflow(name)?;
            out.result(&w, || w.to_toml().unwrap_or_default());
            Ok(0)
        }
        WorkflowCmd::Run { name, vars } => {
            let vars: BTreeMap<String, String> = vars.iter().cloned().collect();
            let r = ctx
                .e
                .run_workflow(name, ctx.g.dry_run, &vars, &ctx.cancel)
                .await?;
            out.result(&r, || {
                let mut s = format!(
                    "{} {}\n",
                    out.bold(&r.workflow),
                    if r.dry_run {
                        out.warn("(simulation)")
                    } else {
                        String::new()
                    }
                );
                for st in &r.steps {
                    let status = serde_json::to_value(st.status)
                        .ok()
                        .and_then(|v| v.as_str().map(String::from))
                        .unwrap_or_default();
                    s.push_str(&format!(
                        "  {:<10} {:<30} {}\n",
                        out.status_badge(&status),
                        st.name,
                        out.dim(st.message.as_deref().unwrap_or(""))
                    ));
                }
                s
            });
            Ok(if r.success { 0 } else { 5 })
        }
        WorkflowCmd::Validate { file } => {
            let w =
                devpilot_engine::workflow::Workflow::from_toml(&std::fs::read_to_string(file)?)?;
            out.info(&format!(
                "{} {} : {} étape(s) valides",
                out.ok("✓"),
                w.name,
                w.steps.len()
            ));
            Ok(0)
        }
        WorkflowCmd::Actions => {
            out.result(&devpilot_engine::ACTIONS, || {
                table(
                    &["action", "description"],
                    devpilot_engine::ACTIONS
                        .iter()
                        .map(|(a, d)| vec![a.to_string(), d.to_string()])
                        .collect(),
                )
            });
            Ok(0)
        }
    }
}

async fn db(ctx: &Ctx<'_>, cmd: &DbCmd) -> Result<u8> {
    use devpilot_engine::db::{DbConnection, DbKind};
    let out = ctx.out;
    match cmd {
        DbCmd::List => {
            let l = ctx.e.db_connections()?;
            out.result(&l, || {
                table(
                    &["nom", "type", "hôte", "base", "utilisateur", "mode"],
                    l.iter()
                        .map(|c| {
                            vec![
                                c.name.clone(),
                                format!("{:?}", c.kind).to_lowercase(),
                                if c.kind == DbKind::Sqlite {
                                    c.path.clone().unwrap_or_default()
                                } else {
                                    format!("{}:{}", c.host, c.port)
                                },
                                c.database.clone(),
                                c.user.clone(),
                                if c.read_only {
                                    out.warn("lecture seule")
                                } else {
                                    "écriture".into()
                                },
                            ]
                        })
                        .collect(),
                )
            });
        }
        DbCmd::Suggest => {
            let l = ctx.e.db_suggestions().await?;
            out.result(&l, || {
                table(
                    &["nom", "type", "hôte", "port", "conteneur"],
                    l.iter()
                        .map(|c| {
                            vec![
                                c.name.clone(),
                                format!("{:?}", c.kind).to_lowercase(),
                                c.host.clone(),
                                c.port.to_string(),
                                c.container.clone(),
                            ]
                        })
                        .collect(),
                )
            });
        }
        DbCmd::Add {
            name,
            kind,
            host,
            port,
            database,
            user,
            path,
            writable,
            password_stdin,
            windows_auth,
            trust_cert,
        } => {
            let kind = match kind.as_str() {
                "mysql" => DbKind::Mysql,
                "postgres" => DbKind::Postgres,
                "mssql" => DbKind::Mssql,
                _ => DbKind::Sqlite,
            };
            let mut c = DbConnection {
                name: name.clone(),
                kind,
                host: host.clone(),
                port: *port,
                database: database.clone(),
                user: user.clone(),
                path: path.clone(),
                read_only: true,
                environment: String::new(),
                project: None,
                windows_auth: *windows_auth,
                trust_server_certificate: *trust_cert,
            };
            // Lecture seule par défaut ; l'écriture sur une base distante exige une confirmation.
            c.read_only = !*writable
                || (!c.is_local()
                    && !confirm(
                        &format!("Autoriser l'écriture sur une base NON locale ({host}) ?"),
                        ctx.g.yes,
                    ));
            let pw = if *password_stdin {
                let mut s = String::new();
                std::io::stdin().read_line(&mut s)?;
                Some(s.trim_end().to_string())
            } else {
                None
            };
            ctx.e.save_db_connection(c, pw.as_deref())?;
            out.info(&format!("Connexion « {name} » enregistrée."));
        }
        DbCmd::Remove { name } => {
            ctx.e.remove_db_connection(name)?;
            out.info("Connexion supprimée (mot de passe effacé).");
        }
        DbCmd::Test { name } => {
            let v = ctx.e.db_test(name).await?;
            out.result(&serde_json::json!({ "version": v }), || {
                format!("{} connecté — {v}", out.ok("✓"))
            });
        }
        DbCmd::Tables { name, database } => {
            let t = ctx.e.db_tables(name, database.as_deref()).await?;
            out.result(&t, || t.join("\n"));
        }
        DbCmd::Query {
            name,
            sql,
            database,
        } => {
            let r = ctx
                .confirmed(|y| ctx.e.db_query(name, database.as_deref(), sql, y))
                .await?;
            out.result(&r, || match r.affected {
                Some(n) => format!("{n} ligne(s) affectée(s) en {} ms", r.duration_ms),
                None => {
                    let cols: Vec<&str> = r.columns.iter().map(|s| s.as_str()).collect();
                    table(
                        &cols,
                        r.rows
                            .iter()
                            .map(|row| {
                                row.iter()
                                    .map(|v| match v {
                                        serde_json::Value::String(s) => s.clone(),
                                        serde_json::Value::Null => "NULL".into(),
                                        o => o.to_string(),
                                    })
                                    .collect()
                            })
                            .collect(),
                    ) + &format!(
                        "\n{} ligne(s){} en {} ms",
                        r.rows.len(),
                        if r.truncated { " (tronqué)" } else { "" },
                        r.duration_ms
                    )
                }
            });
        }
        DbCmd::Backups { name, database } => {
            let l = ctx.e.db_backups(name, database.as_deref()).await?;
            out.result(&l, || {
                table(
                    &["fichier", "taille", "modifié"],
                    l.iter()
                        .map(|b| vec![b.file.clone(), b.size.to_string(), b.modified.clone()])
                        .collect(),
                )
            });
        }
        DbCmd::Restore {
            name,
            file,
            database,
        } => {
            let in_backups = ctx.e.paths().backups_dir().join(file);
            // Sinon : chemin côté serveur (SQL Server).
            let src = if file.is_file() || !in_backups.is_file() {
                file.clone()
            } else {
                in_backups
            };
            let m = ctx
                .confirmed(|y| ctx.e.db_restore(name, database.as_deref(), &src, y))
                .await?;
            out.result(&serde_json::json!({ "message": m }), || m.clone());
        }
    }
    Ok(0)
}
