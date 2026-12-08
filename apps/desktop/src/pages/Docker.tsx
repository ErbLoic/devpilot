import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Box, Container, Copy, Database, FileJson, HardDrive, Layers, Pause, Play, RefreshCw, RotateCw, ScrollText, Search, Sparkles, Square, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Avatar, Badge, Button, Card, CardHeader, Dialog, Dot, Empty, ErrorBox, Input, MoreMenu, PageHeader, Pre, Skeleton, SkeletonRows, Switch, Tabs } from "@/components/ui";
import { useProjects } from "@/components/Topbar";
import { confirmAction, runAction } from "@/lib/actions";
import { call } from "@/lib/api";
import type { Container as C, DockerStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

type Tab = "containers" | "images" | "volumes" | "networks" | "cleanup";
type DfRow = { kind: string; total: string; active: string; size: string; reclaimable: string };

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
        description={st ? (up ? "Conteneurs, images et espace disque de vos projets" : st.error ?? "Docker indisponible") : "Détection…"}
        actions={
          <>
            {up && (
              <span className="mr-1 hidden items-center gap-1.5 md:flex">
                <Badge>Engine {st?.server_version ?? "?"}</Badge>
                {st?.compose_version && <Badge>Compose {st.compose_version}</Badge>}
              </span>
            )}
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
          <Summary onOpen={setTab} />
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

/** « 1.2GB », « 615MB (38%) » → octets (approximation suffisante pour un total affiché). */
function bytesOf(s: string | undefined): number {
  const m = /([\d.]+)\s*([KMGT]?B)/i.exec(s ?? "");
  if (!m) return 0;
  const mult: Record<string, number> = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };
  return Number(m[1]) * (mult[m[2]!.toUpperCase()] ?? 1);
}

function fmtBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(".", ",")} Go`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} Mo`;
  return n ? `${Math.round(n / 1e3)} ko` : "0 o";
}

function Summary({ onOpen }: { onOpen: (t: Tab) => void }) {
  const { data: cs } = useDocker<C[]>("containers", 10_000);
  const { data: images } = useDocker<{ dangling: boolean }[]>("images");
  const { data: volumes } = useDocker<{ in_use: boolean }[]>("volumes");
  const { data: df } = useDocker<DfRow[]>("df");
  const running = cs?.filter((c) => c.state === "running").length;
  const unhealthy = cs?.filter((c) => c.health === "unhealthy").length ?? 0;
  const reclaim = df ? df.filter((d) => !/volume/i.test(d.kind)).reduce((n, d) => n + bytesOf(d.reclaimable), 0) : null;
  const tiles: { id: Tab; icon: React.ReactNode; label: string; value: string | null; sub: string; tone?: "warning" | "danger" }[] = [
    { id: "containers", icon: <Box />, label: "Conteneurs", value: cs ? `${running}/${cs.length}` : null, sub: unhealthy ? `${unhealthy} en erreur` : "en marche", tone: unhealthy ? "danger" : undefined },
    { id: "images", icon: <Layers />, label: "Images", value: images ? String(images.length) : null, sub: `${images?.filter((i) => i.dangling).length ?? 0} orpheline(s)` },
    { id: "volumes", icon: <Database />, label: "Volumes", value: volumes ? String(volumes.length) : null, sub: `${volumes?.filter((v) => !v.in_use).length ?? 0} inutilisé(s)` },
    { id: "cleanup", icon: <HardDrive />, label: "Récupérable", value: reclaim == null ? null : fmtBytes(reclaim), sub: "images, cache, conteneurs", tone: reclaim != null && reclaim > 1e9 ? "warning" : undefined },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 px-6 pb-4 lg:grid-cols-4">
      {tiles.map((t) => (
        <button
          key={t.id}
          onClick={() => onOpen(t.id)}
          className={cn("flex items-center gap-3 rounded-xl border bg-card px-4 py-3 text-left shadow-card transition-colors hover:border-input", t.tone === "danger" && "border-danger/30", t.tone === "warning" && "border-warning/30")}
        >
          <span className={cn("grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4", t.tone === "danger" && "bg-danger/10 text-danger", t.tone === "warning" && "bg-warning/10 text-warning")}>{t.icon}</span>
          <span className="min-w-0">
            <span className="block text-[11.5px] text-muted-foreground">{t.label}</span>
            {t.value == null ? <Skeleton className="mt-1 h-5 w-14" /> : <span className="block font-display text-[19px] font-semibold leading-tight tabular-nums">{t.value}</span>}
            <span className={cn("block truncate text-[11px] text-muted-foreground", t.tone === "danger" && "text-danger", t.tone === "warning" && "text-warning")}>{t.sub}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

const OTHERS = "Autres conteneurs";

function stateTone(c: C): "success" | "warning" | "danger" | "neutral" {
  if (c.health === "unhealthy" || c.state === "dead") return "danger";
  if (c.state === "running") return "success";
  if (c.state === "paused" || c.state === "restarting") return "warning";
  return "neutral";
}

function Containers() {
  const { data, isLoading, error, refetch } = useDocker<C[]>("containers", 10_000);
  const { data: stats } = useDocker<{ id: string; name: string; cpu_percent: number; mem_usage: string }[]>("stats", 20_000);
  const { data: projects } = useProjects();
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
      <div className="flex flex-wrap items-center gap-4">
        <div className="relative w-72">
          <Search className="absolute left-2.5 top-2 size-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Rechercher un conteneur, une image…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <span className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
          <Switch checked={showStopped} onChange={setShowStopped} label="Afficher les conteneurs arrêtés" /> Afficher les arrêtés ({stopped})
        </span>
      </div>
      {isLoading && <Card><SkeletonRows /></Card>}
      {data && !groups.length && (
        <Card>
          <Empty icon={<Container />} title={data.length ? "Aucun conteneur en marche" : "Aucun conteneur"} description={stopped ? "Activez « Afficher les arrêtés » pour les voir." : "Démarrez un projet pour lancer ses conteneurs."} />
        </Card>
      )}
      {groups.map(([group, list]) => {
        const running = list.filter((c) => c.state === "running");
        const idle = list.filter(isIdle);
        const errors = list.filter((c) => c.health === "unhealthy").length;
        const project = projects?.find((p) => p.slug === group);
        return (
          <Card key={group} className="overflow-hidden">
            <div className="flex items-center gap-3 border-b bg-muted/30 px-4 py-2.5">
              {group === OTHERS ? (
                <span className="grid size-7 place-items-center rounded-lg bg-muted text-muted-foreground"><Box className="size-3.5" /></span>
              ) : (
                <Avatar name={project?.config.project.name ?? group} color={project?.config.project.color} size="sm" />
              )}
              <span className="min-w-0">
                <span className="block truncate font-medium">{project?.config.project.name ?? group}</span>
                <span className="block text-[11.5px] text-muted-foreground">
                  {running.length}/{list.length} en marche{group !== OTHERS && " · docker compose"}
                </span>
              </span>
              {!!errors && <Badge tone="danger">{errors} en erreur</Badge>}
              <span className="ml-auto flex gap-1">
                {!!idle.length && <Button size="sm" variant="ghost" loading={busy === idle.map((c) => c.id).join() + "start"} onClick={() => act(idle.map((c) => c.id), "start", `${group} démarré`)}><Play /> Tout démarrer</Button>}
                {!!running.length && <Button size="sm" variant="ghost" loading={busy === running.map((c) => c.id).join() + "stop"} onClick={() => act(running.map((c) => c.id), "stop", `${group} arrêté`)}><Square /> Tout arrêter</Button>}
              </span>
            </div>
            <ul className="divide-y">
              {list.map((c) => {
                const s = stats?.find((x) => c.id.startsWith(x.id.slice(0, 12)) || x.name === c.name);
                const ports = hostPorts(c.ports);
                const unhealthy = c.health === "unhealthy";
                const name = c.compose_service ?? c.name;
                const live = c.state === "running";
                return (
                  <li key={c.id} className={cn("group flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-muted/30", unhealthy && "bg-danger/[0.04]")}>
                    <span title={c.status}><Dot tone={stateTone(c)} pulse={live && !unhealthy} /></span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="truncate font-medium">{name}</span>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">{c.image}</span>
                      </span>
                      <span className="block truncate text-[11.5px] text-muted-foreground">
                        {unhealthy ? <span className="text-danger">Healthcheck en échec · {c.status}</span> : c.status}
                      </span>
                    </span>
                    {s && live && (
                      <span className="hidden w-32 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground lg:block">
                        {s.cpu_percent.toFixed(1).replace(".", ",")} % CPU
                        <span className="block">{s.mem_usage.split("/")[0]?.trim()}</span>
                      </span>
                    )}
                    <span className="flex w-28 shrink-0 justify-end gap-1">
                      {ports.slice(0, 3).map((p) => (
                        <button key={p} className="rounded-md border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] transition-colors hover:border-accent/40 hover:bg-accent/15 hover:text-accent" title={`Ouvrir http://localhost:${p}`} onClick={() => runAction(() => call("open_url", { url: `http://localhost:${p}` }))}>
                          :{p}
                        </button>
                      ))}
                    </span>
                    {live ? (
                      <Button size="sm" variant="ghost" className="w-24" loading={busy === c.id + "stop"} onClick={() => act([c.id], "stop", `${name} arrêté`)}><Square /> Arrêter</Button>
                    ) : c.state === "paused" ? (
                      <Button size="sm" variant="ghost" className="w-24" loading={busy === c.id + "unpause"} onClick={() => act([c.id], "unpause", `${name} repris`)}><Play /> Reprendre</Button>
                    ) : (
                      <Button size="sm" variant="ghost" className="w-24" loading={busy === c.id + "start"} onClick={() => act([c.id], "start", `${name} démarré`)}><Play /> Démarrer</Button>
                    )}
                    <Button size="icon" variant="ghost" title="Voir les logs" aria-label="Voir les logs" onClick={async () => setLogs({ name, text: await call<string>("docker_logs", { id: c.id, tail: 500 }) })}><ScrollText /></Button>
                    <MoreMenu
                      items={[
                        live && { label: "Redémarrer", icon: <RotateCw />, onClick: () => void act([c.id], "restart", `${name} redémarré`) },
                        live && { label: "Mettre en pause", icon: <Pause />, onClick: () => void act([c.id], "pause", `${name} en pause`) },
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

const TARGETS: { id: string; label: string; hint: string; df: string; icon: React.ReactNode }[] = [
  { id: "stopped_containers", label: "Conteneurs arrêtés", hint: "Les conteneurs à l'arrêt ; ils seront recréés au prochain démarrage.", df: "Containers", icon: <Box /> },
  { id: "dangling_images", label: "Images orphelines", hint: "Anciennes couches sans nom ni tag, laissées par les reconstructions.", df: "Images", icon: <Layers /> },
  { id: "build_cache", label: "Cache de build", hint: "Accélère les reconstructions ; il se reconstitue au besoin.", df: "Build Cache", icon: <Sparkles /> },
];

function Cleanup() {
  const { data, isLoading, error, refetch } = useDocker<DfRow[]>("df");
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [out, setOut] = useState<string[] | null>(null);
  const targets = Object.entries(sel).filter(([, v]) => v).map(([k]) => k);
  const gain = TARGETS.filter((t) => sel[t.id]).reduce((n, t) => n + bytesOf(data?.find((d) => d.kind === t.df)?.reclaimable), 0);
  if (error) return <ErrorBox error={error} />;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-3">
        {TARGETS.map((t) => {
          const row = data?.find((d) => d.kind === t.df);
          const on = !!sel[t.id];
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSel({ ...sel, [t.id]: !on })}
              className={cn("flex flex-col gap-3 rounded-xl border bg-card p-4 text-left shadow-card transition-colors hover:border-input", on && "border-accent/50 bg-accent/[0.06]")}
            >
              <span className="flex items-center gap-2">
                <span className={cn("grid size-8 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4", on && "bg-accent/15 text-accent")}>{t.icon}</span>
                <span className="font-medium">{t.label}</span>
                <span className="ml-auto" onClick={(e) => e.stopPropagation()}>
                  <Switch checked={on} onChange={(v) => setSel({ ...sel, [t.id]: v })} />
                </span>
              </span>
              {isLoading ? <Skeleton className="h-6 w-24" /> : <span className="font-display text-[20px] font-semibold tabular-nums">{row ? fmtBytes(bytesOf(row.reclaimable)) : "—"}</span>}
              <span className="text-[12px] leading-snug text-muted-foreground">{t.hint}</span>
            </button>
          );
        })}
      </div>
      <Card className="flex flex-wrap items-center gap-3 px-4 py-3">
        <span className="text-[12.5px] text-muted-foreground">
          {targets.length ? <>Environ <span className="font-medium text-foreground">{fmtBytes(gain)}</span> libérés. Vos volumes (données) ne sont jamais touchés.</> : "Choisissez ce que vous voulez nettoyer. Rien n'est supprimé sans votre confirmation."}
        </span>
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
          <Trash2 /> Nettoyer la sélection
        </Button>
      </Card>
      {out && <Pre>{out.join("\n\n")}</Pre>}
      <Card>
        <CardHeader title="Utilisation du disque par Docker" description="Résultat de « docker system df »." />
        {isLoading && <SkeletonRows rows={4} />}
        <table className="table-base">
          <thead><tr><th>Type</th><th>Total</th><th>Actifs</th><th>Taille</th><th>Récupérable</th></tr></thead>
          <tbody>
            {data?.map((d) => (
              <tr key={d.kind}><td className="font-medium">{d.kind}</td><td className="tabular-nums">{d.total}</td><td className="tabular-nums">{d.active}</td><td className="tabular-nums">{d.size}</td><td className="tabular-nums text-warning">{d.reclaimable}</td></tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
