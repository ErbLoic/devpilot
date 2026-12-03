import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Container, Copy, Pause, Play, RefreshCw, RotateCw, ScrollText, Search, Square, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, CardHeader, Dialog, Empty, ErrorBox, Input, PageHeader, Pre, SkeletonRows, StatusBadge, Tabs } from "@/components/ui";
import { confirmAction, runAction } from "@/lib/actions";
import { call } from "@/lib/api";
import type { Container as C, DockerStatus } from "@/lib/types";

type Tab = "containers" | "images" | "volumes" | "networks" | "cleanup";

export function DockerPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("containers");
  const { data: st, refetch: refetchStatus, isFetching } = useQuery<DockerStatus>({ queryKey: ["docker-status"], queryFn: () => call("docker_status"), refetchInterval: 30_000 });
  const up = st?.daemon_running;

  return (
    <div>
      <PageHeader
        title="Docker"
        icon={<Container />}
        description={st ? (up ? `Serveur ${st.server_version} (${st.server_os}) · Compose ${st.compose_version ?? "?"} · contexte ${st.context ?? "default"}` : st.error ?? "Docker indisponible") : "Détection…"}
        actions={
          <>
            {st && !up && st.desktop_installed && (
              <Button onClick={() => runAction(() => call("docker_start_desktop"), { success: "Docker opérationnel" }).then(() => refetchStatus())}>
                <Play /> Démarrer Docker Desktop
              </Button>
            )}
            <Button variant="ghost" size="icon" onClick={() => { refetchStatus(); qc.invalidateQueries({ queryKey: ["docker"] }); }} aria-label="Rafraîchir">
              <RefreshCw className={isFetching ? "animate-spin" : ""} />
            </Button>
          </>
        }
      />
      {st && !up ? (
        <div className="px-6">
          <Card>
            <Empty icon={<Container />} title={st.cli_installed ? "Le daemon Docker ne répond pas" : "Docker n'est pas installé"} description={st.error ?? "Installez Docker Desktop ou activez son intégration WSL."} />
          </Card>
        </div>
      ) : (
        <>
          <Tabs value={tab} onChange={setTab} tabs={[{ id: "containers", label: "Conteneurs" }, { id: "images", label: "Images" }, { id: "volumes", label: "Volumes" }, { id: "networks", label: "Réseaux" }, { id: "cleanup", label: "Nettoyage" }]} />
          <div className="p-6">
            {tab === "containers" && <Containers />}
            {tab === "images" && <Images />}
            {tab === "volumes" && <Volumes />}
            {tab === "networks" && <Networks />}
            {tab === "cleanup" && <Cleanup />}
          </div>
        </>
      )}
    </div>
  );
}

function useDocker<T>(kind: string, interval?: number) {
  return useQuery<T>({ queryKey: ["docker", kind], queryFn: () => call("docker_list", { kind, slug: null }), refetchInterval: interval });
}

function Containers() {
  const { data, isLoading, error, refetch } = useDocker<C[]>("containers", 10_000);
  const { data: stats } = useDocker<{ id: string; name: string; cpu_percent: number; mem_usage: string }[]>("stats", 20_000);
  const [q, setQ] = useState("");
  const [logs, setLogs] = useState<{ name: string; text: string } | null>(null);
  const [inspect, setInspect] = useState<unknown>(null);
  const groups = useMemo(() => {
    const m = new Map<string, C[]>();
    for (const c of data ?? []) {
      if (q && !`${c.name} ${c.image} ${c.compose_project ?? ""}`.toLowerCase().includes(q.toLowerCase())) continue;
      const k = c.compose_project ?? "(hors Compose)";
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    return [...m.entries()];
  }, [data, q]);
  const act = async (id: string, action: string) => {
    await runAction(() => call("docker_container_action", { id, action }), { success: `${action} : ok` });
    refetch();
  };
  if (error) return <ErrorBox error={error} onRetry={() => refetch()} />;
  return (
    <Card>
      <CardHeader
        title={`${data?.filter((c) => c.state === "running").length ?? "…"} en cours · ${data?.length ?? "…"} au total`}
        actions={
          <div className="relative w-64">
            <Search className="absolute left-2 top-2 size-4 text-muted-foreground" />
            <Input className="pl-7" placeholder="Filtrer" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        }
      />
      {isLoading && <SkeletonRows />}
      {data && !data.length && <Empty title="Aucun conteneur" />}
      {groups.map(([project, list]) => (
        <div key={project}>
          <div className="border-t bg-muted/30 px-3 py-1.5 text-[12px] font-medium text-muted-foreground">{project}</div>
          <table className="table-base">
            <tbody>
              {list.map((c) => {
                const s = stats?.find((x) => c.id.startsWith(x.id.slice(0, 12)) || x.name === c.name);
                return (
                  <tr key={c.id}>
                    <td className="w-[22%] font-medium">{c.compose_service ?? c.name}<div className="mono text-[11px] text-muted-foreground">{c.id}</div></td>
                    <td className="w-[20%] truncate text-muted-foreground">{c.image}</td>
                    <td><StatusBadge status={c.state} /> {c.health && <StatusBadge status={c.health} />}<div className="text-[11px] text-muted-foreground">{c.status}</div></td>
                    <td className="mono text-[11px]">{c.ports}</td>
                    <td className="text-[11px] tabular-nums text-muted-foreground">{s ? `${s.cpu_percent.toFixed(1)} % · ${s.mem_usage}` : ""}</td>
                    <td className="whitespace-nowrap text-right">
                      {c.state === "running" ? (
                        <>
                          <Button size="icon" variant="ghost" title="Arrêter" onClick={() => act(c.id, "stop")}><Square /></Button>
                          <Button size="icon" variant="ghost" title="Redémarrer" onClick={() => act(c.id, "restart")}><RotateCw /></Button>
                          <Button size="icon" variant="ghost" title="Pause" onClick={() => act(c.id, "pause")}><Pause /></Button>
                        </>
                      ) : c.state === "paused" ? (
                        <Button size="icon" variant="ghost" title="Reprendre" onClick={() => act(c.id, "unpause")}><Play /></Button>
                      ) : (
                        <Button size="icon" variant="ghost" title="Démarrer" onClick={() => act(c.id, "start")}><Play /></Button>
                      )}
                      <Button size="icon" variant="ghost" title="Logs" onClick={async () => setLogs({ name: c.name, text: await call<string>("docker_logs", { id: c.id, tail: 500 }) })}><ScrollText /></Button>
                      <Button size="sm" variant="ghost" onClick={async () => setInspect(await call("docker_inspect", { kind: "container", id: c.id }))}>Inspect</Button>
                      <Button size="icon" variant="ghost" title="Copier l'identifiant" onClick={() => { void navigator.clipboard.writeText(c.id); toast.success("Identifiant copié"); }}><Copy /></Button>
                      {c.state !== "running" && (
                        <Button size="icon" variant="ghost" title="Supprimer" onClick={() => runAction((y) => call("docker_remove", { kind: "container", id: c.id, confirmed: y, typedName: null }), { success: "Conteneur supprimé" }).then(() => refetch())}>
                          <Trash2 />
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      <Dialog open={!!logs} onClose={() => setLogs(null)} title={`Logs · ${logs?.name}`} wide>
        <Pre className="max-h-[65vh]">{logs?.text || "(vide)"}</Pre>
      </Dialog>
      <Dialog open={inspect != null} onClose={() => setInspect(null)} title="Inspect" wide>
        <Pre className="max-h-[65vh]">{JSON.stringify(inspect, null, 2)}</Pre>
      </Dialog>
    </Card>
  );
}

function Images() {
  const { data, isLoading, error, refetch } = useDocker<{ id: string; repository: string; tag: string; size: string; created_since: string; dangling: boolean }[]>("images");
  if (error) return <ErrorBox error={error} />;
  return (
    <Card>
      <CardHeader title={`${data?.length ?? "…"} image(s)`} description={`${data?.filter((i) => i.dangling).length ?? 0} image(s) orpheline(s)`} />
      {isLoading && <SkeletonRows />}
      <table className="table-base">
        <thead><tr><th>Dépôt</th><th>Tag</th><th>ID</th><th>Taille</th><th>Créée</th><th /></tr></thead>
        <tbody>
          {data?.map((i) => (
            <tr key={i.id + i.tag}>
              <td className="font-medium">{i.repository} {i.dangling && <Badge tone="warning">orpheline</Badge>}</td>
              <td>{i.tag}</td>
              <td className="mono text-muted-foreground">{i.id}</td>
              <td className="tabular-nums">{i.size}</td>
              <td className="text-muted-foreground">{i.created_since}</td>
              <td className="text-right">
                <Button size="icon" variant="ghost" title="Supprimer (refusé si utilisée)" onClick={() => runAction((y) => call("docker_remove", { kind: "image", id: i.id, confirmed: y, typedName: null }), { success: "Image supprimée" }).then(() => refetch())}>
                  <Trash2 />
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Volumes() {
  const { data, isLoading, error, refetch } = useDocker<{ name: string; driver: string; compose_project?: string; in_use: boolean; may_contain_database: boolean }[]>("volumes");
  if (error) return <ErrorBox error={error} />;
  return (
    <Card>
      <CardHeader title={`${data?.length ?? "…"} volume(s)`} description="Aucun volume n'est jamais supprimé automatiquement. Suppression : confirmation renforcée." />
      {isLoading && <SkeletonRows />}
      <table className="table-base">
        <thead><tr><th>Nom</th><th>Driver</th><th>Projet</th><th>Utilisation</th><th /></tr></thead>
        <tbody>
          {data?.map((v) => (
            <tr key={v.name}>
              <td className="mono">{v.name} {v.may_contain_database && <Badge tone="warning">base de données possible</Badge>}</td>
              <td>{v.driver}</td>
              <td>{v.compose_project ?? "—"}</td>
              <td>{v.in_use ? <Badge tone="success">utilisé</Badge> : <Badge>inutilisé</Badge>}</td>
              <td className="text-right">
                <Button
                  size="icon"
                  variant="ghost"
                  title="Supprimer définitivement"
                  onClick={async () => {
                    const ok = await confirmAction({ title: "Supprimer le volume", message: `Toutes les données du volume « ${v.name} » seront définitivement perdues.${v.may_contain_database ? "\n\n⚠ Ce volume semble contenir une base de données." : ""}`, typed: v.name, danger: true });
                    if (!ok) return;
                    await runAction(() => call("docker_remove", { kind: "volume", id: v.name, confirmed: true, typedName: v.name }), { success: "Volume supprimé" });
                    refetch();
                  }}
                >
                  <Trash2 />
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Networks() {
  const { data, isLoading, error, refetch } = useDocker<{ id: string; name: string; driver: string; scope: string }[]>("networks");
  if (error) return <ErrorBox error={error} />;
  return (
    <Card>
      <CardHeader title={`${data?.length ?? "…"} réseau(x)`} />
      {isLoading && <SkeletonRows />}
      <table className="table-base">
        <thead><tr><th>Nom</th><th>Driver</th><th>Portée</th><th>ID</th><th /></tr></thead>
        <tbody>
          {data?.map((n) => (
            <tr key={n.id}>
              <td className="font-medium">{n.name}</td>
              <td>{n.driver}</td>
              <td>{n.scope}</td>
              <td className="mono text-muted-foreground">{n.id}</td>
              <td className="text-right">
                {!["bridge", "host", "none"].includes(n.name) && (
                  <Button size="icon" variant="ghost" title="Supprimer le réseau" onClick={() => runAction((y) => call("docker_remove", { kind: "network", id: n.name, confirmed: y, typedName: null }), { success: "Réseau supprimé" }).then(() => refetch())}>
                    <Trash2 />
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Cleanup() {
  const { data, isLoading, error, refetch } = useDocker<{ kind: string; total: string; active: string; size: string; reclaimable: string }[]>("df");
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [out, setOut] = useState<string[] | null>(null);
  const targets = Object.entries(sel).filter(([, v]) => v).map(([k]) => k);
  if (error) return <ErrorBox error={error} />;
  return (
    <Card>
      <CardHeader title="Simulation de nettoyage" description="Espace récupérable calculé par Docker. Rien n'est supprimé sans votre confirmation ; les volumes ne sont jamais inclus." />
      {isLoading && <SkeletonRows />}
      <table className="table-base">
        <thead><tr><th>Type</th><th>Total</th><th>Actifs</th><th>Taille</th><th>Récupérable</th></tr></thead>
        <tbody>
          {data?.map((d) => (
            <tr key={d.kind}><td className="font-medium">{d.kind}</td><td>{d.total}</td><td>{d.active}</td><td>{d.size}</td><td className="text-warning">{d.reclaimable}</td></tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap items-center gap-4 border-t p-4">
        {[["stopped_containers", "Conteneurs arrêtés"], ["dangling_images", "Images orphelines"], ["build_cache", "Cache de build"]].map(([id, label]) => (
          <label key={id} className="flex items-center gap-2">
            <input type="checkbox" checked={!!sel[id!]} onChange={(e) => setSel({ ...sel, [id!]: e.target.checked })} /> {label}
          </label>
        ))}
        <Button
          variant="danger"
          className="ml-auto"
          disabled={!targets.length}
          onClick={async () => {
            const r = await runAction<string[]>((y) => call("docker_prune", { targets, confirmed: y }), { title: "Nettoyage Docker" });
            if (r) setOut(r);
            refetch();
          }}
        >
          Nettoyer la sélection
        </Button>
      </div>
      {out && <Pre className="m-4">{out.join("\n\n")}</Pre>}
    </Card>
  );
}
