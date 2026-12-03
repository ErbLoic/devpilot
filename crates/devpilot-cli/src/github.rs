//! Sous-commandes `devpilot github …`.

use crate::commands::{strip_ansi, Ctx};
use crate::output::{confirm, table};
use crate::*;
use devpilot_engine::core::{DevPilotError, Result};
use devpilot_engine::git::github::{GitHub, PrScope};
use std::time::Duration;

async fn repo(ctx: &Ctx<'_>) -> Result<(GitHub, String)> {
    let cfg = ctx.project(None)?;
    ctx.e.github_repo_of(&cfg).await
}

async fn current_branch(ctx: &Ctx<'_>) -> Result<Option<String>> {
    let cfg = ctx.project(None)?;
    Ok(ctx.e.git_for(&cfg).status().await?.branch)
}

pub async fn github(ctx: &Ctx<'_>, cmd: &GithubCmd) -> Result<u8> {
    let out = ctx.out;
    match cmd {
        GithubCmd::Auth(GhAuthCmd::Login {
            host,
            token_stdin,
            default,
        }) => {
            let token = if *token_stdin {
                let mut s = String::new();
                std::io::stdin().read_line(&mut s)?;
                s.trim().to_string()
            } else if let Ok(t) = std::env::var("DEVPILOT_GITHUB_TOKEN") {
                t
            } else {
                eprint!("Token GitHub (fine-grained conseillé : Contents, Pull requests, Issues, Actions) : ");
                let mut s = String::new();
                std::io::stdin().read_line(&mut s)?;
                s.trim().to_string()
            };
            if token.is_empty() {
                return Err(DevPilotError::InvalidConfig("token vide".into()));
            }
            let u = ctx.e.github_login(host, &token, *default).await?;
            out.result(&u, || format!("{} connecté à {host} en tant que {} — token stocké dans le Gestionnaire d'identifiants Windows.", out.ok("✓"), u.login));
        }
        GithubCmd::Auth(GhAuthCmd::Logout { host, username }) => {
            ctx.e.github_logout(host, username)?;
            out.info("Compte supprimé (token effacé).");
        }
        GithubCmd::Auth(GhAuthCmd::Status { offline }) => {
            let s = ctx.e.github_status(!offline).await?;
            out.result(&s, || {
                table(
                    &["hôte", "compte", "défaut", "token", "valide"],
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
                            ]
                        })
                        .collect(),
                )
            });
        }
        GithubCmd::Pr(p) => match p {
            PrCmd::List {
                mine,
                review,
                assigned,
                state,
            } => {
                let scope = if *review {
                    PrScope::Review
                } else if *assigned {
                    PrScope::Assigned
                } else if *mine {
                    PrScope::Mine
                } else {
                    PrScope::All
                };
                let (c, r) = if scope == PrScope::All || ctx.g.project.is_some() {
                    let (c, r) = repo(ctx).await?;
                    (c, Some(r))
                } else {
                    (ctx.e.github_client(None)?, None)
                };
                let list = c.pull_requests(scope, state, r.as_deref()).await?;
                out.result(&list, || {
                    table(
                        &["#", "dépôt", "titre", "branches", "état", "MAJ"],
                        list.iter()
                            .map(|x| {
                                vec![
                                    x.number.to_string(),
                                    x.repository.clone().unwrap_or_default(),
                                    format!(
                                        "{}{}",
                                        if x.draft {
                                            out.dim("[Draft] ")
                                        } else {
                                            String::new()
                                        },
                                        x.title
                                    ),
                                    match (&x.head, &x.base) {
                                        (Some(h), Some(b)) => format!("{} → {}", h.name, b.name),
                                        _ => String::new(),
                                    },
                                    out.status_badge(&x.state),
                                    x.updated_at.chars().take(10).collect(),
                                ]
                            })
                            .collect(),
                    )
                });
            }
            PrCmd::Show { number } => {
                let (c, r) = repo(ctx).await?;
                let x = c.pull_request(&r, *number).await?;
                let reviews = c.pr_reviews(&r, *number).await.unwrap_or_default();
                let approvals = reviews.iter().filter(|v| v["state"] == "APPROVED").count();
                out.result(&x, || {
                    format!(
                        "#{} {}\n{} → {} · {} · fusionnable : {}\nApprobations : {approvals}\n{}\n\n{}",
                        x.number,
                        out.bold(&x.title),
                        x.head.as_ref().map(|h| h.name.as_str()).unwrap_or(""),
                        x.base.as_ref().map(|h| h.name.as_str()).unwrap_or(""),
                        x.state,
                        x.mergeable_state.clone().unwrap_or_else(|| "?".into()),
                        x.html_url,
                        x.body.clone().unwrap_or_default()
                    )
                });
            }
            PrCmd::Create {
                title,
                body,
                issue,
                draft,
            } => {
                let cfg = ctx.project(None)?;
                let pr = ctx
                    .confirmed(|y| {
                        ctx.e.create_pr_for_current_branch(
                            cfg.slug(),
                            title.clone(),
                            body.clone(),
                            *issue,
                            *draft,
                            y,
                        )
                    })
                    .await?;
                out.result(&pr, || {
                    format!("{} PR #{} créée : {}", out.ok("✓"), pr.number, pr.html_url)
                });
            }
            PrCmd::Approve { number } => {
                let (c, r) = repo(ctx).await?;
                c.approve(&r, *number).await?;
                out.info(&format!("PR #{number} approuvée."));
            }
            PrCmd::Merge { number, method } => {
                let (c, r) = repo(ctx).await?;
                ctx.confirmed(|y| c.merge(&r, *number, method, y)).await?;
                out.info(&format!("PR #{number} fusionnée ({method})."));
            }
            PrCmd::Comment { number, body } => {
                let (c, r) = repo(ctx).await?;
                c.comment(&r, *number, body).await?;
                out.info("Commentaire ajouté.");
            }
        },
        GithubCmd::Runs(rc) => {
            let (c, r) = repo(ctx).await?;
            match rc {
                RunsCmd::List { branch } => {
                    let l = c.workflow_runs(&r, branch.as_deref()).await?;
                    out.result(&l, || {
                        table(
                            &[
                                "id",
                                "workflow",
                                "état",
                                "branche",
                                "événement",
                                "titre",
                                "date",
                            ],
                            l.iter()
                                .map(|x| {
                                    vec![
                                        x.id.to_string(),
                                        x.name.clone().unwrap_or_default(),
                                        out.status_badge(&x.effective_status()),
                                        x.head_branch.clone().unwrap_or_default(),
                                        x.event.clone(),
                                        x.display_title
                                            .clone()
                                            .unwrap_or_default()
                                            .chars()
                                            .take(40)
                                            .collect(),
                                        x.created_at.chars().take(16).collect(),
                                    ]
                                })
                                .collect(),
                        )
                    });
                }
                RunsCmd::Show { id } => print_run(ctx, &c, &r, *id).await?,
                RunsCmd::Watch { id } => {
                    let id = match id {
                        Some(i) => *i,
                        None => {
                            let b = current_branch(ctx).await?;
                            c.workflow_runs(&r, b.as_deref())
                                .await?
                                .first()
                                .map(|x| x.id)
                                .ok_or_else(|| {
                                    DevPilotError::GitHub(
                                        "aucune exécution GitHub Actions pour cette branche".into(),
                                    )
                                })?
                        }
                    };
                    loop {
                        let run = c.workflow_run(&r, id).await?;
                        let st = run.effective_status();
                        out.info(&format!("Exécution #{id} : {}", out.status_badge(&st)));
                        if run.status == "completed" {
                            print_run(ctx, &c, &r, id).await?;
                            ctx.e.notify(
                                if st == "success" { "info" } else { "error" },
                                "github",
                                &format!("GitHub Actions #{id} : {st}"),
                                &run.html_url,
                            );
                            return Ok(if st == "success" { 0 } else { 5 });
                        }
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_secs(15)) => {}
                            _ = ctx.cancel.cancelled() => return Err(DevPilotError::Cancelled),
                        }
                    }
                }
                RunsCmd::Rerun { id, failed } => {
                    ctx.confirmed(|y| c.rerun(&r, *id, *failed, y)).await?;
                    out.info(&format!("Exécution #{id} relancée."));
                }
                RunsCmd::Cancel { id } => {
                    ctx.confirmed(|y| c.cancel_run(&r, *id, y)).await?;
                    out.info(&format!("Exécution #{id} annulée."));
                }
            }
        }
        GithubCmd::JobLogs { id } => {
            let (c, r) = repo(ctx).await?;
            println!(
                "{}",
                devpilot_engine::security::redact(&strip_ansi(&c.job_log(&r, *id).await?))
            );
        }
        GithubCmd::Issues(i) => match i {
            GhIssuesCmd::List {
                assigned_to_me,
                state,
            } => {
                let (c, r) = if ctx.g.project.is_some() || !*assigned_to_me {
                    let (c, r) = repo(ctx).await?;
                    (c, Some(r))
                } else {
                    (ctx.e.github_client(None)?, None)
                };
                let list = c.issues(r.as_deref(), *assigned_to_me, state).await?;
                out.result(&list, || {
                    table(
                        &["#", "dépôt", "titre", "état", "labels"],
                        list.iter()
                            .map(|x| {
                                vec![
                                    x.number.to_string(),
                                    x.repository().unwrap_or_default(),
                                    x.title.clone(),
                                    x.state.clone(),
                                    x.labels
                                        .iter()
                                        .map(|l| l.name.clone())
                                        .collect::<Vec<_>>()
                                        .join(","),
                                ]
                            })
                            .collect(),
                    )
                });
            }
            GhIssuesCmd::Show { number } => {
                let (c, r) = repo(ctx).await?;
                let x = c.issue(&r, *number).await?;
                out.result(&x, || {
                    format!(
                        "#{} {}\n{}\n{}\n\n{}",
                        x.number,
                        out.bold(&x.title),
                        x.state,
                        x.html_url,
                        x.body.clone().unwrap_or_default()
                    )
                });
            }
            GhIssuesCmd::Start { number, kind } => {
                let cfg = ctx.project(None)?;
                let p = ctx
                    .e
                    .start_github_issue(cfg.slug(), *number, kind.as_deref(), false)
                    .await?;
                out.info(&format!(
                    "Ticket #{number} : {}\nBranche proposée : {} (depuis {})",
                    p.issue.title,
                    out.bold(&p.branch),
                    p.base
                ));
                for w in &p.warnings {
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
                    .start_github_issue(cfg.slug(), *number, kind.as_deref(), true)
                    .await?;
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
            GhIssuesCmd::Create { title, body } => {
                let (c, r) = repo(ctx).await?;
                let x = c
                    .create_issue(&r, title, body.as_deref().unwrap_or(""))
                    .await?;
                out.result(&x, || format!("Ticket #{} créé : {}", x.number, x.html_url));
            }
            GhIssuesCmd::Close { number } => {
                let (c, r) = repo(ctx).await?;
                c.set_issue_state(&r, *number, false).await?;
                out.info(&format!("Ticket #{number} fermé."));
            }
        },
    }
    Ok(0)
}

async fn print_run(ctx: &Ctx<'_>, c: &GitHub, r: &str, id: u64) -> Result<()> {
    let out = ctx.out;
    let run = c.workflow_run(r, id).await?;
    let jobs = c.run_jobs(r, id).await?;
    out.result(&serde_json::json!({ "run": run, "jobs": jobs }), || {
        let mut s = format!(
            "{} #{} {} — {} ({})\n",
            run.name.clone().unwrap_or_default(),
            run.id,
            out.status_badge(&run.effective_status()),
            run.head_branch.clone().unwrap_or_default(),
            run.html_url
        );
        for j in &jobs {
            let st = if j.status == "completed" {
                j.conclusion.clone().unwrap_or_default()
            } else {
                j.status.clone()
            };
            s.push_str(&format!(
                "  {:<12} #{:<12} {}{}\n",
                out.status_badge(&st),
                j.id,
                j.name,
                if j.is_deployment() {
                    out.warn(" [déploiement]")
                } else {
                    String::new()
                }
            ));
        }
        s
    });
    Ok(())
}
