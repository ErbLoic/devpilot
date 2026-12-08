import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useQuery } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { Columns2, ExternalLink, Folder, Plus, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useProjects } from "@/components/Topbar";
import { Button, Empty, Kbd, Segmented, Select } from "@/components/ui";
import { call, errorMessage, inTauri, tauriRuntime } from "@/lib/api";
import { useApp } from "@/lib/store";
import type { Container, WslStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

type Shell = "cmd" | "powershell" | "pwsh" | "wsl" | "docker";
interface PaneSpec { key: string; shell: Shell; cwd?: string; distribution?: string; container?: string; title: string }
interface TabSpec { key: string; panes: PaneSpec[] }

const theme = () => {
  const dark = document.documentElement.classList.contains("dark");
  return dark
    ? { background: "#0e1015", foreground: "#e8eaf1", cursor: "#a5b4fc", selectionBackground: "#6366f155" }
    : { background: "#ffffff", foreground: "#161a24", cursor: "#4f46e5", selectionBackground: "#6366f133" };
};

function decode(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Un panneau = une session ConPTY reliée à xterm.js. */
function Pane({ spec, active, onExit }: { spec: PaneSpec; active: boolean; onExit: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const idRef = useRef<string | null>(null);

  useEffect(() => {
    const term = new Terminal({ fontFamily: "JetBrains Mono, Cascadia Code, Consolas, monospace", fontSize: 13, cursorBlink: true, allowProposedApi: false, theme: theme(), scrollback: 10_000 });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(ref.current!);
    fit.fit();
    // Copier-coller : Ctrl+Shift+C / Ctrl+Shift+V (Ctrl+C reste l'interruption).
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === "keydown" && e.ctrlKey && e.shiftKey && e.code === "KeyC") {
        void navigator.clipboard.writeText(term.getSelection());
        return false;
      }
      if (e.type === "keydown" && e.ctrlKey && e.shiftKey && e.code === "KeyV") {
        void navigator.clipboard.readText().then((t) => idRef.current && call("pty_write", { id: idRef.current, data: t }));
        return false;
      }
      return true;
    });
    let disposed = false;
    const unlisten = Promise.all([
      listen<{ id: string; data: string }>("devpilot://pty", (e) => e.payload.id === idRef.current && term.write(decode(e.payload.data))),
      listen<string>("devpilot://pty-exit", (e) => {
        if (e.payload === idRef.current) {
          term.write("\r\n\x1b[2m[session terminée]\x1b[0m\r\n");
          idRef.current = null;
          onExit();
        }
      }),
    ]);
    call<string>("pty_open", { request: { shell: spec.shell, cwd: spec.cwd ?? null, distribution: spec.distribution ?? null, container: spec.container ?? null, cols: term.cols, rows: term.rows } })
      .then((id) => {
        if (disposed) void call("pty_close", { id });
        else idRef.current = id;
      })
      .catch((e) => term.write(`\x1b[31m${errorMessage(e)}\x1b[0m\r\n`));
    const onData = term.onData((d) => idRef.current && void call("pty_write", { id: idRef.current, data: d }));
    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        if (idRef.current) void call("pty_resize", { id: idRef.current, cols: term.cols, rows: term.rows });
      } catch {
        /* panneau masqué */
      }
    });
    ro.observe(ref.current!);
    const mo = new MutationObserver(() => (term.options.theme = theme()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => {
      disposed = true;
      ro.disconnect();
      mo.disconnect();
      onData.dispose();
      void unlisten.then((fs) => fs.forEach((f) => f()));
      if (idRef.current) void call("pty_close", { id: idRef.current });
      term.dispose();
    };
    // La session est liée au panneau : ouverte une seule fois.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={ref} className={cn("h-full min-w-0 flex-1 overflow-hidden rounded-lg border p-1.5", active && "border-accent/40")} style={{ background: theme().background }} />;
}

let counter = 0;

const SHELLS: { id: Shell; label: string; color: string }[] = [
  { id: "powershell", label: "PowerShell", color: "#3b82f6" },
  { id: "pwsh", label: "PowerShell 7", color: "#6366f1" },
  { id: "cmd", label: "CMD", color: "#94a3b8" },
  { id: "wsl", label: "WSL", color: "#f97316" },
  { id: "docker", label: "Docker", color: "#0ea5e9" },
];
const shellColor = (s: Shell) => SHELLS.find((x) => x.id === s)?.color ?? "#94a3b8";

/** Page terminal : reste montée en arrière-plan pour conserver les sessions. */
export function TerminalPage({ visible }: { visible: boolean }) {
  const { activeProject } = useApp();
  const { data: projects } = useProjects();
  const { data: wsl } = useQuery<WslStatus>({ queryKey: ["wsl"], queryFn: () => call("wsl_status"), enabled: inTauri && visible });
  const { data: containers } = useQuery<Container[]>({ queryKey: ["docker", "containers"], queryFn: () => call("docker_list", { kind: "containers", slug: null }), enabled: inTauri && visible, retry: false });
  const project = projects?.find((p) => p.slug === activeProject);
  const [shell, setShell] = useState<Shell>("powershell");
  const [distro, setDistro] = useState("");
  const [container, setContainer] = useState("");
  const [tabs, setTabs] = useState<TabSpec[]>([]);
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    if (project?.config.project.environment === "wsl") {
      setShell("wsl");
      setDistro(project.config.project.distribution ?? "");
    }
  }, [project]);

  const spec = (): PaneSpec | null => {
    if (shell === "docker" && !container) {
      toast.error("Choisissez un conteneur en cours d'exécution");
      return null;
    }
    const cwd = project?.config.project.path;
    const title = shell === "docker" ? container : shell === "wsl" ? `wsl${distro ? ` · ${distro}` : ""}` : shell;
    return { key: String(++counter), shell, cwd, distribution: shell === "wsl" ? distro || undefined : undefined, container: shell === "docker" ? container : undefined, title: project ? `${title} · ${project.slug}` : title };
  };

  const newTab = () => {
    const p = spec();
    if (!p) return;
    const t = { key: `t${++counter}`, panes: [p] };
    setTabs((ts) => [...ts, t]);
    setCurrent(t.key);
  };
  const split = () => {
    const p = spec();
    if (!p || !current) return;
    setTabs((ts) => ts.map((t) => (t.key === current && t.panes.length < 2 ? { ...t, panes: [...t.panes, p] } : t)));
  };
  const closePane = (tabKey: string, paneKey: string) =>
    setTabs((ts) => {
      const next = ts.map((t) => (t.key === tabKey ? { ...t, panes: t.panes.filter((p) => p.key !== paneKey) } : t)).filter((t) => t.panes.length);
      if (!next.some((t) => t.key === current)) setCurrent(next.at(-1)?.key ?? null);
      return next;
    });

  // Ouvre un premier terminal à la première visite.
  useEffect(() => {
    if (visible && tauriRuntime && !tabs.length) newTab();
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  const running = containers?.filter((c) => c.state === "running") ?? [];
  const canSplit = !!current && (tabs.find((t) => t.key === current)?.panes.length ?? 0) < 2;
  const unavailable = tauriRuntime ? undefined : "Disponible dans l'application de bureau";
  return (
    <div className={cn("flex h-[calc(100vh-3rem)] flex-col", !visible && "hidden")}>
      {/* Onglets, à la manière de Windows Terminal. */}
      <div className="flex h-10 shrink-0 items-end gap-1 border-b bg-sidebar/40 px-2">
        <h1 className="sr-only">Terminal</h1>
        <div className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto">
          {tabs.map((t) => {
            const on = t.key === current;
            return (
              <div
                key={t.key}
                className={cn(
                  "group flex h-8 max-w-[240px] shrink-0 items-center gap-2 rounded-t-lg border border-b-0 pl-3 pr-1 text-[12px] transition-colors",
                  on ? "border-border bg-background text-foreground" : "border-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                )}
              >
                <button onClick={() => setCurrent(t.key)} className="flex min-w-0 items-center gap-2">
                  {t.panes.map((p) => <span key={p.key} className="size-2 shrink-0 rounded-full" style={{ background: shellColor(p.shell) }} />)}
                  <span className="truncate">{t.panes.map((p) => p.title).join("  |  ")}</span>
                </button>
                <button onClick={() => t.panes.forEach((p) => closePane(t.key, p.key))} aria-label="Fermer l'onglet" className={cn("rounded p-1 hover:bg-muted", !on && "opacity-0 group-hover:opacity-100")}>
                  <X className="size-3" />
                </button>
              </div>
            );
          })}
          <button onClick={newTab} disabled={!!unavailable} title={unavailable ?? `Nouvel onglet ${SHELLS.find((s) => s.id === shell)?.label}`} aria-label="Nouvel onglet" className="mb-1 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40">
            <Plus className="size-4" />
          </button>
        </div>
        <div className="mb-1 flex shrink-0 gap-0.5">
          <Button size="icon" variant="ghost" title="Diviser l'onglet" aria-label="Diviser l'onglet" disabled={!canSplit} onClick={split}><Columns2 /></Button>
          <Button size="icon" variant="ghost" title="Ouvrir dans Windows Terminal" aria-label="Ouvrir dans Windows Terminal" onClick={() => call("open_windows_terminal", { cwd: project?.config.project.path ?? null, distribution: shell === "wsl" ? distro || null : null }).catch((e) => toast.error(errorMessage(e)))}><ExternalLink /></Button>
        </div>
      </div>

      {/* Paramètres du prochain terminal. */}
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b px-3 py-1.5 text-[12px]">
        <span className="text-muted-foreground">Nouveau :</span>
        <Segmented
          value={shell}
          onChange={setShell}
          options={SHELLS.filter((s) => s.id !== "wsl" || wsl?.installed).map((s) => ({
            id: s.id,
            label: <span className="flex items-center gap-1.5"><span className="size-1.5 rounded-full" style={{ background: s.color }} />{s.label}</span>,
          }))}
        />
        {shell === "wsl" && (
          <Select className="h-7 w-auto" value={distro} onChange={(e) => setDistro(e.target.value)} aria-label="Distribution WSL">
            <option value="">Distribution par défaut</option>
            {wsl?.distributions.filter((d) => d.name !== "docker-desktop").map((d) => <option key={d.name}>{d.name}</option>)}
          </Select>
        )}
        {shell === "docker" && (
          <Select className="h-7 w-auto" value={container} onChange={(e) => setContainer(e.target.value)} aria-label="Conteneur">
            <option value="">{running.length ? "Conteneur…" : "Aucun conteneur actif"}</option>
            {running.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
          </Select>
        )}
        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground" title={project?.config.project.path}>
          <Folder className="size-3.5 shrink-0" />
          <span className="truncate font-mono text-[11.5px]">{project ? project.config.project.path : "profil utilisateur"}</span>
        </span>
        <span className="ml-auto hidden items-center gap-1 text-[11px] text-muted-foreground xl:flex">
          <Kbd>Ctrl</Kbd><Kbd>Maj</Kbd><Kbd>C</Kbd> / <Kbd>V</Kbd> copier, coller
        </span>
      </div>

      <div className="relative min-h-0 flex-1 bg-background p-2">
        {tabs.map((t) => (
          <div key={t.key} className={cn("absolute inset-2 flex gap-2", t.key !== current && "invisible")}>
            {t.panes.map((p) => <Pane key={p.key} spec={p} active={t.key === current && t.panes.length > 1} onExit={() => closePane(t.key, p.key)} />)}
          </div>
        ))}
        {!tabs.length && (
          <div className="flex h-full items-center justify-center">
            <Empty
              icon={<SquareTerminal />}
              title="Aucun terminal ouvert"
              description={unavailable ? "Le terminal intégré (PowerShell, CMD, WSL, conteneurs) fonctionne dans l'application de bureau." : "Choisissez un shell ci-dessus puis ouvrez un onglet. Le dossier du projet actif est utilisé."}
              action={<Button onClick={newTab} disabled={!!unavailable}><Plus /> Ouvrir un terminal</Button>}
            />
          </div>
        )}
      </div>
    </div>
  );
}
