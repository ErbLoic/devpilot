import { useQuery } from "@tanstack/react-query";
import { Activity, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge, Button, Card, CardHeader, Dot, ErrorBox, Input, PageHeader, Select, SkeletonRows, Tabs } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call } from "@/lib/api";
import type { SystemSnapshot, WslStatus } from "@/lib/types";
import { formatBytes } from "@/lib/utils";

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

function Bar({ pct }: { pct: number }) {
  return <div className="h-1.5 w-full rounded bg-muted"><div className={`h-full rounded ${pct > 90 ? "bg-danger" : pct > 75 ? "bg-warning" : "bg-accent"}`} style={{ width: `${Math.min(100, pct)}%` }} /></div>;
}

function Resources() {
  const { data, error } = useQuery<SystemSnapshot>({ queryKey: ["system"], queryFn: () => call("system_snapshot"), refetchInterval: 5_000 });
  const { data: wsl } = useQuery<WslStatus>({ queryKey: ["wsl"], queryFn: () => call("wsl_status"), refetchInterval: 30_000 });
  if (error) return <ErrorBox error={error} />;
  if (!data) return <SkeletonRows />;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader title={data.hostname ?? "Poste"} description={`${data.os ?? ""} · uptime ${Math.floor(data.uptime_secs / 3600)} h`} />
        <div className="space-y-4 p-4">
          <div><div className="mb-1 flex justify-between"><span>CPU ({data.cpu_count} cœurs)</span><span className="tabular-nums">{data.cpu_percent.toFixed(1)} %</span></div><Bar pct={data.cpu_percent} /></div>
          <div><div className="mb-1 flex justify-between"><span>Mémoire</span><span className="tabular-nums">{formatBytes(data.memory_used)} / {formatBytes(data.memory_total)}</span></div><Bar pct={(data.memory_used / data.memory_total) * 100} /></div>
          {data.disks.map((d) => (
            <div key={d.mount}><div className="mb-1 flex justify-between"><span>Disque {d.mount}</span><span className="tabular-nums">{formatBytes(d.total - d.available)} / {formatBytes(d.total)}</span></div><Bar pct={((d.total - d.available) / d.total) * 100} /></div>
          ))}
        </div>
      </Card>
      <div className="space-y-4">
        <Card>
          <CardHeader title="WSL" description={wsl?.installed ? `défaut : ${wsl.default ?? "—"}` : wsl?.error ?? "non installé"} />
          <ul className="divide-y">
            {wsl?.distributions.map((d) => (
              <li key={d.name} className="flex items-center gap-2 px-4 py-2"><Dot tone={d.state.toLowerCase() === "running" ? "success" : "neutral"} /><span className="font-medium">{d.name}</span><span className="text-muted-foreground">{d.state} · WSL{d.version}</span>{d.is_default && <Badge className="ml-auto">défaut</Badge>}</li>
            ))}
          </ul>
          <p className="border-t px-4 py-2 text-[11px] text-muted-foreground">DevPilot ne démarre jamais toutes les distributions et n'exécute jamais wsl --shutdown.</p>
        </Card>
        <Card>
          <CardHeader title="Réseau" />
          <ul className="divide-y">{data.networks.map((n) => <li key={n.name} className="flex justify-between px-4 py-1.5"><span>{n.name}</span><span className="tabular-nums text-muted-foreground">↓ {formatBytes(n.received)} · ↑ {formatBytes(n.transmitted)}</span></li>)}</ul>
        </Card>
      </div>
    </div>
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
