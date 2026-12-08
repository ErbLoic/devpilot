import { Copy, Download, Pause, Play, ScrollText, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Empty, Input, MoreMenu, PageHeader, Segmented, Select, Switch } from "@/components/ui";
import { useApp, type LogLine } from "@/lib/store";
import { cn } from "@/lib/utils";

const ROW = 20;

/** Liste virtualisée : seules les lignes visibles sont rendues. */
function VirtualLog({ lines, follow }: { lines: LogLine[]; follow: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (follow && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines.length, follow]);
  const start = Math.max(0, Math.floor(scroll / ROW) - 20);
  const end = Math.min(lines.length, Math.ceil((scroll + height) / ROW) + 20);
  return (
    <div ref={ref} className="h-full overflow-auto py-1 font-mono text-[12px]" onScroll={(e) => setScroll(e.currentTarget.scrollTop)}>
      <div style={{ height: lines.length * ROW, position: "relative" }}>
        {lines.slice(start, end).map((l, i) => (
          <div
            key={l.id}
            style={{ position: "absolute", top: (start + i) * ROW, height: ROW, left: 0, right: 0 }}
            className={cn(
              "flex gap-3 whitespace-pre border-l-2 border-transparent px-3 leading-5 hover:bg-muted/40",
              l.level === "err" && "border-danger",
              l.level === "warn" && "border-warning",
              l.level === "err" && "text-danger",
              l.level === "warn" && "text-warning",
              l.level === "step" && "text-accent",
              /\b(error|exception|fatal|critical)\b/i.test(l.text) && "bg-danger/5",
            )}
          >
            <span className="shrink-0 text-muted-foreground/60">{new Date(l.at).toLocaleTimeString("fr-FR")}</span>
            <span className="w-28 shrink-0 truncate text-muted-foreground" title={l.source}>{l.source}</span>
            <span>{l.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function LogsPage() {
  const { logs, logsPaused, setLogsPaused, clearLogs } = useApp();
  const [q, setQ] = useState("");
  const [regex, setRegex] = useState(false);
  const [level, setLevel] = useState("all");
  const [source, setSource] = useState("all");
  const [follow, setFollow] = useState(true);
  const sources = useMemo(() => [...new Set(logs.map((l) => l.source))].sort(), [logs]);
  const filtered = useMemo(() => {
    let re: RegExp | null = null;
    if (regex && q) {
      try {
        re = new RegExp(q, "i");
      } catch {
        re = null;
      }
    }
    return logs.filter((l) => (level === "all" || l.level === level) && (source === "all" || l.source === source) && (!q || (re ? re.test(l.text) : l.text.toLowerCase().includes(q.toLowerCase()))));
  }, [logs, q, regex, level, source]);

  const exportLogs = () => {
    const blob = new Blob([filtered.map((l) => `${l.at}\t${l.source}\t${l.level}\t${l.text}`).join("\n")], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `devpilot-logs-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.log`;
    a.click();
  };

  const counts = useMemo(() => ({ err: logs.filter((l) => l.level === "err").length, warn: logs.filter((l) => l.level === "warn").length }), [logs]);

  return (
    <div className="flex h-[calc(100vh-3rem)] flex-col">
      <PageHeader
        title="Journaux"
        icon={<ScrollText />}
        description={`${logs.length.toLocaleString("fr-FR")} ligne(s) en mémoire (limite 20 000, rotation automatique) · commandes, processus et workflows lancés par DevPilot`}
        actions={
          <>
            <Button size="sm" variant={logsPaused ? "default" : "secondary"} onClick={() => setLogsPaused(!logsPaused)}>
              {logsPaused ? (
                <>
                  <Play /> Reprendre
                </>
              ) : (
                <>
                  <Pause /> Pause
                </>
              )}
            </Button>
            <MoreMenu
              variant="secondary"
              items={[
                { label: "Copier les lignes affichées", icon: <Copy />, onClick: () => void navigator.clipboard.writeText(filtered.map((l) => l.text).join("\n")) },
                { label: "Exporter (.log)", icon: <Download />, onClick: exportLogs },
                { label: "Vider le journal", icon: <Trash2 />, danger: true, onClick: clearLogs },
              ]}
            />
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2.5 px-6 pb-3">
        <div className="relative w-72">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
          <Input className={cn("pl-8", regex && "font-mono text-[12px]")} placeholder={regex ? "Expression régulière" : "Rechercher"} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-muted-foreground">
          <Switch checked={regex} onChange={setRegex} label="Regex" /> Regex
        </label>
        <Segmented
          value={level}
          onChange={setLevel}
          options={[
            { id: "all", label: "Tout" },
            { id: "err", label: <>Erreurs{counts.err ? <span className="ml-1 text-danger">{counts.err}</span> : null}</> },
            { id: "warn", label: <>Alertes{counts.warn ? <span className="ml-1 text-warning">{counts.warn}</span> : null}</> },
            { id: "step", label: "Étapes" },
            { id: "out", label: "Sortie" },
          ]}
        />
        <Select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source">
          <option value="all">Toutes sources</option>
          {sources.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Select>
        <label className="ml-auto flex cursor-pointer items-center gap-2 text-[12px] text-muted-foreground">
          <Switch checked={follow} onChange={setFollow} label="Défilement automatique" /> Défilement auto
        </label>
      </div>
      <div className="mx-6 mb-6 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-[hsl(var(--background))] shadow-card">
        {logsPaused && <div className="border-b bg-warning/10 px-4 py-1.5 text-[12px] text-warning">En pause : les nouvelles lignes ne sont pas enregistrées.</div>}
        <div className="min-h-0 flex-1">
          {filtered.length ? (
            <VirtualLog lines={filtered} follow={follow} />
          ) : (
            <Empty icon={<ScrollText />} title={logs.length ? "Aucune ligne ne correspond" : "Aucun log"} description={logs.length ? "Modifiez la recherche ou les filtres." : "Démarrez un projet, une commande Symfony ou un workflow : la sortie s'affiche ici en temps réel."} />
          )}
        </div>
        <div className="flex items-center gap-3 border-t bg-card/50 px-4 py-1.5 text-[11px] tabular-nums text-muted-foreground">
          <span>
            {filtered.length.toLocaleString("fr-FR")} / {logs.length.toLocaleString("fr-FR")} ligne(s)
          </span>
          {sources.length > 0 && <span>{sources.length} source(s)</span>}
        </div>
      </div>
    </div>
  );
}
