import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Container, Copy, FileJson, Pause, Play, RefreshCw, RotateCw, ScrollText, Search, Square, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, CardHeader, Dialog, Empty, ErrorBox, Input, MoreMenu, PageHeader, Pre, SkeletonRows, Tabs } from "@/components/ui";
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
        description={st ? (up ? `Docker est démarré (version ${st.server_version ?? "?"})` : st.error ?? "Docker indisponible") : "Détection…"}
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
          <Tabs value={tab} onChange={setTab} tabs={[{ id: "containers", label: "Conteneurs" }, { id: "cleanup", label: "Libérer de l'espace" }, { id: "images", label: "Images" }, { id: "volumes", label: "Volumes" }, { id: "networks", label: "Réseaux" }]} />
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

/** Ports publiés sur le poste : « 0.0.0.0:8080->80/tcp, [::]:8080->80/tcp » → [8080]. */
export function hostPorts(ports: string): number[] {
  const out = new Set<number>();
  for (const m of ports.matchAll(/:(\d+)->/g)) out.add(Number(m[1]));
  return [...out].sort((a, b) => a - b);
}

const STATE_DOT: Record<string, string> = { running: "bg-success", paused: "bg-warning", restarting: "bg-warning", exited: "bg-muted-foreground/40", created: "bg-muted-foreground/40", dead: "bg-danger" };
const OTHERS = "Autres conteneurs";

function Containers() {
  const { data, isLoading, error, refetch } = useDocker<C[]>("containers", 10_000);
  const { data: stats } = useDocker<{ id: string; name: string; cpu_percent: number; mem_usage: string }[]>("stats", 20_000);
  const [q, setQ] = useState("");
  const [showStopped, setShowStopped] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [logs, setLogs] = useState<{ name: string; text: string } | null>(null);
  const [inspect, setInspect] = useState<unknown>(null);
  const isIdle = (c: C) => c.state !== "running" && c.state !== "paused";
  const stopped = data?.filter(isIdle).length ?? 0;
  const groups = useMemo(() => {
    const m = new Map<string, C[]>();
    for (const c of data ?? []) {
      if (!showStopped && !q && isIdle(c)) continue;
      if (q && !`${c.name} ${c.image} ${c.compose_project ?? ""}`.toLowerCase().includes(q.toLowerCase())) continue;
      const k = c.compose_project ?? OTHERS;
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    return [...m.entries()].sort(([a], [b]) => (a === OTHERS ? 1 : b === OTHERS ? -1 : a.localeCompare(b)));
  }, [data, q, showStopped]);

  const act = async (ids: string[], action: string, label: string) => {
    setBusy(ids.join() + action);
    let ok = true;
    for (const id of ids) ok = (await runAction(() => call("docker_container_action", { id, action }))) !== undefined && ok;
    if (ok) toast.success(label);
    setBusy(null);
    void refetch();
  };

  if (error) return <ErrorBox error={error} onRetry={() => refetch()} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-64">
          <Search className="absolute left-2 top-2 size-4 text-muted-foreground" />
          <Input className="pl-7" placeholder="Rechercher un conteneur…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-muted-foreground">
          <input type="checkbox" checked={showStopped} onChange={(e) => setShowStopped(e.target.checked)} />
          Afficher les conteneurs arrêtés ({stopped})
        </label>
        <span className="ml-auto text-[12px] text-muted-foreground">{data ? `${data.length - stopped} en marche sur ${data.length}` : ""}</span>
      </div>
      {isLoading && <Card><SkeletonRows /></Card>}
      {data && !groups.length && (
        <Card>
          <Empty icon={<Container />} title={data.length ? "Aucun conteneur en marche" : "Aucun conteneur"} description={stopped ? "Cochez « Afficher les conteneurs arrêtés » pour les voir." : "Démarrez un projet pour lancer ses conteneurs."} />
        </Card>
      )}
      {groups.map(([project, list]) => {
        const running = list.filter((c) => c.state === "running");
        const idle = list.filter(isIdle);
        return (
          <Card key={project}>
            <div className="flex items-center gap-2 px-4 py-2.5">
              <span className="font-medium">{project}</span>
              <span className="text-[12px] text-muted-foreground">{running.length}/{list.length} en marche</span>
              <span className="ml-auto flex gap-1">
                {!!idle.length && <Button size="sm" variant="ghost" loading={busy === idle.map((c) => c.id).join() + "start"} onClick={() => act(idle.map((c) => c.id), "start", `${project} démarré`)}><Play /> Tout démarrer</Button>}
                {!!running.length && <Button size="sm" variant="ghost" loading={busy === running.map((c) => c.id).join() + "stop"} onClick={() => act(running.map((c) => c.id), "stop", `${project} arrêté`)}><Square /> Tout arrêter</Button>}
              </span>
            </div>
            <ul className="divide-y border-t">
              {list.map((c) => {
                const s = stats?.find((x) => c.id.startsWith(x.id.slice(0, 12)) || x.name === c.name);
                const ports = hostPorts(c.ports);
                const unhealthy = c.health === "unhealthy";
                const name = c.compose_service ?? c.name;
                return (
                  <li key={c.id} className="flex items-center gap-3 px-4 py-2">
                    <span className={`size-2 shrink-0 rounded-full ${unhealthy ? "bg-danger" : STATE_DOT[c.state] ?? "bg-muted-foreground/40"}`} title={c.status} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium" title={c.image}>{name}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {unhealthy ? <span className="text-danger">en erreur (healthcheck)</span> : c.status}
                        {s && c.state === "running" ? ` · ${s.cpu_percent.toFixed(0)} % CPU · ${s.mem_usage.split("/")[0]?.trim()}` : ""}
                      </span>
                    </span>
                    <span className="flex shrink-0 gap-1">
                      {ports.slice(0, 3).map((p) => (
                        <button key={p} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] hover:bg-accent/15 hover:text-accent" title={`Ouvrir http://localhost:${p}`} onClick={() => runAction(() => call("open_url", { url: `http://localhost:${p}` }))}>
                          :{p}
                        </button>
                      ))}
                    </span>
                    {c.state === "running" ? (
                      <Button size="sm" variant="ghost" className="w-24" loading={busy === c.id + "stop"} onClick={() => act([c.id], "stop", `${name} arrêté`)}><Square /> Arrêter</Button>
                    ) : c.state === "paused" ? (
                      <Button size="sm" variant="ghost" className="w-24" loading={busy === c.id + "unpause"} onClick={() => act([c.id], "unpause", `${name} repris`)}><Play /> Reprendre</Button>
                    ) : (
                      <Button size="sm" variant="ghost" className="w-24" loading={busy === c.id + "start"} onClick={() => act([c.id], "start", `${name} démarré`)}><Play /> Démarrer</Button>
                    )}
                    <Button size="icon" variant="ghost" title="Voir les logs" aria-label="Voir les logs" onClick={async () => setLogs({ name, text: await call<string>("docker_logs", { id: c.id, tail: 500 }) })}><ScrollText /></Button>
                    <MoreMenu
                      items={[
                        c.state === "running" && { label: "Redémarrer", icon: <RotateCw />, onClick: () => void act([c.id], "restart", `${name} redémarré`) },
                        c.state === "running" && { label: "Mettre en pause", icon: <Pause />, onClick: () => void act([c.id], "pause", `${name} en pause`) },
                        { label: "Détails techniques", icon: <FileJson />, onClick: async () => setInspect(await call("docker_inspect", { kind: "container", id: c.id })) },
                        { label: "Copier l'identifiant", icon: <Copy />, onClick: () => { void navigator.clipboard.writeText(c.id); toast.success("Identifiant copié"); } },
                        isIdle(c) && { label: "Supprimer", icon: <Trash2 />, danger: true, onClick: () => void runAction((y) => call("docker_remove", { kind: "container", id: c.id, confirmed: y, typedName: null }), { success: "Conteneur supprimé" }).then(() => refetch()) },
                      ]}
                    />
                  </li>
                );
              })}
            </ul>
          </Card>
        );
      })}
      <Dialog open={!!logs} onClose={() => setLogs(null)} title={`Logs · ${logs?.name}`} wide>
        <Pre className="max-h-[65vh]">{logs?.text || "(vide)"}</Pre>
      </Dialog>
      <Dialog open={inspect != null} onClose={() => setInspect(null)} title="Détails techniques" wide>
        <Pre className="max-h-[65vh]">{JSON.stringify(inspect, null, 2)}</Pre>
      </Dialog>
    </div>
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
      <CardHeader title="Libérer de l’espace disque" description="Cochez ce que vous voulez supprimer. Rien n’est supprimé sans votre confirmation, et vos volumes (données) ne sont jamais touchés." />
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
