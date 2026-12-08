// Données fictives du mode démo (`npm run dev` puis http://localhost:1420/?demo).
// Sert uniquement à travailler l'interface sans le moteur : jamais embarqué en production.
import { ApiError } from "./api";
import type { Container, DevEvent, LifecycleReport, Notification, Overview, ProjectConfig, ProjectItem, SystemSnapshot, WslStatus } from "./types";

const GB = 1024 ** 3;
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function project(slug: string, name: string, opts: Partial<ProjectConfig["project"]> & { docker?: boolean; symfony?: boolean; front?: boolean; messenger?: boolean }): ProjectConfig {
  const { docker = false, symfony = false, front = false, messenger = false, ...p } = opts;
  return {
    schema_version: 1,
    project: { name, slug, description: "", path: `C:\\dev\\${slug}`, environment: "windows", ports: [], tags: [], links: [], ...p },
    docker: { enabled: docker, compose_files: docker ? ["compose.yaml"] : [], profiles: [], services: [] },
    symfony: { enabled: symfony, execution: docker ? "docker" : "local", service: docker ? "php" : undefined, console: "bin/console", use_symfony_server: symfony && !docker },
    frontend: { enabled: front, execution: "local", package_manager: "npm", script: front ? "dev" : undefined },
    messenger: { enabled: messenger, transports: messenger ? ["async"] : [] },
    health: { urls: [], tcp: [], timeout_seconds: 5 },
    quality: { tools: symfony ? ["phpstan", "php-cs-fixer"] : front ? ["eslint"] : [] },
    git: { branch_template: "{type}/{issue}-{slug}", default_branch_type: "feature" },
  };
}

const running = new Set(["boutique"]);
let workday = true;
let notifications: Notification[] = [
  { id: 1, level: "error", source: "gitlab", title: "Pipeline en échec sur main", body: "api-catalogue · job phpstan", at: ago(12), read: false },
  { id: 2, level: "info", source: "github", title: "Revue demandée", body: "front-vitrine · « Nouveau panier »", at: ago(95), read: false },
  { id: 3, level: "warning", source: "devpilot", title: "Mise à jour de Composer disponible", body: "", at: ago(60 * 26), read: true },
];

const configs: ProjectConfig[] = [
  project("boutique", "Boutique", { tags: ["symfony", "docker"], url: "https://boutique.localhost", color: "#6366f1", php_version: "8.3", ports: [8000, 5432], docker: true, symfony: true, messenger: true }),
  project("api-catalogue", "API Catalogue", { tags: ["symfony"], url: "https://127.0.0.1:8001", color: "#0ea5e9", php_version: "8.2", ports: [8001], symfony: true, environment: "wsl", distribution: "Ubuntu" }),
  project("front-vitrine", "Front Vitrine", { tags: ["vite", "react"], url: "http://localhost:5173", color: "#f59e0b", node_version: "22", ports: [5173], front: true }),
  project("outils-internes", "Outils internes", { tags: ["node"], color: "#10b981", node_version: "20", front: true }),
];

const items = (): ProjectItem[] => configs.map((config) => ({ slug: config.project.slug, archived: false, running: running.has(config.project.slug), updated_at: ago(60 * 30), config }));

const system = (): SystemSnapshot => ({
  hostname: "POSTE-DEMO",
  os: "Windows 11",
  cpu_percent: 14 + Math.random() * 18,
  cpu_count: 16,
  memory_total: 32 * GB,
  memory_used: 19.4 * GB + Math.random() * GB,
  uptime_secs: 3600 * 27,
  disks: [
    { mount: "C:\\", total: 512 * GB, available: 61 * GB },
    { mount: "D:\\", total: 1024 * GB, available: 640 * GB },
  ],
  networks: [],
});

const wsl: WslStatus = { installed: true, default: "Ubuntu", distributions: [{ name: "Ubuntu", state: "Running", version: 2, is_default: true }, { name: "docker-desktop", state: "Running", version: 2, is_default: false }] };

const containers: Container[] = [
  { id: "a1", name: "boutique-php-1", image: "php:8.3-fpm", state: "running", status: "Up 2 hours", health: "healthy", ports: "9000/tcp", networks: "boutique_default", running_for: "2 hours", compose_project: "boutique", compose_service: "php" },
  { id: "a2", name: "boutique-database-1", image: "postgres:16", state: "running", status: "Up 2 hours", health: "healthy", ports: "0.0.0.0:5432->5432/tcp", networks: "boutique_default", running_for: "2 hours", compose_project: "boutique", compose_service: "database" },
  { id: "a3", name: "boutique-mailer-1", image: "axllent/mailpit", state: "running", status: "Up 2 hours (unhealthy)", health: "unhealthy", ports: "0.0.0.0:8025->8025/tcp", networks: "boutique_default", running_for: "2 hours", compose_project: "boutique", compose_service: "mailer" },
  { id: "a4", name: "redis-cache", image: "redis:7", state: "exited", status: "Exited (0) 3 days ago", ports: "", networks: "bridge", running_for: "3 days" },
];

let desktop = { autostart: false, shortcut: "Ctrl+Alt+D", default_shortcut: "Ctrl+Alt+D" };
let forgeNotif = { enabled: true, interval_minutes: 5, pipeline_failed: true, pipeline_succeeded: false, review_requested: true, assigned_issue: true, windows_toasts: true };

const dockerLists: Record<string, unknown[]> = {
  containers,
  stats: [
    { id: "a1", name: "boutique-php-1", cpu_percent: 2.4, mem_usage: "142MiB / 7.6GiB" },
    { id: "a2", name: "boutique-database-1", cpu_percent: 0.8, mem_usage: "61MiB / 7.6GiB" },
    { id: "a3", name: "boutique-mailer-1", cpu_percent: 0.1, mem_usage: "18MiB / 7.6GiB" },
  ],
  images: [
    { id: "3f1c2a9d8e7b", repository: "php", tag: "8.3-fpm", size: "512MB", created_since: "il y a 2 semaines", dangling: false },
    { id: "9b8e7d6c5a41", repository: "postgres", tag: "16", size: "432MB", created_since: "il y a 1 mois", dangling: false },
    { id: "77aa21c0be3f", repository: "axllent/mailpit", tag: "latest", size: "31MB", created_since: "il y a 3 semaines", dangling: false },
    { id: "c0ffee123456", repository: "redis", tag: "7", size: "117MB", created_since: "il y a 2 mois", dangling: false },
    { id: "d4e5f6a7b8c9", repository: "<none>", tag: "<none>", size: "498MB", created_since: "il y a 5 jours", dangling: true },
  ],
  volumes: [
    { name: "boutique_database_data", driver: "local", compose_project: "boutique", in_use: true, may_contain_database: true },
    { name: "boutique_mailpit", driver: "local", compose_project: "boutique", in_use: true, may_contain_database: false },
    { name: "ancien_projet_db", driver: "local", in_use: false, may_contain_database: true },
  ],
  networks: [
    { id: "1a2b3c4d5e6f", name: "bridge", driver: "bridge", scope: "local" },
    { id: "2b3c4d5e6f7a", name: "host", driver: "host", scope: "local" },
    { id: "3c4d5e6f7a8b", name: "boutique_default", driver: "bridge", scope: "local" },
  ],
  df: [
    { kind: "Images", total: "5", active: "3", size: "1.59GB", reclaimable: "615MB (38%)" },
    { kind: "Containers", total: "4", active: "3", size: "2.1MB", reclaimable: "0B (0%)" },
    { kind: "Local Volumes", total: "3", active: "2", size: "880MB", reclaimable: "214MB (24%)" },
    { kind: "Build Cache", total: "38", active: "0", size: "1.2GB", reclaimable: "1.2GB" },
  ],
};

const symfonyInfo: Record<string, unknown> = {
  commands: [
    ["about", "Affiche des informations sur le projet"],
    ["cache:clear", "Vide le cache"],
    ["cache:warmup", "Préchauffe un cache vide"],
    ["debug:autowiring", "Liste les classes et interfaces utilisables pour l'autowiring"],
    ["debug:config", "Affiche la configuration courante d'une extension"],
    ["debug:container", "Affiche les services du conteneur"],
    ["debug:event-dispatcher", "Affiche les écouteurs configurés"],
    ["debug:messenger", "Liste les messages traités"],
    ["debug:router", "Affiche les routes courantes"],
    ["doctrine:migrations:diff", "Génère une migration en comparant la base au mapping"],
    ["doctrine:migrations:migrate", "Exécute les migrations"],
    ["doctrine:migrations:status", "Affiche l'état des migrations"],
    ["doctrine:schema:validate", "Valide les fichiers de mapping"],
    ["lint:container", "Vérifie les arguments injectés dans les services"],
    ["lint:twig", "Vérifie la syntaxe des templates Twig"],
    ["lint:yaml", "Vérifie la syntaxe des fichiers YAML"],
    ["make:controller", "Crée une classe de contrôleur"],
    ["make:entity", "Crée ou met à jour une entité Doctrine"],
    ["messenger:consume", "Consomme les messages"],
    ["messenger:failed:show", "Affiche les messages en échec"],
    ["messenger:stop-workers", "Arrête les workers après leur message courant"],
  ].map(([name, description]) => ({ name, description })),
  routes: [
    { name: "accueil", path: "/", methods: ["GET"], controller: "App\\Controller\\AccueilController::index", requirements: [] },
    { name: "catalogue_liste", path: "/catalogue", methods: ["GET"], controller: "App\\Controller\\CatalogueController::liste", requirements: [] },
    { name: "catalogue_produit", path: "/catalogue/{slug}", methods: ["GET"], controller: "App\\Controller\\CatalogueController::produit", requirements: { slug: "[a-z0-9-]+" } },
    { name: "panier_ajouter", path: "/panier/ajouter/{id}", methods: ["POST"], controller: "App\\Controller\\PanierController::ajouter", requirements: { id: "\\d+" } },
    { name: "panier_vider", path: "/panier", methods: ["DELETE"], controller: "App\\Controller\\PanierController::vider", requirements: [] },
    { name: "api_produits", path: "/api/produits", methods: ["GET", "POST"], controller: "App\\Controller\\Api\\ProduitController", requirements: [] },
    { name: "api_produit_maj", path: "/api/produits/{id}", methods: ["PATCH"], controller: "App\\Controller\\Api\\ProduitController::maj", requirements: { id: "\\d+" } },
    { name: "_profiler", path: "/_profiler/{token}", methods: ["ANY"], controller: "web_profiler.controller.profiler::panelAction", requirements: [] },
  ],
  migrations: " ---------------------- ------------------------------\n  Configuration\n ---------------------- ------------------------------\n  Storage               doctrine_migration_versions\n  Migrations namespace  DoctrineMigrations\n ---------------------- ------------------------------\n  Versions\n ---------------------- ------------------------------\n  Current               DoctrineMigrations\\Version20261201093000\n  Latest                DoctrineMigrations\\Version20261205141500\n  Executed              14\n  Available             15\n  New                   1\n ---------------------- ------------------------------",
  php: { version: "8.3.14", binary: "/usr/local/bin/php (conteneur php)", extensions: ["Core", "ctype", "curl", "date", "dom", "intl", "json", "mbstring", "opcache", "pdo_pgsql", "redis", "sodium", "xml", "zip"], missing_extensions: ["apcu"], ini: "memory_limit = 512M\nmax_execution_time = 30\nupload_max_filesize = 20M\nopcache.enable = 1\ndate.timezone = Europe/Paris" },
};

function overview(): Overview {
  return {
    version: "0.1.1-demo",
    projects: configs.length,
    running_projects: [...running],
    containers_running: 3,
    containers_unhealthy: 1,
    containers_exited: 1,
    docker: { cli_installed: true, cli_version: "27.3.1", daemon_running: true, server_version: "27.3.1", compose_version: "2.29.7", desktop_installed: true, context: "desktop-linux" },
    wsl,
    system: system(),
    listening_ports: 23,
    recent_commands: [
      { run_id: "r1", project: "boutique", command: "docker compose up -d", environment: "windows", exit_code: 0, duration_ms: 8400, at: ago(4) },
      { run_id: "r2", project: "boutique", command: "bin/console doctrine:migrations:migrate", environment: "docker", exit_code: 0, duration_ms: 2100, at: ago(6) },
      { run_id: "r3", project: "api-catalogue", command: "vendor/bin/phpstan analyse", environment: "wsl", exit_code: 1, duration_ms: 31000, at: ago(41) },
      { run_id: "r4", project: "front-vitrine", command: "npm run build", environment: "windows", exit_code: 0, duration_ms: 14800, at: ago(130) },
      { run_id: "r5", command: "git fetch --all", environment: "windows", exit_code: 0, duration_ms: 1300, at: ago(180) },
    ],
    notifications: notifications.filter((n) => !n.read),
    workday_active: workday,
  };
}

function lifecycle(slug: string, action: string): LifecycleReport {
  const steps =
    action === "start"
      ? [
          { step: "docker compose up", status: "ok", message: "3 services démarrés", duration_ms: 8200 },
          { step: "composer install", status: "ok", message: "à jour", duration_ms: 1900 },
          { step: "symfony server:start", status: "ok", message: "https://127.0.0.1:8000", duration_ms: 1200 },
          { step: "messenger:consume async", status: "ok", message: "worker lancé", duration_ms: 300 },
        ]
      : [
          { step: "messenger:stop-workers", status: "ok", message: "", duration_ms: 400 },
          { step: "docker compose stop", status: "ok", message: "3 services arrêtés", duration_ms: 3100 },
        ];
  return { project: slug, action, dry_run: false, success: true, steps };
}

const settings: Record<string, unknown> = { active_project: "boutique" };

type Handler = (a: Record<string, unknown>) => unknown | Promise<unknown>;

const handlers: Record<string, Handler> = {
  overview,
  list_projects: () => items(),
  get_setting: (a) => settings[String(a.key)] ?? null,
  set_setting: (a) => {
    settings[String(a.key)] = a.value;
    return null;
  },
  notifications: (a) => (a.unreadOnly ? notifications.filter((n) => !n.read) : notifications),
  mark_notifications_read: () => {
    notifications = notifications.map((n) => ({ ...n, read: true }));
    return null;
  },
  workflows: () => ({ workflows: [{ name: "Préparer une release", file: "release.toml" }], actions: [], dir: "C:\\Users\\demo\\.devpilot\\workflows" }),
  workday_status: () => (workday ? { profile: "défaut", started_at: ago(140), projects: ["boutique"] } : null),
  workday_profiles: () => [{ name: "défaut", projects: ["boutique", "front-vitrine"], check_prerequisites: true, start_docker_desktop: true, start_projects: true, git_status: true, open_ide: true, open_browser: false, stop_docker_services: true }],
  workday_start: async () => {
    await wait(900);
    workday = true;
    return { report: { run_id: "w1", workflow: "Ma journée", dry_run: false, success: true, duration_ms: 12000, steps: [{ id: "docker", name: "Docker Desktop", status: "ok", attempts: 1, duration_ms: 3000 }, { id: "projects", name: "Projets du profil", status: "ok", attempts: 1, duration_ms: 9000 }] } };
  },
  workday_stop: async () => {
    await wait(700);
    workday = false;
    return { report: { run_id: "w2", workflow: "Fin de journée", dry_run: false, success: true, duration_ms: 4000, steps: [{ id: "stop", name: "Arrêt des projets", status: "ok", attempts: 1, duration_ms: 4000 }] } };
  },
  start_project: async (a) => {
    await wait(1200);
    running.add(String(a.slug));
    return lifecycle(String(a.slug), "start");
  },
  stop_project: async (a) => {
    await wait(800);
    running.delete(String(a.slug));
    return lifecycle(String(a.slug), "stop");
  },
  restart_project: async (a) => [lifecycle(String(a.slug), "stop"), lifecycle(String(a.slug), "start")],
  open_project: () => "Visual Studio Code",
  open_url: () => null,
  report_daily: () => ({ markdown: "# Rapport du jour\n\n- Boutique : migrations appliquées\n- API Catalogue : correction phpstan en cours\n" }),
  system_snapshot: system,
  system_processes: () => [
    { pid: 4120, name: "php.exe", cpu_percent: 6.2, memory: 310 * 1024 ** 2 },
    { pid: 812, name: "node.exe", cpu_percent: 3.1, memory: 540 * 1024 ** 2 },
    { pid: 9921, name: "Docker Desktop.exe", cpu_percent: 1.4, memory: 890 * 1024 ** 2 },
  ],
  wsl_status: () => wsl,
  ports: () => [
    { port: { protocol: "TCP", local_address: "127.0.0.1", port: 8000, state: "LISTEN", pid: 4120, process: "php.exe", environment: "windows" }, projects: ["boutique"] },
    { port: { protocol: "TCP", local_address: "0.0.0.0", port: 5432, state: "LISTEN", pid: 9921, process: "com.docker.backend.exe", environment: "windows" }, projects: ["boutique"] },
    { port: { protocol: "TCP", local_address: "127.0.0.1", port: 5173, state: "LISTEN", pid: 812, process: "node.exe", environment: "windows" }, projects: ["front-vitrine"] },
  ],
  docker_status: () => overview().docker,
  docker_list: (a) => dockerLists[a.kind as string] ?? [],
  docker_logs: () => "2026-12-08T08:33:20Z boutique-mailer-1 | [smtpd] démarrage sur :1025\n2026-12-08T08:33:21Z boutique-mailer-1 | [http] interface web sur :8025\n2026-12-08T08:33:22Z boutique-mailer-1 | healthcheck : délai dépassé (5 s)",
  docker_container_action: () => null,
  symfony_info: (a) => symfonyInfo[a.what as string] ?? "",
  symfony_console: async (a) => {
    await wait(500);
    const args = (a.args as string[]).join(" ");
    return { code: 0, command: `bin/console ${args}`, duration_ms: 640, stderr: "", stdout: args.startsWith("cache") ? " // Clearing the cache for the dev environment with debug true\n\n [OK] Cache for the \"dev\" environment (debug=true) was successfully cleared." : `[OK] ${args} : terminé (sortie fictive du mode démo).` };
  },
  composer_run: async (a) => {
    await wait(500);
    return { code: 0, command: `composer ${a.sub}`, duration_ms: 1800, stderr: "", stdout: a.sub === "audit" ? "No security vulnerability advisories found." : `composer ${a.sub} : terminé (sortie fictive du mode démo).` };
  },
  quality: async (a) => {
    await wait(900);
    if (a.tests) return [{ tool: "phpunit", success: true, duration_ms: 12400, output: "OK (148 tests, 412 assertions)" }];
    return ((a.tools as string[] | null) ?? ["phpstan", "php-cs-fixer"]).map((t) => (t === "phpstan" ? { tool: t, success: false, duration_ms: 31000, output: " ------ -----------------------------------------\n  Line   src/Panier/Calcul.php\n ------ -----------------------------------------\n  42     Method total() should return float but returns int|null.\n ------ -----------------------------------------\n\n [ERROR] Found 1 error" } : { tool: t, success: true, duration_ms: 3200, output: "Aucun fichier à corriger." }));
  },
  docker_inspect: (a) => ({ Id: a.id, Config: { Image: containers.find((c) => c.id === a.id)?.image }, State: { Status: "running" } }),
  app_info: () => ({ version: "0.1.1-demo", config_dir: "C:\\Users\\demo\\.devpilot", data_dir: "C:\\Users\\demo\\.devpilot\\data", portable: false }),
  detect_ides: () => [{ id: "vscode", name: "Visual Studio Code", path: "code" }, { id: "phpstorm", name: "PhpStorm", path: "phpstorm64.exe" }],
  desktop_settings: () => desktop,
  set_autostart: (a) => void (desktop = { ...desktop, autostart: !!a.enabled }),
  set_global_shortcut: (a) => void (desktop = { ...desktop, shortcut: String(a.shortcut) }),
  forge_notif_settings: () => forgeNotif,
  save_forge_notif_settings: (a) => void (forgeNotif = a.settings as typeof forgeNotif),
  poll_forges: () => [],
  reset_settings: () => null,
  gitlab_accounts: () => [],
  github_accounts: () => [{ url: "github.com", username: "dev-demo", is_default: true, token_stored: true, valid: true }],
  project_forge: () => null,
  git_overview: () => gitOverview(),
  git_query: (a) => {
    if (a.what === "branches") return [{ name: "main", current: false, remote: false }, { name: "feature/42-panier", current: true, remote: false }];
    if (a.what === "status") return gitOverview().find((g) => g.project === a.slug)?.status;
    return [];
  },
  get_project: (a) => ({ config: configs.find((c) => c.project.slug === a.slug), toml: "" }),
  git_action: async () => {
    await wait(400);
    return "ok";
  },
  db_connections: () => [
    { connection: { name: "boutique", kind: "postgres", host: "127.0.0.1", port: 5432, database: "app", user: "app", read_only: false, environment: "docker", project: "boutique" }, local: true },
    { connection: { name: "outils-sqlite", kind: "sqlite", host: "", port: 0, database: "", user: "", path: "C:\\dev\\outils-internes\\var\\data.db", read_only: false, environment: "local" }, local: true },
    { connection: { name: "recette", kind: "mysql", host: "db-recette.exemple.test", port: 3306, database: "catalogue", user: "lecture", read_only: true, environment: "recette" }, local: false },
  ],
  db_suggestions: () => [{ name: "front-redis", kind: "mysql", host: "127.0.0.1", port: 3307, container: "vitrine-db-1" }],
  db_action: async (a) => {
    await wait(150);
    switch (a.action) {
      case "test":
        return "PostgreSQL 16.4 (démo)";
      case "databases":
        return ["app", "app_test"];
      case "tables":
        return ["commande", "commande_ligne", "doctrine_migration_versions", "messenger_messages", "produit", "users"];
      case "columns":
        return [
          { name: "id", data_type: "integer", nullable: false, key: "PRI" },
          { name: "email", data_type: "varchar(180)", nullable: false, key: "UNI" },
          { name: "nom", data_type: "varchar(120)", nullable: true, key: "" },
          { name: "cree_le", data_type: "timestamp", nullable: false, key: "", default: "now()" },
        ];
      case "browse":
      case "query":
        return {
          columns: ["id", "email", "nom", "cree_le"],
          rows: [
            [1, "alice@exemple.test", "Alice Démo", "2026-11-02 09:14:00"],
            [2, "bruno@exemple.test", "Bruno Démo", "2026-11-05 17:40:12"],
            [3, "chloe@exemple.test", null, "2026-11-21 08:03:55"],
          ],
          truncated: false,
          duration_ms: 4,
        };
      case "history":
        return [{ connection: "boutique", sql: "SELECT * FROM users LIMIT 10", at: ago(30), ms: 3 }];
      case "backups":
        return [{ file: "boutique-20261207-1830.sql", size: 48_213, modified: ago(60 * 14) }];
      case "dump":
        return "copie écrite (démo)";
      default:
        return null;
    }
  },
  api_secret_get: () => null,
  api_secret_set: () => null,
  http_send: async () => {
    await wait(350);
    const body = JSON.stringify({ items: [{ id: 1, nom: "Produit démo", prix: 19.9 }], total: 1 });
    return { status: 200, status_text: "OK", headers: [["content-type", "application/json"], ["x-debug-token", "a1b2c3"]], body, size: body.length, duration_ms: 87, truncated: false };
  },
};

function gitOverview() {
  return configs.map((c, i) => ({
    project: c.project.slug,
    status: {
      is_repo: true,
      branch: i === 0 ? "feature/42-panier" : "main",
      upstream: "origin/main",
      default_branch: "main",
      ahead: i === 0 ? 2 : 0,
      behind: i === 1 ? 3 : 0,
      staged: i === 0 ? 1 : 0,
      modified: i === 0 ? 3 : 0,
      untracked: i === 0 ? 1 : 0,
      conflicts: 0,
      stashes: i === 0 ? 1 : 0,
      clean: i !== 0,
      remote: { host: "gitlab.exemple.test", path: `equipe/${c.project.slug}` },
      files:
        i === 0
          ? [
              { path: "src/Controller/PanierController.php", code: "M." },
              { path: "src/Entity/Panier.php", code: ".M" },
              { path: "templates/panier/recap.html.twig", code: ".M" },
              { path: "config/services.yaml", code: ".D" },
              { path: "src/Service/RecapPanier.php", code: "??" },
            ]
          : [],
      last_commit: { hash: "3f2a9c1", author: "Démo", date: ago(90 + i * 300), subject: i === 0 ? "Ajoute le récapitulatif du panier" : "Met à jour les dépendances" },
    },
  }));
}

export async function demoCall<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  await wait(120);
  const h = handlers[cmd];
  if (!h) throw new ApiError({ message: `« ${cmd} » n'est pas simulé en mode démo.`, hint: "Lancez l'application de bureau pour des données réelles.", exit_code: 1 });
  return (await h(args)) as T;
}

let seeded = false;

/** Quelques lignes de journal fictives (une seule fois par chargement). */
export function demoEvents(): DevEvent[] {
  if (seeded) return [];
  seeded = true;
  const t = (s: number) => new Date(Date.now() - s * 1000).toISOString();
  const ev = (s: number, source: string, kind: DevEvent["kind"]): DevEvent => ({ run_id: "demo", at: t(s), source, kind });
  return [
    ev(240, "boutique", { type: "step_started", step: "docker compose up" }),
    ev(238, "boutique", { type: "stdout", line: " Container boutique-database-1  Started" }),
    ev(236, "boutique", { type: "stdout", line: " Container boutique-php-1  Started" }),
    ev(235, "boutique", { type: "stderr", line: " Container boutique-mailer-1  Error: healthcheck failed" }),
    ev(234, "boutique", { type: "step_finished", step: "docker compose up", status: "ok", message: "3 services" }),
    ev(230, "boutique", { type: "step_started", step: "composer install" }),
    ev(228, "boutique", { type: "stdout", line: "Nothing to install, update or remove" }),
    ev(227, "boutique", { type: "warning", message: "composer.lock n'est pas à jour avec composer.json" }),
    ev(226, "boutique", { type: "step_finished", step: "composer install", status: "ok" }),
    ev(120, "api-catalogue", { type: "step_started", step: "phpstan" }),
    ev(90, "api-catalogue", { type: "stdout", line: " [ERROR] Found 2 errors" }),
    ev(89, "api-catalogue", { type: "step_finished", step: "phpstan", status: "error", message: "code 1" }),
    ev(30, "workday", { type: "info", message: "Journée démarrée (profil « défaut »)" }),
    ev(5, "boutique", { type: "exited", code: 0, duration_ms: 8400 }),
  ];
}
