// Types miroirs des structures Rust sérialisées par le moteur.

export interface ErrorReport {
  message: string;
  hint?: string | null;
  exit_code: number;
  details?: string | null;
}

export interface ProjectConfig {
  schema_version: number;
  project: {
    name: string;
    slug: string;
    description: string;
    path: string;
    environment: "windows" | "wsl";
    distribution?: string;
    url?: string;
    ide?: string;
    icon?: string;
    color?: string;
    php_version?: string;
    node_version?: string;
    ports: number[];
    tags: string[];
    links: { label: string; url: string }[];
  };
  docker: { enabled: boolean; context?: string; compose_files: string[]; profiles: string[]; services: string[] };
  symfony: { enabled: boolean; execution: string; service?: string; console: string; use_symfony_server: boolean; server_console?: boolean };
  frontend: { enabled: boolean; execution: string; package_manager: string; script?: string };
  messenger: { enabled: boolean; transports: string[] };
  health: { urls: string[]; tcp: string[]; timeout_seconds: number };
  quality: { tools: string[] };
  git: { branch_template: string; default_branch_type: string; gitlab_instance?: string; gitlab_project?: string };
}

export interface ProjectItem {
  slug: string;
  archived: boolean;
  running: boolean;
  updated_at: string;
  config: ProjectConfig;
}

export interface DockerStatus {
  cli_installed: boolean;
  cli_version?: string;
  daemon_running: boolean;
  server_version?: string;
  server_os?: string;
  compose_version?: string;
  context?: string;
  desktop_installed: boolean;
  error?: string;
}

export interface WslDistro {
  name: string;
  state: string;
  version: number;
  is_default: boolean;
}

export interface WslStatus {
  installed: boolean;
  distributions: WslDistro[];
  default?: string;
  error?: string;
}

export interface SystemSnapshot {
  hostname?: string;
  os?: string;
  cpu_percent: number;
  cpu_count: number;
  memory_total: number;
  memory_used: number;
  uptime_secs: number;
  disks: { mount: string; total: number; available: number }[];
  networks: { name: string; received: number; transmitted: number }[];
}

export interface HistoryEntry {
  run_id: string;
  project?: string;
  command: string;
  environment: string;
  exit_code?: number | null;
  duration_ms: number;
  at: string;
}

export interface Notification {
  id: number;
  level: string;
  source: string;
  title: string;
  body: string;
  url?: string;
  at: string;
  read: boolean;
}

export interface Overview {
  version: string;
  projects: number;
  running_projects: string[];
  containers_running?: number | null;
  containers_unhealthy?: number | null;
  containers_exited?: number | null;
  docker: DockerStatus;
  wsl: WslStatus;
  system: SystemSnapshot;
  listening_ports: number;
  recent_commands: HistoryEntry[];
  notifications: Notification[];
  workday_active: boolean;
}

export interface QuickFix {
  label: string;
  /** retry | skip | open_url | run */
  action: string;
  arg?: string;
}

export interface StepLog {
  step: string;
  status: string;
  message: string;
  output?: string;
  duration_ms?: number;
  hint?: string;
  fixes?: QuickFix[];
}

export interface LifecycleReport {
  project: string;
  action: string;
  dry_run: boolean;
  success: boolean;
  steps: StepLog[];
}

export interface Check {
  id: string;
  title: string;
  status: "ok" | "warning" | "error" | "not_applicable";
  message: string;
  cause?: string;
  solution?: string;
  fix?: string;
}

export interface DoctorReport {
  project: string;
  environment: string;
  checks: Check[];
  errors: number;
  warnings: number;
}

export interface Container {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  health?: string;
  ports: string;
  networks: string;
  running_for: string;
  compose_project?: string;
  compose_service?: string;
}

export interface DevEvent {
  run_id: string;
  at: string;
  source: string;
  kind:
    | { type: "stdout"; line: string }
    | { type: "stderr"; line: string }
    | { type: "step_started"; step: string }
    | { type: "step_finished"; step: string; status: string; message?: string }
    | { type: "info"; message: string }
    | { type: "warning"; message: string }
    | { type: "exited"; code?: number | null; duration_ms: number };
}

export interface StepResult {
  id: string;
  name: string;
  status: "ok" | "failed" | "skipped" | "simulated" | "cancelled";
  message?: string;
  attempts: number;
  duration_ms: number;
}

export interface WorkflowReport {
  run_id: string;
  workflow: string;
  dry_run: boolean;
  success: boolean;
  duration_ms: number;
  steps: StepResult[];
}

export interface RepoStatus {
  is_repo: boolean;
  branch?: string;
  upstream?: string;
  default_branch?: string;
  ahead: number;
  behind: number;
  staged: number;
  modified: number;
  untracked: number;
  conflicts: number;
  stashes: number;
  clean: boolean;
  last_commit?: { hash: string; author: string; date: string; subject: string };
  remote_url?: string;
  remote?: { host: string; path: string };
  files: { path: string; code: string }[];
}
