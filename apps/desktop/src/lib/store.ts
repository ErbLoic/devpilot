import { create } from "zustand";
import type { DevEvent } from "./types";

export type Page =
  | "overview"
  | "projects"
  | "docker"
  | "symfony"
  | "git"
  | "databases"
  | "api"
  | "logs"
  | "terminal"
  | "workflows"
  | "devtools"
  | "system"
  | "settings";

export interface LogLine {
  id: number;
  at: string;
  source: string;
  run: string;
  level: "out" | "err" | "info" | "warn" | "step";
  text: string;
}

/** Limite mémoire des journaux affichés (rotation FIFO). */
const MAX_LOGS = 20_000;
let seq = 0;

interface State {
  page: Page;
  setPage: (p: Page) => void;
  activeProject: string | null;
  setActiveProject: (s: string | null) => void;
  paletteOpen: boolean;
  setPaletteOpen: (o: boolean) => void;
  theme: "dark" | "light" | "system";
  setTheme: (t: "dark" | "light" | "system") => void;
  accent: string;
  setAccent: (a: string) => void;
  logs: LogLine[];
  logsPaused: boolean;
  setLogsPaused: (p: boolean) => void;
  pushEvent: (e: DevEvent) => void;
  clearLogs: () => void;
  projectDetail: string | null;
  openProject: (slug: string | null) => void;
  /** Barre latérale réduite aux icônes (préférence locale à l'interface). */
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
}

const SIDEBAR_KEY = "devpilot.sidebarCollapsed";
const readCollapsed = () => {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(SIDEBAR_KEY) === "1";
  } catch {
    return false;
  }
};

export const useApp = create<State>((set, get) => ({
  page: "overview",
  setPage: (page) => set({ page }),
  activeProject: null,
  setActiveProject: (activeProject) => set({ activeProject }),
  paletteOpen: false,
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  theme: "dark",
  setTheme: (theme) => set({ theme }),
  accent: "239 84% 67%",
  setAccent: (accent) => set({ accent }),
  logs: [],
  logsPaused: false,
  setLogsPaused: (logsPaused) => set({ logsPaused }),
  pushEvent: (e) => {
    if (get().logsPaused) return;
    const k = e.kind;
    let level: LogLine["level"];
    let text: string;
    switch (k.type) {
      case "stdout":
        level = "out";
        text = k.line;
        break;
      case "stderr":
        level = "err";
        text = k.line;
        break;
      case "step_started":
        level = "step";
        text = `› ${k.step}`;
        break;
      case "step_finished":
        level = k.status === "error" || k.status === "failed" ? "err" : "step";
        text = `${k.status.toUpperCase()} ${k.step}${k.message ? ` — ${k.message}` : ""}`;
        break;
      case "info":
        level = "info";
        text = k.message;
        break;
      case "warning":
        level = "warn";
        text = k.message;
        break;
      case "exited":
        level = "info";
        text = `terminé (code ${k.code ?? "?"}) en ${k.duration_ms} ms`;
        break;
    }
    const line: LogLine = { id: ++seq, at: e.at, source: e.source, run: e.run_id, level, text };
    set((s) => {
      const logs = s.logs.length >= MAX_LOGS ? s.logs.slice(s.logs.length - MAX_LOGS + 1) : s.logs.slice();
      logs.push(line);
      return { logs };
    });
  },
  clearLogs: () => set({ logs: [] }),
  projectDetail: null,
  openProject: (slug) => set({ projectDetail: slug, page: "projects" }),
  sidebarCollapsed: readCollapsed(),
  toggleSidebar: () => {
    const v = !get().sidebarCollapsed;
    try {
      localStorage.setItem(SIDEBAR_KEY, v ? "1" : "0");
    } catch {
      // Stockage indisponible : la préférence reste en mémoire.
    }
    set({ sidebarCollapsed: v });
  },
}));
