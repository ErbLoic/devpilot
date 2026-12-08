import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Boxes,
  Check,
  ChevronsUpDown,
  Container,
  Database,
  FolderGit2,
  GitBranch,
  LayoutDashboard,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Settings,
  SquareTerminal,
  Sun,
  SunMedium,
  Wrench,
} from "lucide-react";
import { useCallback, useState } from "react";
import { useProjects } from "@/components/Topbar";
import { Avatar, Dot, MenuItem, Popover, useDismiss } from "@/components/ui";
import { call, inTauri } from "@/lib/api";
import { useApp, type Page } from "@/lib/store";
import type { Overview } from "@/lib/types";
import { cn } from "@/lib/utils";

type NavItem = { id: Page; label: string; icon: typeof Boxes; shortcut?: string };

/** Menu regroupé par usage : le quotidien d'abord, les outils ensuite. Les libellés servent aux tests E2E. */
const NAV: { title?: string; items: NavItem[] }[] = [
  {
    items: [
      { id: "overview", label: "Vue d'ensemble", icon: LayoutDashboard, shortcut: "Ctrl+1" },
      { id: "workflows", label: "Ma journée", icon: Sun },
      { id: "projects", label: "Projets", icon: FolderGit2, shortcut: "Ctrl+2" },
    ],
  },
  {
    title: "Développement",
    items: [
      { id: "git", label: "Git", icon: GitBranch, shortcut: "Ctrl+5" },
      { id: "docker", label: "Docker", icon: Container, shortcut: "Ctrl+3" },
      { id: "symfony", label: "Symfony", icon: Boxes, shortcut: "Ctrl+4" },
      { id: "databases", label: "Bases de données", icon: Database, shortcut: "Ctrl+6" },
      { id: "terminal", label: "Terminal", icon: SquareTerminal, shortcut: "Ctrl+9" },
    ],
  },
  {
    title: "Outils",
    items: [
      { id: "api", label: "Client API", icon: Network, shortcut: "Ctrl+7" },
      { id: "devtools", label: "Outils", icon: Wrench },
      { id: "logs", label: "Journaux", icon: ScrollText, shortcut: "Ctrl+8" },
      { id: "system", label: "Système", icon: Activity },
    ],
  },
];

export function Sidebar() {
  const { page, setPage, sidebarCollapsed: mini, toggleSidebar, theme, setTheme } = useApp();
  const { data } = useQuery<Overview>({ queryKey: ["overview"], queryFn: () => call("overview"), enabled: inTauri });
  const docker = data?.docker;
  const wslRunning = data?.wsl.distributions.filter((d) => d.state.toLowerCase() === "running").length ?? 0;
  const dockerTone = !docker ? "neutral" : docker.daemon_running ? "success" : docker.cli_installed ? "danger" : "neutral";
  const wslTone = !data || !data.wsl.installed ? "neutral" : wslRunning > 0 ? "success" : "warning";
  const dark = theme === "dark" || (theme === "system" && document.documentElement.classList.contains("dark"));

  const switchTheme = () => {
    const next = dark ? "light" : "dark";
    setTheme(next);
    call("set_setting", { key: "theme", value: next }).catch(() => {});
  };

  return (
    <aside className={cn("flex shrink-0 flex-col border-r bg-sidebar transition-[width] duration-200", mini ? "w-[60px]" : "w-[236px]")}>
      <div className={cn("flex h-12 shrink-0 items-center gap-2.5", mini ? "justify-center px-2" : "pl-4 pr-2.5")}>
        <Logo />
        {!mini && <span className="font-display text-[14px] font-semibold tracking-tight">DevPilot</span>}
        {!mini && (
          <button onClick={toggleSidebar} className="ml-auto rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" title="Réduire le menu" aria-label="Réduire le menu">
            <PanelLeftClose className="size-4" />
          </button>
        )}
      </div>

      <ProjectSwitcher mini={mini} />

      <nav className={cn("flex-1 overflow-y-auto overflow-x-hidden py-2", mini ? "px-2" : "px-2.5")} aria-label="Navigation principale">
        {NAV.map((group, gi) => (
          <div key={gi} className="mb-3 space-y-px">
            {group.title &&
              (mini ? (
                <div className="mx-2 mb-2 mt-1 h-px bg-border" />
              ) : (
                <div className="px-2.5 pb-1.5 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/60">{group.title}</div>
              ))}
            {group.items.map((n) => {
              const active = page === n.id;
              return (
                <button
                  key={n.id}
                  onClick={() => setPage(n.id)}
                  title={n.shortcut ? `${n.label} (${n.shortcut})` : n.label}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "group relative flex w-full items-center gap-2.5 rounded-md py-1.5 text-left text-[13px] transition-colors",
                    mini ? "justify-center px-0 py-2" : "px-2.5",
                    active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                >
                  {active && <span className={cn("absolute top-1.5 h-[calc(100%-12px)] w-[3px] rounded-r-full bg-accent", mini ? "-left-2" : "-left-2.5")} aria-hidden />}
                  <n.icon className={cn("size-4 shrink-0 transition-colors", active ? "text-accent" : "text-muted-foreground/80 group-hover:text-foreground")} />
                  <span className={mini ? "sr-only" : "truncate"}>{n.label}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className={cn("shrink-0 border-t py-2.5 text-[12px] text-muted-foreground", mini ? "px-2" : "px-2.5")}>
        <div className={cn("mb-1.5 flex gap-1", mini && "flex-col items-center")}>
          <StatusPill mini={mini} tone={dockerTone} label="Docker" value={docker ? (docker.daemon_running ? "actif" : docker.cli_installed ? "arrêté" : "absent") : "…"} title={docker?.error ?? undefined} onClick={() => setPage("docker")} />
          <StatusPill mini={mini} tone={wslTone} label="WSL" value={data ? (data.wsl.installed ? `${wslRunning}/${data.wsl.distributions.length}` : "absent") : "…"} onClick={() => setPage("system")} />
        </div>
        <div className={cn("flex items-center", mini ? "flex-col gap-1" : "justify-between pl-2")}>
          {!mini && <span className="tabular-nums text-muted-foreground/70">v{data?.version ?? "…"}</span>}
          <div className={cn("flex items-center gap-0.5", mini && "flex-col")}>
            <IconButton label={dark ? "Passer au thème clair" : "Passer au thème sombre"} onClick={switchTheme}>
              {dark ? <SunMedium /> : <Moon />}
            </IconButton>
            <IconButton label="Paramètres (Ctrl+,)" ariaLabel="Paramètres" active={page === "settings"} onClick={() => setPage("settings")}>
              <Settings />
            </IconButton>
            {mini && (
              <IconButton label="Agrandir le menu" onClick={toggleSidebar}>
                <PanelLeftOpen />
              </IconButton>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}

function Logo() {
  return (
    <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent shadow-glow">
      <svg viewBox="0 0 24 24" className="size-4 text-accent-foreground" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M6 18 18 6" />
        <path d="M9 6h9v9" />
      </svg>
    </div>
  );
}

function IconButton({ label, ariaLabel, onClick, active, children }: { label: string; ariaLabel?: string; onClick: () => void; active?: boolean; children: React.ReactNode }) {
  return (
    <button onClick={onClick} title={label} aria-label={ariaLabel ?? label} className={cn("rounded-md p-1.5 transition-colors hover:bg-muted hover:text-foreground [&_svg]:size-4", active && "text-accent")}>
      {children}
    </button>
  );
}

function StatusPill({ mini, tone, label, value, title, onClick }: { mini: boolean; tone: "success" | "warning" | "danger" | "neutral"; label: string; value: string; title?: string; onClick: () => void }) {
  return (
    <button onClick={onClick} title={title ?? `${label} : ${value}`} className={cn("flex min-w-0 items-center gap-1.5 rounded-md transition-colors hover:bg-muted hover:text-foreground", mini ? "p-2" : "flex-1 px-2 py-1.5")}>
      <Dot tone={tone} />
      {mini ? (
        <span className="sr-only">{`${label} ${value}`}</span>
      ) : (
        <span className="truncate">
          {label} <span className="text-foreground/80">{value}</span>
        </span>
      )}
    </button>
  );
}

/** Choix du projet actif : il pilote la barre du haut, Git, Symfony, le terminal… */
function ProjectSwitcher({ mini }: { mini: boolean }) {
  const { activeProject, setActiveProject, setPage } = useApp();
  const { data: projects } = useProjects();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const current = projects?.find((p) => p.slug === activeProject);

  const choose = (slug: string | null) => {
    setActiveProject(slug);
    setOpen(false);
    call("set_setting", { key: "active_project", value: slug }).catch(() => {});
  };

  return (
    <div ref={ref} className={cn("relative shrink-0 pb-1", mini ? "px-2" : "px-2.5")}>
      <button
        onClick={() => setOpen(!open)}
        aria-label="Projet actif"
        aria-expanded={open}
        title={current ? `Projet actif : ${current.config.project.name}` : "Choisir le projet actif"}
        className={cn("flex w-full items-center gap-2.5 rounded-lg border bg-card text-left shadow-card transition-colors hover:border-input", mini ? "justify-center p-1.5" : "px-2 py-1.5")}
      >
        {current ? (
          <Avatar name={current.config.project.name} color={current.config.project.color} />
        ) : (
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-dashed text-muted-foreground">
            <FolderGit2 className="size-3.5" />
          </span>
        )}
        {!mini && (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium leading-snug">{current ? current.config.project.name : "Aucun projet actif"}</span>
              <span className="flex items-center gap-1.5 text-[11px] leading-snug text-muted-foreground">
                {current ? (
                  <>
                    <Dot tone={current.running ? "success" : "neutral"} />
                    {current.running ? "Démarré" : "Arrêté"} · {current.config.project.environment === "wsl" ? "WSL" : "Windows"}
                  </>
                ) : (
                  "Choisir un projet"
                )}
              </span>
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
          </>
        )}
      </button>
      {open && (
        <Popover role="menu" className={cn("top-full mt-1 max-h-[60vh] overflow-y-auto", mini ? "left-2 w-64" : "inset-x-2.5")}>
          <div className="px-2.5 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">Projet actif</div>
          {projects?.map((p) => (
            <MenuItem key={p.slug} onClick={() => choose(p.slug)}>
              <Avatar name={p.config.project.name} color={p.config.project.color} size="sm" />
              <span className="min-w-0 flex-1 truncate">{p.config.project.name}</span>
              {p.running && <Dot tone="success" />}
              {p.slug === activeProject && <Check className="!text-accent" />}
            </MenuItem>
          ))}
          {!projects?.length && <div className="px-2.5 py-2 text-muted-foreground">Aucun projet configuré.</div>}
          <div className="mx-1 my-1 h-px bg-border" />
          {activeProject && <MenuItem onClick={() => choose(null)}>Aucun projet actif</MenuItem>}
          <MenuItem
            icon={<FolderGit2 />}
            onClick={() => {
              setOpen(false);
              setPage("projects");
            }}
          >
            Gérer les projets
          </MenuItem>
        </Popover>
      )}
    </div>
  );
}
