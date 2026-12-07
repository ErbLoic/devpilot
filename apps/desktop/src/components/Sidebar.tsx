import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Boxes,
  Container,
  Database,
  FolderGit2,
  GitBranch,
  LayoutDashboard,
  Network,
  ScrollText,
  Settings,
  SquareTerminal,
  Sun,
  Wrench,
} from "lucide-react";
import { Dot } from "@/components/ui";
import { call, inTauri } from "@/lib/api";
import { useApp, type Page } from "@/lib/store";
import type { Overview } from "@/lib/types";
import { cn } from "@/lib/utils";

type NavItem = { id: Page; label: string; icon: typeof Boxes; shortcut?: string };

/** Menu regroupé par usage : le quotidien d'abord, les outils ensuite. */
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
  const { page, setPage } = useApp();
  const { data } = useQuery<Overview>({ queryKey: ["overview"], queryFn: () => call("overview"), enabled: inTauri });
  const docker = data?.docker;
  const wslRunning = data?.wsl.distributions.filter((d) => d.state.toLowerCase() === "running").length ?? 0;

  return (
    <aside className="flex w-[212px] shrink-0 flex-col border-r bg-sidebar">
      <div className="flex h-12 items-center gap-2 px-4">
        <div className="flex size-6 items-center justify-center rounded-md bg-accent text-[12px] font-bold text-accent-foreground">D</div>
        <span className="font-semibold tracking-tight">DevPilot</span>
      </div>
      <nav className="flex-1 overflow-auto px-2 py-1" aria-label="Navigation principale">
        {NAV.map((group, gi) => (
          <div key={gi} className="mb-3 space-y-0.5">
            {group.title && <div className="px-2.5 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70">{group.title}</div>}
            {group.items.map((n) => (
          <button
            key={n.id}
            onClick={() => setPage(n.id)}
            title={n.shortcut ? `${n.label} (${n.shortcut})` : n.label}
            className={cn(
              "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors",
              page === n.id ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
          >
            <n.icon className={cn("size-4", page === n.id && "text-accent")} />
            {n.label}
          </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="space-y-1.5 border-t px-4 py-3 text-[12px] text-muted-foreground">
        <button className="flex w-full items-center gap-2 hover:text-foreground" onClick={() => setPage("docker")} title={docker?.error ?? undefined}>
          <Dot tone={!docker ? "neutral" : docker.daemon_running ? "success" : docker.cli_installed ? "danger" : "neutral"} />
          Docker {docker ? (docker.daemon_running ? "actif" : docker.cli_installed ? "arrêté" : "absent") : "…"}
        </button>
        <button className="flex w-full items-center gap-2 hover:text-foreground" onClick={() => setPage("system")}>
          <Dot tone={!data ? "neutral" : !data.wsl.installed ? "neutral" : wslRunning > 0 ? "success" : "warning"} />
          WSL {data ? (data.wsl.installed ? `${wslRunning}/${data.wsl.distributions.length} active(s)` : "absent") : "…"}
        </button>
        <div className="flex items-center justify-between pt-1">
          <span>v{data?.version ?? "…"}</span>
          <button onClick={() => setPage("settings")} className={cn("rounded p-1 hover:bg-muted hover:text-foreground", page === "settings" && "text-accent")} title="Paramètres (Ctrl+,)" aria-label="Paramètres">
            <Settings className="size-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}
