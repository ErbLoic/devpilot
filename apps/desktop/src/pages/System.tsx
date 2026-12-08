import { useQuery } from "@tanstack/react-query";
import { Activity, Cpu, HardDrive, MemoryStick, Monitor, Network, Search, Terminal, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, CardHeader, Dot, ErrorBox, Input, Meter, PageHeader, Select, SkeletonRows, Sparkline, Tabs } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call } from "@/lib/api";
import type { SystemSnapshot, WslStatus } from "@/lib/types";
import { cn, formatBytes } from "@/lib/utils";

export function SystemPage() {
  const [tab, setTab] = useState<"overview" | "ports" | "processes">("overview");
  return (
    <div>
      <PageHeader title="Système" icon={<Activity />} description="Mesures réelles, rafraîchies uniquement quand cette page est ouverte." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "overview", label: "Ressources" }, { id: "ports", label: "Ports" }, { id: "processes", label: "Processus" }]} />
      <div className="p-6">
        {tab === "overview" && <Resources />}
        {tab === "ports" && <Ports />}
        {tab === "processes" && <Processes />}
      </div>
    </div>
  );
}

/** Garde les N dernières mesures, tant que la page est ouverte (rien n'est enregistré). */
function useHistory(value: number | undefined, tick: number, size = 36) {
  const [hist, setHist] = useState<number[]>([]);
  // `tick` (date de la mesure) ajoute un point même si la valeur n'a pas changé.
  useEffect(() => {
    if (value == null || Number.isNaN(value)) return;
    setHist((h) => [...h.slice(-(size - 1)), value]);
  }, [value, tick, size]);
  return hist;
}

function Resources() {
  const { data, error, dataUpdatedAt } = useQuery<SystemSnapshot>({ queryKey: ["system"], queryFn: () => call("system_snapshot"), refetchInterval: 5_000 });
  const { data: wsl } = useQuery<WslStatus>({ queryKey: ["wsl"], queryFn: () => call("wsl_status"), refetchInterval: 30_000 });
  const ram = data ? (data.memory_used / data.memory_total) * 100 : undefined;
  const cpuHist = useHistory(data?.cpu_percent, dataUpdatedAt);
  const ramHist = useHistory(ram, dataUpdatedAt);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <SkeletonRows />;
  const days = Math.floor(data.uptime_secs / 86400);
  const hours = Math.floor((data.uptime_secs % 86400) / 3600);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[12.5px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Monitor className="size-3.5" /> <span className="font-medium text-foreground">{data.hostname ?? "Poste"}</span>
        </span>
        {data.os && <span>{data.os}</span>}
        <span>{data.cpu_count} cœurs logiques</span>
        <span>allumé depuis {days ? `${days} j ` : ""}{hours} h</span>
        <span className="ml-auto flex items-center gap-1.5 text-[11.5px]">
          <span className="size-1.5 animate-pulse rounded-full bg-success" /> mesure toutes les 5 s
        </span>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Gauge icon={<Cpu />} label="Processeur" value={`${data.cpu_percent.toFixed(0)} %`} sub={`${data.cpu_count} cœurs`} pct={data.cpu_percent} hist={cpuHist} />
        <Gauge icon={<MemoryStick />} label="Mémoire" value={`${ram!.toFixed(0)} %`} sub={`${formatBytes(data.memory_used)} utilisés sur ${formatBytes(data.memory_total)}`} pct={ram!} hist={ramHist} />
      </div>
      <div className="grid gap-4 xl:grid-cols-[1.3fr_1fr]">
        <Card>
          <CardHeader title="Disques" icon={<HardDrive />} />
          <ul className="divide-y">
            {data.disks.map((d) => {
              const used = ((d.total - d.available) / d.total) * 100;
              return (
                <li key={d.mount} className="px-4 py-3">
                  <div className="mb-1.5 flex items-baseline justify-between gap-3">
                    <span className="font-medium">{d.mount}</span>
                    <span className="text-[12px] tabular-nums text-muted-foreground">
                      <span className={cn("font-medium", used > 90 ? "text-danger" : used > 75 ? "text-warning" : "text-foreground")}>{formatBytes(d.available)} libres</span> sur {formatBytes(d.total)}
                    </span>
                  </div>
                  <Meter value={used} />
                </li>
              );
            })}
          </ul>
        </Card>
        <div className="space-y-4">
          <Card>
            <CardHeader title="WSL" icon={<Terminal />} description={wsl?.installed ? `défaut : ${wsl.default ?? "—"}` : wsl?.error ?? "non installé"} />
            <ul className="divide-y">
              {wsl?.distributions.map((d) => (
                <li key={d.name} className="flex items-center gap-2.5 px-4 py-2.5">
                  <Dot tone={d.state.toLowerCase() === "running" ? "success" : "neutral"} pulse={d.state.toLowerCase() === "running"} />
                  <span className="font-medium">{d.name}</span>
                  <span className="text-[12px] text-muted-foreground">
                    {d.state.toLowerCase() === "running" ? "en marche" : d.state.toLowerCase() === "stopped" ? "arrêtée" : d.state} · WSL{d.version}
                  </span>
                  {d.is_default && <Badge className="ml-auto">défaut</Badge>}
                </li>
              ))}
            </ul>
            <p className="border-t bg-card/40 px-4 py-2 text-[11.5px] text-muted-foreground">DevPilot ne démarre jamais toutes les distributions et n'exécute jamais wsl --shutdown.</p>
          </Card>
          {!!data.networks.length && (
            <Card>
              <CardHeader title="Réseau" icon={<Network />} />
              <ul className="divide-y">
                {data.networks.map((n) => (
                  <li key={n.name} className="flex justify-between gap-3 px-4 py-2">
                    <span className="truncate">{n.name}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      ↓ {formatBytes(n.received)} · ↑ {formatBytes(n.transmitted)}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function Gauge({ icon, label, value, sub, pct, hist }: { icon: React.ReactNode; label: string; value: string; sub: string; pct: number; hist: number[] }) {
  const tone = pct >= 90 ? "danger" : pct >= 75 ? "warning" : "accent";
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-[12px] text-muted-foreground [&_svg]:size-3.5">
        {icon} {label}
      </div>
      <div className="mt-2 flex items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="font-display text-[28px] font-semibold leading-none tracking-tight tabular-nums">{value}</div>
          <div className="mt-1.5 truncate text-[11.5px] text-muted-foreground">{sub}</div>
        </div>
        <Sparkline values={hist} tone={tone} className="h-12 max-w-[55%]" />
      </div>
      <Meter value={pct} className="mt-3" />
    </Card>
  );
}

interface PortRow { port: { protocol: string; local_address: string; port: number; state: string; pid?: number; process?: string; environment: string }; projects: string[] }

function Ports() {
  const [all, setAll] = useState(false);
  const [q, setQ] = useState("");
  const [wslDistro, setWslDistro] = useState("");
  const { data: wsl } = useQuery<WslStatus>({ queryKey: ["wsl"], queryFn: () => call("wsl_status") });
  const { data, error, isFetching, refetch } = useQuery<PortRow[]>({ queryKey: ["ports", all, wslDistro], queryFn: () => call("ports", { all, wsl: wslDistro || null }) });
  const list = useMemo(() => (data ?? []).filter((r) => !q || `${r.port.port} ${r.port.process ?? ""} ${r.port.pid ?? ""} ${r.projects.join(" ")}`.toLowerCase().includes(q.toLowerCase())), [data, q]);
  if (error) return <ErrorBox error={error} onRetry={() => refetch()} />;
  return (
    <Card>
      <CardHeader
        title="Port Manager"
        description={`${list.length} port(s) · retrouvez le processus responsable d'un conflit`}
        actions={
          <>
            <div className="relative w-56"><Search className="absolute left-2 top-2 size-4 text-muted-foreground" /><Input className="pl-7" placeholder="Port, processus, PID…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <Select value={wslDistro} onChange={(e) => setWslDistro(e.target.value)} title="Inclure les ports d'une distribution WSL (la démarre si nécessaire)">
              <option value="">Windows uniquement</option>
              {wsl?.distributions.filter((d) => d.name !== "docker-desktop").map((d) => <option key={d.name} value={d.name}>+ WSL {d.name}</option>)}
            </Select>
            <label className="flex items-center gap-1.5 text-[12px]"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Connexions établies</label>
            <Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}>Rafraîchir</Button>
          </>
        }
      />
      {!data && <SkeletonRows rows={8} />}
      <table className="table-base">
        <thead><tr><th>Port</th><th>Proto</th><th>Adresse</th><th>État</th><th>PID</th><th>Processus</th><th>Env</th><th>Projet</th><th /></tr></thead>
        <tbody>
          {list.map((r, i) => (
            <tr key={i}>
              <td className="font-medium tabular-nums">{r.port.port}</td>
              <td>{r.port.protocol}</td>
              <td className="mono text-muted-foreground">{r.port.local_address}</td>
              <td>{r.port.state}</td>
              <td className="tabular-nums">{r.port.pid ?? "—"}</td>
              <td>{r.port.process ?? "—"}</td>
              <td><Badge tone={r.port.environment === "Windows" ? "neutral" : "accent"}>{r.port.environment}</Badge></td>
              <td>{r.projects.join(", ")}</td>
              <td className="text-right">
                {r.port.pid && r.port.environment === "Windows" && (
                  <Button size="icon" variant="ghost" title="Terminer le processus" onClick={() => runAction((y) => call("kill_process", { pid: r.port.pid, confirmed: y }), { success: (n) => `${n} terminé` }).then(() => refetch())}><X /></Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Processes() {
  const { data, error } = useQuery<{ pid: number; name: string; cpu_percent: number; memory: number }[]>({ queryKey: ["sysproc"], queryFn: () => call("system_processes", { limit: 60 }), refetchInterval: 5_000 });
  if (error) return <ErrorBox error={error} />;
  return (
    <Card>
      <CardHeader title="Processus (top 60 CPU)" />
      {!data && <SkeletonRows rows={8} />}
      <table className="table-base">
        <thead><tr><th>PID</th><th>Nom</th><th>CPU</th><th>Mémoire</th></tr></thead>
        <tbody>{data?.map((p) => <tr key={p.pid}><td className="tabular-nums">{p.pid}</td><td>{p.name}</td><td className="tabular-nums">{p.cpu_percent.toFixed(1)} %</td><td className="tabular-nums">{formatBytes(p.memory)}</td></tr>)}</tbody>
      </table>
    </Card>
  );
}
