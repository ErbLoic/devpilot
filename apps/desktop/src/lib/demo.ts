// Données fictives du mode démo (`npm run dev` puis http://localhost:1420/?demo).
// Sert uniquement à travailler l'interface sans le moteur : jamais embarqué en production.
import { ApiError } from "./api";
import type { Container, LifecycleReport, Notification, Overview, ProjectConfig, ProjectItem, SystemSnapshot, WslStatus } from "./types";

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
  docker_list: (a) => (a.kind === "containers" ? containers : []),
  app_info: () => ({ version: "0.1.1-demo", config_dir: "C:\\Users\\demo\\.devpilot", data_dir: "C:\\Users\\demo\\.devpilot\\data", portable: false }),
  detect_ides: () => [{ id: "vscode", name: "Visual Studio Code", path: "code" }, { id: "phpstorm", name: "PhpStorm", path: "phpstorm64.exe" }],
  desktop_settings: () => ({ autostart: false, shortcut: "Ctrl+Alt+D", default_shortcut: "Ctrl+Alt+D" }),
  forge_notif_settings: () => ({ pipelines: true, reviews: true, mentions: true, interval_minutes: 5 }),
  gitlab_accounts: () => [],
  github_accounts: () => [],
  project_forge: () => null,
  git_overview: () => gitOverview(),
  git_query: (a) => {
    if (a.what === "branches") return [{ name: "main", current: false, remote: false }, { name: "feature/42-panier", current: true, remote: false }];
    if (a.what === "status") return gitOverview().find((g) => g.project === a.slug)?.status;
    return [];
  },
  get_project: (a) => ({ config: configs.find((c) => c.project.slug === a.slug), toml: "" }),
};

function gitOverview() {
  return configs.map((c, i) => ({
      project: c.project.slug,
      status: { is_repo: true, branch: i === 0 ? "feature/42-panier" : "main", upstream: "origin/main", default_branch: "main", ahead: i === 0 ? 2 : 0, behind: i === 1 ? 3 : 0, staged: 0, modified: i === 0 ? 4 : 0, untracked: i === 0 ? 1 : 0, conflicts: 0, stashes: 0, clean: i !== 0, files: [], last_commit: { hash: "3f2a9c1", author: "Démo", date: ago(90 + i * 300), subject: "Ajoute le récapitulatif du panier" } },
  }));
}

export async function demoCall<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  await wait(120);
  const h = handlers[cmd];
  if (!h) throw new ApiError({ message: `« ${cmd} » n'est pas simulé en mode démo.`, hint: "Lancez l'application de bureau pour des données réelles.", exit_code: 1 });
  return (await h(args)) as T;
}
