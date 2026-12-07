//! `devpilot` — interface en ligne de commande.
//!
//! Toute la logique vient de `devpilot-engine` (partagé avec la GUI).

mod commands;
mod github;
mod output;

use clap::{Args, Parser, Subcommand, ValueEnum};
use devpilot_engine::core::DevPilotError;
use output::Out;
use std::io::IsTerminal;
use std::process::ExitCode;

#[derive(Parser)]
#[command(
    name = "devpilot",
    version,
    about = "DevPilot — gestionnaire d'environnements de développement",
    propagate_version = true
)]
pub struct Cli {
    #[command(flatten)]
    pub global: Global,
    #[command(subcommand)]
    pub cmd: Cmd,
}

#[derive(Args, Clone)]
pub struct Global {
    /// Sortie JSON (stdout) exploitable par des scripts.
    #[arg(long, global = true)]
    pub json: bool,
    /// Journaux détaillés (stderr).
    #[arg(short, long, global = true)]
    pub verbose: bool,
    /// N'afficher que l'essentiel.
    #[arg(short, long, global = true)]
    pub quiet: bool,
    /// Simuler sans rien modifier (quand l'action le permet).
    #[arg(long, global = true)]
    pub dry_run: bool,
    /// Confirmer les actions sensibles sans question.
    #[arg(short = 'y', long, global = true)]
    pub yes: bool,
    /// Désactiver les couleurs.
    /// (convention no-color.org : toute valeur non vide de NO_COLOR, ex. « 1 »).
    #[arg(long, global = true, env = "NO_COLOR", value_parser = clap::builder::FalseyValueParser::new())]
    pub no_color: bool,
    /// Délai maximal global en secondes.
    #[arg(long, global = true)]
    pub timeout: Option<u64>,
    /// Projet ciblé (slug). Par défaut : projet du dossier courant ou projet actif.
    #[arg(short, long, global = true)]
    pub project: Option<String>,
}

#[derive(Subcommand)]
pub enum Cmd {
    /// Lancer l'application graphique.
    Gui,
    /// Vue d'ensemble (projets, Docker, WSL, système).
    Status,
    /// Diagnostiquer le projet (Project Doctor).
    Doctor,
    /// Gestion des projets.
    #[command(subcommand)]
    Project(ProjectCmd),
    /// Journée de travail.
    #[command(subcommand)]
    Workday(WorkdayCmd),
    /// Docker et Docker Compose.
    #[command(subcommand)]
    Docker(DockerCmd),
    /// Symfony (bin/console).
    #[command(subcommand)]
    Symfony(SymfonyCmd),
    /// Composer (install, update, audit…).
    Composer {
        sub: String,
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
    /// Informations PHP du projet.
    Php,
    /// Git local.
    #[command(subcommand)]
    Git(GitCmd),
    /// GitLab (MR, pipelines, tickets).
    #[command(subcommand)]
    Gitlab(GitlabCmd),
    /// GitHub (Pull Requests, Actions, tickets).
    #[command(subcommand)]
    Github(GithubCmd),
    /// Configuration CI du projet (GitLab CI ou GitHub Actions), lecture seule.
    Ci {
        /// Valider via GitLab CI Lint (si compte GitLab).
        #[arg(long)]
        lint: bool,
    },
    /// Bases de données (MySQL/MariaDB, PostgreSQL, SQLite, SQL Server).
    #[command(subcommand)]
    Db(DbCmd),
    /// Outils qualité (PHPStan, PHP-CS-Fixer en dry-run, ESLint…).
    #[command(subcommand)]
    Quality(QualityCmd),
    /// Tests du projet.
    #[command(subcommand)]
    Test(TestCmd),
    /// Ports utilisés.
    #[command(subcommand)]
    Ports(PortsCmd),
    /// WSL.
    #[command(subcommand)]
    Wsl(WslCmd),
    /// Workflows personnalisés.
    #[command(subcommand)]
    Workflow(WorkflowCmd),
    /// Logs des services du projet.
    Logs {
        #[arg(short, long)]
        follow: bool,
        #[arg(long, default_value_t = 200)]
        tail: usize,
        services: Vec<String>,
    },
    /// Rapports.
    #[command(subcommand)]
    Report(ReportCmd),
    /// Centre de notifications.
    Notifications {
        #[arg(long)]
        unread: bool,
        #[arg(long)]
        mark_read: bool,
        /// Vérifier maintenant GitHub/GitLab (revues, tickets, pipelines).
        #[arg(long)]
        poll: bool,
    },
    /// Ajouter une note au rapport du jour.
    Note { text: Vec<String> },
    /// Informations système.
    System {
        #[arg(long)]
        processes: bool,
    },
    /// Sauvegarde de la base DevPilot.
    Backup { dest: Option<String> },
    /// Génère l'autocomplétion (powershell, bash, zsh, fish).
    Completions { shell: clap_complete::Shell },
}

#[derive(Subcommand)]
pub enum ProjectCmd {
    /// Lister les projets.
    List {
        #[arg(long)]
        archived: bool,
    },
    /// Analyser un dossier sans l'enregistrer.
    Scan {
        path: String,
        #[arg(long)]
        wsl: Option<String>,
    },
    /// Ajouter un projet (détection automatique).
    Add {
        path: String,
        #[arg(long)]
        name: Option<String>,
        /// Projet WSL : nom de la distribution.
        #[arg(long)]
        wsl: Option<String>,
    },
    Info {
        slug: Option<String>,
    },
    Start {
        slug: Option<String>,
        /// Lancer aussi les processus longs et rester attaché (Ctrl+C pour arrêter).
        #[arg(long)]
        attach: bool,
        #[arg(long)]
        build: bool,
        #[arg(long, value_delimiter = ',')]
        services: Option<Vec<String>>,
        /// Étape à ignorer, par son nom (répétable).
        #[arg(long)]
        skip: Vec<String>,
    },
    Stop {
        slug: Option<String>,
    },
    Restart {
        slug: Option<String>,
    },
    Doctor {
        slug: Option<String>,
        /// Appliquer une correction proposée (ex. composer.install).
        #[arg(long)]
        fix: Option<String>,
    },
    /// Ouvrir le projet (IDE par défaut).
    Open {
        slug: Option<String>,
        #[arg(long, value_enum, default_value_t = OpenTarget::Ide)]
        with: OpenTarget,
    },
    /// Exporter la configuration TOML.
    Export {
        slug: Option<String>,
        #[arg(long)]
        output: Option<String>,
    },
    /// Importer une configuration TOML.
    Import {
        file: String,
        #[arg(long)]
        overwrite: bool,
    },
    Duplicate {
        slug: String,
        name: String,
    },
    Archive {
        slug: String,
        #[arg(long)]
        restore: bool,
    },
    /// Supprimer la configuration (jamais les fichiers du projet).
    Remove {
        slug: String,
    },
    /// Définir le projet actif par défaut.
    Use {
        slug: String,
    },
}

#[derive(Clone, Copy, ValueEnum)]
pub enum OpenTarget {
    Ide,
    Terminal,
    Browser,
    Folder,
}

#[derive(Subcommand)]
pub enum WorkdayCmd {
    Start {
        #[arg(long)]
        profile: Option<String>,
        #[arg(long)]
        attach: bool,
    },
    Stop,
    Status,
    Profiles,
}

#[derive(Subcommand)]
pub enum DockerCmd {
    Status,
    Ps {
        #[arg(short, long)]
        all: bool,
    },
    Stats,
    Images,
    Volumes,
    Networks,
    Contexts,
    Start {
        id: String,
    },
    Stop {
        id: String,
    },
    Restart {
        id: String,
    },
    Pause {
        id: String,
    },
    Unpause {
        id: String,
    },
    Rm {
        id: String,
    },
    Inspect {
        id: String,
        #[arg(long, default_value = "container")]
        kind: String,
    },
    Logs {
        id: String,
        #[arg(short, long)]
        follow: bool,
        #[arg(long, default_value_t = 200)]
        tail: usize,
    },
    Pull {
        image: String,
    },
    /// Supprimer un volume (retaper le nom pour confirmer).
    VolumeRm {
        name: String,
    },
    /// Espace récupérable (aucune suppression).
    Df,
    /// Nettoyage ciblé ; --dry-run affiche l'espace récupérable. Jamais de volumes.
    Prune {
        #[arg(long)]
        containers: bool,
        #[arg(long)]
        images: bool,
        #[arg(long)]
        build_cache: bool,
    },
    /// Lancer Docker Desktop.
    StartDesktop,
    #[command(subcommand)]
    Compose(ComposeCmd),
}

#[derive(Subcommand)]
pub enum ComposeCmd {
    Up {
        services: Vec<String>,
        #[arg(long)]
        build: bool,
    },
    Down,
    Start {
        services: Vec<String>,
    },
    Stop {
        services: Vec<String>,
    },
    Restart {
        services: Vec<String>,
    },
    Build {
        services: Vec<String>,
    },
    Pull {
        services: Vec<String>,
    },
    Ps,
    Config,
    Deps,
    Logs {
        services: Vec<String>,
        #[arg(long, default_value_t = 200)]
        tail: usize,
    },
    Exec {
        service: String,
        #[arg(trailing_var_arg = true, allow_hyphen_values = true, required = true)]
        command: Vec<String>,
    },
}

#[derive(Subcommand)]
pub enum SymfonyCmd {
    Routes {
        #[arg(long)]
        filter: Option<String>,
    },
    Commands,
    About,
    CacheClear,
    #[command(subcommand)]
    Migrations(MigrationsCmd),
    /// Commande bin/console libre : `devpilot symfony console -- debug:router`.
    Console {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true, required = true)]
        args: Vec<String>,
    },
}

#[derive(Subcommand)]
pub enum MigrationsCmd {
    Status,
    List,
    /// Exécuter les migrations (confirmation requise).
    Migrate,
}

#[derive(Subcommand)]
pub enum GitCmd {
    Status {
        #[arg(long)]
        all: bool,
    },
    Fetch {
        #[arg(long)]
        all: bool,
    },
    Pull,
    Push {
        #[arg(long)]
        set_upstream: bool,
    },
    Branches,
    Log {
        #[arg(short, default_value_t = 20)]
        n: usize,
    },
    Switch {
        branch: String,
    },
    Branch {
        name: String,
        #[arg(long)]
        from: Option<String>,
    },
    Diff {
        #[arg(long)]
        staged: bool,
        path: Option<String>,
    },
    Commit {
        #[arg(short, long)]
        message: String,
        #[arg(long)]
        amend: bool,
    },
    Stash {
        #[arg(default_value = "push")]
        op: String,
        #[arg(short, long)]
        message: Option<String>,
    },
}

#[derive(Subcommand)]
pub enum GitlabCmd {
    #[command(subcommand)]
    Auth(AuthCmd),
    #[command(subcommand)]
    Projects(GlProjectsCmd),
    #[command(subcommand)]
    Issues(IssuesCmd),
    #[command(subcommand)]
    Mr(MrCmd),
    #[command(subcommand)]
    Pipelines(PipelinesCmd),
    #[command(subcommand)]
    Jobs(JobsCmd),
    #[command(subcommand)]
    Ci(CiCmd),
    /// Container Registry du projet.
    Registry,
}

#[derive(Subcommand)]
pub enum AuthCmd {
    /// Enregistrer un Personal Access Token (lu sur stdin ou saisi, jamais en argument).
    Login {
        #[arg(long, default_value = "https://gitlab.com")]
        url: String,
        /// Lire le token sur l'entrée standard.
        #[arg(long)]
        token_stdin: bool,
        #[arg(long)]
        default: bool,
    },
    Logout {
        #[arg(long)]
        url: String,
        #[arg(long)]
        username: String,
    },
    Status {
        #[arg(long)]
        offline: bool,
    },
}

#[derive(Subcommand)]
pub enum GlProjectsCmd {
    List {
        #[arg(long)]
        search: Option<String>,
    },
}

#[derive(Subcommand)]
pub enum IssuesCmd {
    List {
        #[arg(long)]
        assigned_to_me: bool,
        #[arg(long, default_value = "opened")]
        state: String,
        #[arg(long)]
        search: Option<String>,
    },
    Show {
        iid: u64,
    },
    /// Start Issue : propose la branche puis la crée après confirmation.
    Start {
        iid: u64,
        #[arg(long, value_name = "TYPE")]
        kind: Option<String>,
    },
    Create {
        title: String,
        #[arg(long)]
        description: Option<String>,
    },
    Close {
        iid: u64,
    },
    Comment {
        iid: u64,
        body: String,
    },
}

#[derive(Subcommand)]
pub enum MrCmd {
    List {
        #[arg(long)]
        mine: bool,
        #[arg(long)]
        review: bool,
        #[arg(long)]
        assigned: bool,
        #[arg(long, default_value = "opened")]
        state: String,
    },
    Show {
        iid: u64,
    },
    /// Créer une MR pour la branche courante.
    Create {
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        description: Option<String>,
        #[arg(long)]
        issue: Option<u64>,
        #[arg(long)]
        draft: bool,
    },
    Approve {
        iid: u64,
    },
    Merge {
        iid: u64,
    },
    Comment {
        iid: u64,
        body: String,
    },
}

#[derive(Subcommand)]
pub enum PipelinesCmd {
    List {
        #[arg(long = "ref")]
        git_ref: Option<String>,
        #[arg(long)]
        status: Option<String>,
    },
    Show {
        id: u64,
    },
    /// Suivre le dernier pipeline de la branche courante jusqu'à sa fin.
    Watch {
        id: Option<u64>,
    },
    Retry {
        id: u64,
    },
    Cancel {
        id: u64,
    },
    Run {
        #[arg(long = "ref")]
        git_ref: Option<String>,
    },
}

#[derive(Subcommand)]
pub enum JobsCmd {
    Logs { id: u64 },
    Retry { id: u64 },
    Play { id: u64 },
}

#[derive(Subcommand)]
pub enum CiCmd {
    /// Valider .gitlab-ci.yml via CI Lint.
    Lint,
}

#[derive(Subcommand)]
pub enum GithubCmd {
    #[command(subcommand)]
    Auth(GhAuthCmd),
    #[command(subcommand)]
    Pr(PrCmd),
    #[command(subcommand)]
    Runs(RunsCmd),
    /// Logs d'un job GitHub Actions.
    JobLogs { id: u64 },
    #[command(subcommand)]
    Issues(GhIssuesCmd),
}

#[derive(Subcommand)]
pub enum GhAuthCmd {
    /// Enregistrer un token (fine-grained ou classique), lu sur stdin ou saisi.
    Login {
        #[arg(long, default_value = "github.com")]
        host: String,
        #[arg(long)]
        token_stdin: bool,
        #[arg(long)]
        default: bool,
    },
    Logout {
        #[arg(long, default_value = "github.com")]
        host: String,
        #[arg(long)]
        username: String,
    },
    Status {
        #[arg(long)]
        offline: bool,
    },
}

#[derive(Subcommand)]
pub enum PrCmd {
    List {
        #[arg(long)]
        mine: bool,
        #[arg(long)]
        review: bool,
        #[arg(long)]
        assigned: bool,
        #[arg(long, default_value = "open")]
        state: String,
    },
    Show {
        number: u64,
    },
    /// Créer une PR pour la branche courante.
    Create {
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        body: Option<String>,
        #[arg(long)]
        issue: Option<u64>,
        #[arg(long)]
        draft: bool,
    },
    Approve {
        number: u64,
    },
    Merge {
        number: u64,
        #[arg(long, default_value = "squash")]
        method: String,
    },
    Comment {
        number: u64,
        body: String,
    },
}

#[derive(Subcommand)]
pub enum RunsCmd {
    List {
        #[arg(long)]
        branch: Option<String>,
    },
    Show {
        id: u64,
    },
    /// Suivre la dernière exécution de la branche courante jusqu'à sa fin.
    Watch {
        id: Option<u64>,
    },
    Rerun {
        id: u64,
        #[arg(long)]
        failed: bool,
    },
    Cancel {
        id: u64,
    },
}

#[derive(Subcommand)]
pub enum GhIssuesCmd {
    List {
        #[arg(long)]
        assigned_to_me: bool,
        #[arg(long, default_value = "open")]
        state: String,
    },
    Show {
        number: u64,
    },
    Start {
        number: u64,
        #[arg(long, value_name = "TYPE")]
        kind: Option<String>,
    },
    Create {
        title: String,
        #[arg(long)]
        body: Option<String>,
    },
    Close {
        number: u64,
    },
}

#[derive(Subcommand)]
pub enum DbCmd {
    List,
    /// Bases détectées dans les conteneurs Docker.
    Suggest,
    /// Ajouter une connexion (mot de passe lu sur stdin, stocké dans le coffre Windows).
    Add {
        #[arg(long)]
        name: String,
        #[arg(long, value_parser = ["mysql", "postgres", "sqlite", "mssql"])]
        kind: String,
        #[arg(long, default_value = "127.0.0.1")]
        host: String,
        #[arg(long, default_value_t = 0)]
        port: u16,
        #[arg(long, default_value = "")]
        database: String,
        #[arg(long, default_value = "")]
        user: String,
        #[arg(long)]
        path: Option<String>,
        /// Autoriser l'écriture (par défaut : lecture seule hors local).
        #[arg(long)]
        writable: bool,
        #[arg(long)]
        password_stdin: bool,
        /// SQL Server : authentification Windows intégrée.
        #[arg(long)]
        windows_auth: bool,
        /// SQL Server local (Docker) : accepter un certificat auto-signé.
        #[arg(long)]
        trust_cert: bool,
    },
    Remove {
        name: String,
    },
    Test {
        name: String,
    },
    Tables {
        name: String,
        #[arg(long)]
        database: Option<String>,
    },
    Query {
        name: String,
        sql: String,
        #[arg(long)]
        database: Option<String>,
    },
    /// Dumps disponibles dans le dossier de sauvegardes.
    Backups {
        name: String,
        /// SQL Server : base dont lister les sauvegardes (msdb).
        #[arg(long)]
        database: Option<String>,
    },
    /// Restaurer un dump (.sql, copie SQLite, ou .bak côté serveur SQL Server) — action destructive.
    Restore {
        name: String,
        file: std::path::PathBuf,
        #[arg(long)]
        database: Option<String>,
    },
}

#[derive(Subcommand)]
pub enum QualityCmd {
    Run {
        #[arg(long, value_delimiter = ',')]
        tools: Option<Vec<String>>,
    },
    List,
}

#[derive(Subcommand)]
pub enum TestCmd {
    Run,
}

#[derive(Subcommand)]
pub enum PortsCmd {
    List {
        #[arg(long)]
        all: bool,
        /// Inclure une distribution WSL.
        #[arg(long)]
        wsl: Option<String>,
    },
    Inspect {
        port: u16,
    },
    Kill {
        pid: u32,
    },
}

#[derive(Subcommand)]
pub enum WslCmd {
    List,
    Status,
}

#[derive(Subcommand)]
pub enum WorkflowCmd {
    List,
    Show {
        name: String,
    },
    Run {
        name: String,
        /// Variables `cle=valeur`.
        #[arg(long = "var", value_parser = parse_kv)]
        vars: Vec<(String, String)>,
    },
    Validate {
        file: String,
    },
    /// Actions disponibles dans les workflows.
    Actions,
}

fn parse_kv(s: &str) -> Result<(String, String), String> {
    s.split_once('=')
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .ok_or_else(|| "format attendu : cle=valeur".into())
}

#[derive(Subcommand)]
pub enum ReportCmd {
    Daily {
        #[arg(long, value_enum, default_value_t = ReportFormat::Markdown)]
        format: ReportFormat,
        /// Depuis N jours (défaut : aujourd'hui).
        #[arg(long)]
        days: Option<i64>,
    },
}

#[derive(Clone, Copy, ValueEnum)]
pub enum ReportFormat {
    Markdown,
    Text,
    Json,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let g = &cli.global;
    let out = Out {
        json: g.json,
        quiet: g.quiet,
        color: !g.no_color && !g.json && std::io::stdout().is_terminal(),
        verbose: g.verbose,
    };
    let level = if g.verbose { "debug" } else { "warn" };
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("DEVPILOT_LOG")
                .unwrap_or_else(|_| level.into()),
        )
        .with_writer(std::io::stderr)
        .with_target(false)
        .init();

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("runtime tokio");
    let result = rt.block_on(async {
        match g.timeout {
            Some(t) => tokio::time::timeout(
                std::time::Duration::from_secs(t),
                commands::dispatch(&cli, out),
            )
            .await
            .unwrap_or_else(|_| {
                Err(DevPilotError::Timeout {
                    command: "devpilot".into(),
                    seconds: t,
                })
            }),
            None => commands::dispatch(&cli, out).await,
        }
    });
    match result {
        Ok(code) => ExitCode::from(code),
        Err(e) => {
            let report = e.report();
            if out.json {
                eprintln!(
                    "{}",
                    serde_json::to_string(&serde_json::json!({ "error": report }))
                        .unwrap_or_default()
                );
            } else {
                eprintln!("{} {}", out.err("Erreur :"), report.message);
                if let Some(d) = &report.details {
                    for l in d
                        .lines()
                        .rev()
                        .take(15)
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                    {
                        eprintln!("  {}", out.dim(l));
                    }
                }
                if let Some(h) = &report.hint {
                    eprintln!("{} {h}", out.warn("Piste :"));
                }
            }
            ExitCode::from(report.exit_code.clamp(1, 255) as u8)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::CommandFactory;

    #[test]
    fn cli_definition_is_valid() {
        Cli::command().debug_assert();
    }

    #[test]
    fn parses_spec_examples() {
        for args in [
            "devpilot project start mon-projet",
            "devpilot docker compose up --project mon-projet",
            "devpilot docker prune --dry-run",
            "devpilot symfony console --project mon-projet -- debug:router",
            "devpilot git status --all",
            "devpilot ports inspect 8000",
            "devpilot workflow run morning --dry-run",
            "devpilot logs --project mon-projet --follow",
            "devpilot gitlab issues list --assigned-to-me",
            "devpilot gitlab mr list --review",
            "devpilot gitlab jobs retry 456",
            "devpilot report daily",
            "devpilot github pr list --review",
            "devpilot github runs watch",
            "devpilot github issues start 12 --kind fix",
        ] {
            Cli::try_parse_from(args.split_whitespace()).unwrap_or_else(|e| panic!("{args}: {e}"));
        }
    }
}
