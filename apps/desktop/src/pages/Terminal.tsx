import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useQuery } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { Columns2, ExternalLink, Plus, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useProjects } from "@/components/Topbar";
import { Button, Select } from "@/components/ui";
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

  return <div ref={ref} className={cn("h-full min-w-0 flex-1 overflow-hidden rounded-md border p-1", active ? "border-accent/40" : "")} style={{ background: theme().background }} />;
}

let counter = 0;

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
  return (
    <div className={cn("flex h-[calc(100vh-3rem)] flex-col", !visible && "hidden")}>
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
        <SquareTerminal className="size-4 text-muted-foreground" />
        <Select value={shell} onChange={(e) => setShell(e.target.value as Shell)}>
          <option value="powershell">PowerShell</option>
          <option value="pwsh">PowerShell 7</option>
          <option value="cmd">CMD</option>
          <option value="wsl" disabled={!wsl?.installed}>WSL</option>
          <option value="docker">Shell Docker</option>
        </Select>
        {shell === "wsl" && (
          <Select value={distro} onChange={(e) => setDistro(e.target.value)}>
            <option value="">Distribution par défaut</option>
            {wsl?.distributions.filter((d) => d.name !== "docker-desktop").map((d) => <option key={d.name}>{d.name}</option>)}
          </Select>
        )}
        {shell === "docker" && (
          <Select value={container} onChange={(e) => setContainer(e.target.value)}>
            <option value="">{running.length ? "Conteneur…" : "Aucun conteneur actif"}</option>
            {running.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
          </Select>
        )}
        <span className="text-[12px] text-muted-foreground">{project ? `dossier : ${project.config.project.path}` : "dossier : profil utilisateur"}</span>
        <div className="ml-auto flex gap-1">
          <Button size="sm" onClick={newTab}><Plus /> Onglet</Button>
          <Button size="sm" variant="secondary" disabled={!current || (tabs.find((t) => t.key === current)?.panes.length ?? 0) >= 2} onClick={split}><Columns2 /> Diviser</Button>
          <Button size="sm" variant="ghost" onClick={() => call("open_windows_terminal", { cwd: project?.config.project.path ?? null, distribution: shell === "wsl" ? distro || null : null }).catch((e) => toast.error(errorMessage(e)))}><ExternalLink /> Windows Terminal</Button>
        </div>
      </div>
      <div className="flex items-center gap-1 border-b px-2">
        {tabs.map((t) => (
          <div key={t.key} className={cn("flex items-center gap-1 border-b-2 px-2 py-1.5", t.key === current ? "border-accent" : "border-transparent text-muted-foreground")}>
            <button onClick={() => setCurrent(t.key)} className="text-[12px]">{t.panes.map((p) => p.title).join(" | ")}</button>
            <button onClick={() => t.panes.forEach((p) => closePane(t.key, p.key))} aria-label="Fermer l'onglet" className="rounded p-0.5 hover:bg-muted"><X className="size-3" /></button>
          </div>
        ))}
        <span className="ml-auto pr-2 text-[11px] text-muted-foreground">Ctrl+Shift+C / Ctrl+Shift+V : copier / coller</span>
      </div>
      <div className="relative min-h-0 flex-1 p-2">
        {tabs.map((t) => (
          <div key={t.key} className={cn("absolute inset-2 flex gap-2", t.key !== current && "invisible")}>
            {t.panes.map((p) => <Pane key={p.key} spec={p} active={t.key === current} onExit={() => closePane(t.key, p.key)} />)}
          </div>
        ))}
        {!tabs.length && <div className="flex h-full items-center justify-center text-muted-foreground">Aucun terminal ouvert.</div>}
      </div>
    </div>
  );
}
