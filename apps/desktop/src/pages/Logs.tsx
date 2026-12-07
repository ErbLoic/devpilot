import { Download, Pause, Play, ScrollText, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Card, Empty, Input, PageHeader, Select } from "@/components/ui";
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
    <div ref={ref} className="h-full overflow-auto font-mono text-[12px]" onScroll={(e) => setScroll(e.currentTarget.scrollTop)}>
      <div style={{ height: lines.length * ROW, position: "relative" }}>
        {lines.slice(start, end).map((l, i) => (
          <div
            key={l.id}
            style={{ position: "absolute", top: (start + i) * ROW, height: ROW, left: 0, right: 0 }}
            className={cn(
              "flex gap-3 whitespace-pre px-3 leading-5",
              l.level === "err" && "text-danger",
              l.level === "warn" && "text-warning",
              l.level === "step" && "text-accent",
              /\b(error|exception|fatal|critical)\b/i.test(l.text) && "bg-danger/5",
            )}
          >
            <span className="shrink-0 text-muted-foreground">{new Date(l.at).toLocaleTimeString("fr-FR")}</span>
            <span className="w-28 shrink-0 truncate text-muted-foreground">{l.source}</span>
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

  return (
    <div className="flex h-[calc(100vh-3rem)] flex-col">
      <PageHeader title="Journaux" icon={<ScrollText />} description={`${logs.length} ligne(s) en mémoire (limite 20 000, rotation automatique) · commandes, processus et workflows lancés par DevPilot`} />
      <div className="flex flex-wrap items-center gap-2 px-6 pb-3">
        <Input className="w-72" placeholder={regex ? "Expression régulière" : "Rechercher"} value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="flex items-center gap-1.5 text-[12px]"><input type="checkbox" checked={regex} onChange={(e) => setRegex(e.target.checked)} /> Regex</label>
        <Select value={level} onChange={(e) => setLevel(e.target.value)}><option value="all">Tous niveaux</option><option value="err">Erreurs</option><option value="warn">Avertissements</option><option value="step">Étapes</option><option value="out">Sortie</option></Select>
        <Select value={source} onChange={(e) => setSource(e.target.value)}><option value="all">Toutes sources</option>{sources.map((s) => <option key={s}>{s}</option>)}</Select>
        <label className="flex items-center gap-1.5 text-[12px]"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Auto-scroll</label>
        <div className="ml-auto flex gap-1">
          <Button size="sm" variant="secondary" onClick={() => setLogsPaused(!logsPaused)}>{logsPaused ? <><Play /> Reprendre</> : <><Pause /> Pause</>}</Button>
          <Button size="sm" variant="secondary" onClick={() => navigator.clipboard.writeText(filtered.map((l) => l.text).join("\n"))}>Copier</Button>
          <Button size="sm" variant="secondary" onClick={exportLogs}><Download /> Exporter</Button>
          <Button size="sm" variant="ghost" onClick={clearLogs}><Trash2 /></Button>
        </div>
      </div>
      <Card className="mx-6 mb-6 min-h-0 flex-1 overflow-hidden">
        {filtered.length ? <VirtualLog lines={filtered} follow={follow} /> : <Empty icon={<ScrollText />} title="Aucun log" description="Démarrez un projet, une commande Symfony ou un workflow : la sortie s'affiche ici en temps réel." />}
      </Card>
    </div>
  );
}
