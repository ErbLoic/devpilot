import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { Toaster, toast } from "sonner";
import { CommandPalette } from "./components/CommandPalette";
import { Sidebar } from "./components/Sidebar";
import { Topbar } from "./components/Topbar";
import { ConfirmHost } from "./lib/actions";
import { call, demoMode, errorMessage, inTauri, tauriRuntime } from "./lib/api";
import { useApp, type Page } from "./lib/store";
import type { DevEvent } from "./lib/types";
import { ApiClientPage } from "./pages/ApiClient";
import { DatabasesPage } from "./pages/Databases";
import { DevToolsPage } from "./pages/DevTools";
import { DockerPage } from "./pages/Docker";
import { GitPage } from "./pages/Git";
import { LogsPage } from "./pages/Logs";
import { OverviewPage } from "./pages/Overview";
import { ProjectsPage } from "./pages/Projects";
import { SettingsPage } from "./pages/Settings";
import { SymfonyPage } from "./pages/Symfony";
import { TerminalPage } from "./pages/Terminal";
import { SystemPage } from "./pages/System";
import { WorkflowsPage } from "./pages/Workflows";

function useThemeSync() {
  const { theme, accent, setTheme, setAccent, setActiveProject } = useApp();
  // Préférences persistées dans SQLite (partagées avec la CLI).
  useEffect(() => {
    if (!inTauri) return;
    call<string | null>("get_setting", { key: "theme" }).then((t) => t && setTheme(t as "dark" | "light" | "system")).catch(() => {});
    call<string | null>("get_setting", { key: "accent" }).then((a) => a && setAccent(a)).catch(() => {});
    call<string | null>("get_setting", { key: "active_project" }).then((p) => p && setActiveProject(p)).catch(() => {});
  }, [setTheme, setAccent, setActiveProject]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && mq.matches);
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.classList.toggle("light", !dark);
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    document.documentElement.style.setProperty("--accent", accent);
  }, [accent]);
}

function useEngineEvents() {
  const pushEvent = useApp((s) => s.pushEvent);
  const setPage = useApp((s) => s.setPage);
  const qc = useQueryClient();
  // Mode démo (développement uniquement) : quelques lignes de journal fictives.
  useEffect(() => {
    if (import.meta.env.DEV && demoMode) void import("./lib/demo").then((m) => m.demoEvents().forEach(pushEvent));
  }, [pushEvent]);
  useEffect(() => {
    if (!tauriRuntime) return;
    const un1 = listen<DevEvent>("devpilot://event", (e) => pushEvent(e.payload));
    const un2 = listen<string>("devpilot://tray", async (e) => {
      const start = e.payload === "workday_start";
      setPage("workflows");
      const id = toast.loading(start ? "Démarrage de la journée…" : "Fin de la journée…");
      try {
        await call(start ? "workday_start" : "workday_stop", { dryRun: false, profile: null, taskId: null });
        toast.success(start ? "Journée démarrée" : "Journée terminée", { id });
      } catch (err) {
        toast.error(errorMessage(err), { id });
      }
    });
    const un3 = listen<number>("devpilot://notifications", () => {
      qc.invalidateQueries({ queryKey: ["notifications"] });
      qc.invalidateQueries({ queryKey: ["overview"] });
    });
    return () => {
      un3.then((f) => f());
      un1.then((f) => f());
      un2.then((f) => f());
    };
  }, [pushEvent, setPage, qc]);
}

function useShortcuts() {
  const { setPaletteOpen, setPage } = useApp();
  useEffect(() => {
    const order: Page[] = ["overview", "projects", "docker", "symfony", "git", "databases", "api", "logs", "terminal"];
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && /^[1-9]$/.test(e.key)) {
        const p = order[Number(e.key) - 1];
        if (p) {
          e.preventDefault();
          setPage(p);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        setPage("settings");
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [setPaletteOpen, setPage]);
}

export default function App() {
  useThemeSync();
  useEngineEvents();
  useShortcuts();
  const page = useApp((s) => s.page);
  const theme = useApp((s) => s.theme);
  // Pré-chargement de l'état global (barre latérale, top bar).
  useQuery({ queryKey: ["overview"], queryFn: () => call("overview"), enabled: inTauri, refetchInterval: 30_000 });

  return (
    <div className="flex h-full overflow-hidden bg-background">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar />
        <TerminalPage visible={page === "terminal"} />
        <main className={page === "terminal" ? "hidden" : "app-glow min-h-0 flex-1 overflow-auto"} key={page}>
          <div className="animate-fade-in">
            {page === "overview" && <OverviewPage />}
            {page === "projects" && <ProjectsPage />}
            {page === "docker" && <DockerPage />}
            {page === "symfony" && <SymfonyPage />}
            {page === "git" && <GitPage />}
            {page === "logs" && <LogsPage />}
            {page === "workflows" && <WorkflowsPage />}
            {page === "system" && <SystemPage />}
            {page === "settings" && <SettingsPage />}
            {page === "databases" && <DatabasesPage />}
            {page === "api" && <ApiClientPage />}
            {page === "devtools" && <DevToolsPage />}
          </div>
        </main>
      </div>
      <CommandPalette />
      <ConfirmHost />
      <Toaster theme={theme === "light" ? "light" : "dark"} position="bottom-right" richColors closeButton offset={16} gap={8} />
    </div>
  );
}
