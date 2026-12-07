import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Copy, Download, FolderGit2, FolderOpen, Play, Plus, RotateCw, Search, Square, Stethoscope, Trash2, Wrench } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { LifecycleView } from "@/components/Reports";
import { useProjects } from "@/components/Topbar";
import { Badge, Button, Card, CardHeader, Dialog, Dot, Empty, ErrorBox, Input, Label, PageHeader, Pre, Select, SkeletonRows, StatusBadge, Tabs, Textarea } from "@/components/ui";
import { confirmAction, runAction } from "@/lib/actions";
import { call, errorMessage } from "@/lib/api";
import { PathInput } from "@/components/PathInput";
import { useApp } from "@/lib/store";
import type { DoctorReport, LifecycleReport, ProjectConfig, ProjectItem, WslStatus } from "@/lib/types";
import { cn, relativeTime } from "@/lib/utils";

export function ProjectsPage() {
  const { data, isLoading, error, refetch } = useProjects();
  const { projectDetail, openProject } = useApp();
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState(false);
  const list = useMemo(() => (data ?? []).filter((p) => `${p.config.project.name} ${p.slug} ${p.config.project.tags.join(" ")}`.toLowerCase().includes(filter.toLowerCase())), [data, filter]);
  const selected = data?.find((p) => p.slug === projectDetail) ?? null;

  useEffect(() => {
    if (!projectDetail && data?.[0]) openProject(data[0].slug);
  }, [data, projectDetail, openProject]);

  return (
    <div className="flex h-[calc(100vh-3rem)]">
      <div className="flex w-72 shrink-0 flex-col border-r">
        <div className="flex items-center gap-2 p-3">
          <div className="relative flex-1">
            <Search className="absolute left-2 top-2 size-4 text-muted-foreground" />
            <Input className="pl-7" placeholder="Filtrer…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
          <Button size="icon" onClick={() => setAdding(true)} aria-label="Ajouter un projet" title="Ajouter un projet">
            <Plus />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-2 pb-2">
          {isLoading && <SkeletonRows />}
          {error && <ErrorBox error={error} onRetry={() => refetch()} />}
          {data && !data.length && (
            <Empty icon={<FolderGit2 />} title="Aucun projet" description="Ajoutez un projet existant : DevPilot détecte Symfony, Docker Compose, Node.js…" action={<Button onClick={() => setAdding(true)}><Plus /> Ajouter un projet</Button>} />
          )}
          {list.map((p) => (
            <button key={p.slug} onClick={() => openProject(p.slug)} className={cn("mb-0.5 flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left", p.slug === projectDetail ? "bg-muted" : "hover:bg-muted/50")}>
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md text-[12px] font-semibold text-white" style={{ background: p.config.project.color ?? "hsl(var(--accent))" }}>
                {p.config.project.name.slice(0, 1).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{p.config.project.name}</div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {p.config.project.environment === "wsl" ? `WSL · ${p.config.project.distribution ?? ""}` : "Windows"} · {p.config.project.tags.join(", ")}
                </div>
              </div>
              <Dot tone={p.running ? "success" : "neutral"} />
            </button>
          ))}
        </div>
      </div>
      <div className="min-w-0 flex-1 overflow-auto">{selected ? <ProjectDetail key={selected.slug} item={selected} /> : data?.length ? null : <div />}</div>
      {adding && <AddProjectDialog onClose={() => setAdding(false)} />}
    </div>
  );
}

function ProjectDetail({ item }: { item: ProjectItem }) {
  const qc = useQueryClient();
  const c = item.config;
  const [tab, setTab] = useState<"overview" | "config" | "doctor" | "services" | "processes">("overview");
  const [result, setResult] = useState<LifecycleReport[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { openProject } = useApp();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["projects"] });
    qc.invalidateQueries({ queryKey: ["overview"] });
  };

  const lifecycle = async (what: "start" | "stop" | "restart", dryRun = false) => {
    setBusy(what);
    const r = await runAction<LifecycleReport | LifecycleReport[]>(() =>
      what === "restart" ? call("restart_project", { slug: item.slug, taskId: null }) : call(what === "start" ? "start_project" : "stop_project", { slug: item.slug, dryRun, build: false, taskId: null }),
    );
    setBusy(null);
    if (r) setResult(Array.isArray(r) ? r : [r]);
    refresh();
  };

  return (
    <div>
      <PageHeader
        title={c.project.name}
        description={
          <span className="flex items-center gap-2">
            <code>{c.project.path}</code>
            <Badge tone={c.project.environment === "wsl" ? "accent" : "neutral"}>{c.project.environment === "wsl" ? `WSL · ${c.project.distribution ?? "défaut"}` : "Windows"}</Badge>
            {item.running && <Badge tone="success">démarré</Badge>}
            {item.archived && <Badge>archivé</Badge>}
          </span>
        }
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => lifecycle("start", true)} title="Voir les étapes sans rien exécuter">Simuler</Button>
            <Button loading={busy === "start"} onClick={() => lifecycle("start")}><Play /> Start</Button>
            <Button variant="secondary" loading={busy === "stop"} onClick={() => lifecycle("stop")}><Square /> Stop</Button>
            <Button variant="secondary" loading={busy === "restart"} onClick={() => lifecycle("restart")}><RotateCw /> Restart</Button>
          </>
        }
      />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "overview", label: "Vue d'ensemble" },
          { id: "config", label: "Configuration" },
          { id: "doctor", label: "Doctor" },
          ...(c.docker.enabled ? [{ id: "services" as const, label: "Services" }] : []),
          { id: "processes", label: "Processus" },
        ]}
      />
      <div className="p-6">
        {tab === "overview" && (
          <div className="grid gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader title="Composants" />
              <dl className="grid grid-cols-[140px_1fr] gap-y-2 p-4 text-[13px]">
                <dt className="text-muted-foreground">Type</dt><dd>{c.project.tags.join(", ") || "—"}</dd>
                <dt className="text-muted-foreground">URL locale</dt><dd>{c.project.url ? <button className="text-accent hover:underline" onClick={() => runAction(() => call("open_url", { url: c.project.url }))}>{c.project.url}</button> : "—"}</dd>
                <dt className="text-muted-foreground">Docker Compose</dt><dd>{c.docker.enabled ? `${c.docker.compose_files.join(", ")}${c.docker.services.length ? ` · ${c.docker.services.join(", ")}` : " · tous les services"}` : "non"}</dd>
                <dt className="text-muted-foreground">Symfony</dt><dd>{c.symfony.enabled ? `${c.symfony.execution}${c.symfony.service ? ` (${c.symfony.service})` : ""}${c.symfony.use_symfony_server ? " · symfony server" : ""}` : "non"}</dd>
                <dt className="text-muted-foreground">Messenger</dt><dd>{c.messenger.enabled ? c.messenger.transports.join(", ") : "non"}</dd>
                <dt className="text-muted-foreground">Front-end</dt><dd>{c.frontend.enabled ? `${c.frontend.package_manager}${c.frontend.script ? ` run ${c.frontend.script}` : ""} · ${c.frontend.execution}` : "non"}</dd>
                <dt className="text-muted-foreground">PHP / Node</dt><dd>{c.project.php_version ?? "—"} / {c.project.node_version ?? "—"}</dd>
                <dt className="text-muted-foreground">Ports</dt><dd>{c.project.ports.join(", ") || "—"}</dd>
                <dt className="text-muted-foreground">Qualité</dt><dd>{c.quality.tools.join(", ") || "—"}</dd>
                <dt className="text-muted-foreground">Mis à jour</dt><dd>{relativeTime(item.updated_at)}</dd>
              </dl>
            </Card>
            <Card>
              <CardHeader title="Actions" />
              <div className="grid grid-cols-2 gap-2 p-4">
                <Button variant="secondary" onClick={() => runAction(() => call("open_project", { slug: item.slug, target: "ide" }), { success: (n) => `${n} ouvert` })}>Ouvrir dans l'IDE</Button>
                <Button variant="secondary" onClick={() => runAction(() => call("open_project", { slug: item.slug, target: "terminal" }))}>Terminal</Button>
                <Button variant="secondary" onClick={() => runAction(() => call("open_project", { slug: item.slug, target: "folder" }))}><FolderOpen /> Explorateur</Button>
                <Button variant="secondary" onClick={() => setTab("doctor")}><Stethoscope /> Diagnostiquer</Button>
                <Button
                  variant="secondary"
                  onClick={async () => {
                    const r = await call<{ toml: string }>("get_project", { slug: item.slug });
                    await navigator.clipboard.writeText(r.toml);
                    toast.success("Configuration TOML copiée");
                  }}
                >
                  <Download /> Exporter (TOML)
                </Button>
                <Button
                  variant="secondary"
                  onClick={async () => {
                    const name = window.prompt("Nom du nouveau projet", `${c.project.name} (copie)`);
                    if (!name) return;
                    const r = await runAction<ProjectConfig>(() => call("duplicate_project", { slug: item.slug, name }), { success: "Projet dupliqué" });
                    refresh();
                    if (r) openProject(r.project.slug);
                  }}
                >
                  <Copy /> Dupliquer
                </Button>
                <Button variant="secondary" onClick={() => runAction(() => call("archive_project", { slug: item.slug, archived: !item.archived }), { success: item.archived ? "Projet restauré" : "Projet archivé" }).then(refresh)}>
                  <Archive /> {item.archived ? "Restaurer" : "Archiver"}
                </Button>
                <Button
                  variant="danger"
                  onClick={async () => {
                    const ok = await confirmAction({ title: "Supprimer la configuration", message: `La configuration « ${c.project.name} » sera supprimée de DevPilot.\nLes fichiers du projet ne sont jamais touchés.`, danger: true });
                    if (!ok) return;
                    await runAction(() => call("remove_project", { slug: item.slug }), { success: "Configuration supprimée" });
                    openProject(null);
                    refresh();
                  }}
                >
                  <Trash2 /> Supprimer
                </Button>
              </div>
            </Card>
          </div>
        )}
        {tab === "config" && <ConfigEditor slug={item.slug} onSaved={refresh} />}
        {tab === "doctor" && <DoctorView slug={item.slug} />}
        {tab === "services" && <ServicesView slug={item.slug} />}
        {tab === "processes" && <ProcessesView slug={item.slug} />}
      </div>
      <Dialog open={!!result} onClose={() => setResult(null)} title="Résultat" wide>
        {result && (
          <LifecycleView
            reports={result}
            onRerun={async (skip) => {
              setResult(null);
              setBusy("start");
              const r = await runAction<LifecycleReport>(() => call("start_project", { slug: item.slug, dryRun: false, build: false, skip, taskId: null }));
              setBusy(null);
              if (r) setResult([r]);
              refresh();
            }}
          />
        )}
      </Dialog>
    </div>
  );
}

function ConfigEditor({ slug, onSaved }: { slug: string; onSaved: () => void }) {
  const { data } = useQuery<{ toml: string }>({ queryKey: ["project", slug], queryFn: () => call("get_project", { slug }) });
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const value = text ?? data?.toml ?? "";
  return (
    <Card>
      <CardHeader
        title="Configuration TOML"
        description="Validée avant enregistrement. Ne stockez aucun secret ici : utilisez le Gestionnaire d'identifiants."
        actions={
          <>
            <Button variant="ghost" size="sm" disabled={text == null} onClick={() => { setText(null); setErr(null); }}>Annuler</Button>
            <Button
              size="sm"
              disabled={text == null}
              onClick={async () => {
                try {
                  await call("update_project", { slug, toml: value });
                  toast.success("Configuration enregistrée");
                  setText(null);
                  setErr(null);
                  onSaved();
                } catch (e) {
                  setErr(errorMessage(e));
                }
              }}
            >
              Enregistrer
            </Button>
          </>
        }
      />
      {err && <div className="border-b bg-danger/5 px-4 py-2 text-[12px] text-danger">{err}</div>}
      <Textarea className="min-h-[520px] rounded-none border-0" value={value} onChange={(e) => setText(e.target.value)} />
    </Card>
  );
}

function DoctorView({ slug }: { slug: string }) {
  const { data, isFetching, error, refetch } = useQuery<DoctorReport>({ queryKey: ["doctor", slug], queryFn: () => call("doctor", { slug }), staleTime: 0 });
  return (
    <Card>
      <CardHeader
        title="Project Doctor"
        description={data ? `${data.errors} erreur(s), ${data.warnings} avertissement(s) · ${data.environment}` : "Diagnostic en cours…"}
        icon={<Stethoscope />}
        actions={<Button size="sm" variant="secondary" loading={isFetching} onClick={() => refetch()}>Relancer</Button>}
      />
      {error && <ErrorBox error={error} />}
      {!data && isFetching && <SkeletonRows rows={8} />}
      <ul className="divide-y">
        {data?.checks.map((c, i) => (
          <li key={i} className="px-4 py-2.5">
            <div className="flex items-center gap-3">
              <StatusBadge status={c.status === "not_applicable" ? "n/a" : c.status} />
              <span className="w-48 shrink-0 font-medium">{c.title}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground" title={c.message}>{c.message}</span>
              {c.fix && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    const ok = await confirmAction({ title: "Appliquer la correction", message: `${c.solution ?? c.fix}\n\nAction : ${c.fix}`, danger: false });
                    if (!ok) return;
                    await runAction(() => call("run_fix", { slug, fix: c.fix, confirmed: true, taskId: null }), { success: (m) => String(m) });
                    refetch();
                  }}
                >
                  <Wrench /> Corriger
                </Button>
              )}
            </div>
            {c.status !== "ok" && (c.cause || c.solution) && (
              <div className="ml-[76px] mt-1 space-y-0.5 text-[12px] text-muted-foreground">
                {c.cause && <div>Cause probable : {c.cause}</div>}
                {c.solution && <div>Solution : {c.solution}</div>}
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ServicesView({ slug }: { slug: string }) {
  const { data, error, isFetching, refetch } = useQuery<{ services: { service: string; name: string; state: string; health: string; publishers: string[] }[]; dependencies: { service: string; depends_on: string[] }[] }>({
    queryKey: ["compose", slug],
    queryFn: () => call("compose_ps", { slug }),
    refetchInterval: 15_000,
  });
  const [logs, setLogs] = useState<string | null>(null);
  const act = async (action: string, services: string[]) => {
    await runAction(() => call("compose_action", { slug, action, services, taskId: null }), { success: `docker compose ${action} terminé` });
    refetch();
  };
  return (
    <Card>
      <CardHeader
        title="Services Docker Compose"
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={() => act("up", [])}>Up</Button>
            <Button size="sm" variant="secondary" onClick={() => act("stop", [])}>Stop</Button>
            <Button size="sm" variant="secondary" onClick={() => act("pull", [])}>Pull</Button>
            <Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}>Rafraîchir</Button>
          </>
        }
      />
      {error && <ErrorBox error={error} />}
      {data && !data.services.length && <Empty title="Aucun conteneur créé" description="Démarrez le projet ou lancez « Up »." />}
      {!!data?.services.length && (
        <table className="table-base">
          <thead>
            <tr><th>Service</th><th>Conteneur</th><th>État</th><th>Santé</th><th>Ports</th><th>Dépend de</th><th /></tr>
          </thead>
          <tbody>
            {data.services.map((s) => (
              <tr key={s.name}>
                <td className="font-medium">{s.service}</td>
                <td className="mono text-muted-foreground">{s.name}</td>
                <td><StatusBadge status={s.state} /></td>
                <td><StatusBadge status={s.health || null} /></td>
                <td className="mono">{s.publishers.join(", ")}</td>
                <td className="text-muted-foreground">{data.dependencies.find((d) => d.service === s.service)?.depends_on.join(", ")}</td>
                <td className="text-right">
                  <Button size="sm" variant="ghost" onClick={() => act("restart", [s.service])}>Restart</Button>
                  <Button size="sm" variant="ghost" onClick={() => act("build", [s.service])} title="Rebuild ciblé">Rebuild</Button>
                  <Button size="sm" variant="ghost" onClick={async () => setLogs(await call<string>("compose_logs", { slug, services: [s.service], tail: 300 }))}>Logs</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Dialog open={logs != null} onClose={() => setLogs(null)} title="Logs" wide>
        <Pre className="max-h-[60vh]">{logs || "(vide)"}</Pre>
      </Dialog>
    </Card>
  );
}

function ProcessesView({ slug }: { slug: string }) {
  const { data, refetch } = useQuery<{ id: string; name: string; project?: string; pid?: number; command: string; environment: string; state: string; exit_code?: number; started_at: string }[]>({
    queryKey: ["processes"],
    queryFn: () => call("processes_list"),
    refetchInterval: 5_000,
  });
  const [logs, setLogs] = useState<{ name: string; lines: string[] } | null>(null);
  const list = data?.filter((p) => p.project === slug) ?? [];
  return (
    <Card>
      <CardHeader title="Processus démarrés par DevPilot" description="Workers Messenger, serveur front et commandes en arrière-plan." />
      {!list.length ? (
        <Empty title="Aucun processus" description="Ils apparaissent au démarrage du projet depuis l'interface." />
      ) : (
        <table className="table-base">
          <thead><tr><th>Nom</th><th>PID</th><th>État</th><th>Environnement</th><th>Commande</th><th /></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td className="font-medium">{p.name}</td>
                <td className="mono">{p.pid ?? "—"}</td>
                <td><StatusBadge status={p.state} /> {p.exit_code != null && <span className="text-[11px] text-muted-foreground">code {p.exit_code}</span>}</td>
                <td>{p.environment}</td>
                <td className="mono max-w-[360px] truncate text-muted-foreground" title={p.command}>{p.command}</td>
                <td className="text-right">
                  <Button size="sm" variant="ghost" onClick={async () => setLogs({ name: p.name, lines: await call<string[]>("process_logs", { id: p.id, last: 500 }) })}>Logs</Button>
                  {p.state === "running" && <Button size="sm" variant="ghost" onClick={() => runAction(() => call("process_stop", { id: p.id }), { success: "Processus arrêté" }).then(() => refetch())}>Arrêter</Button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Dialog open={!!logs} onClose={() => setLogs(null)} title={`Logs · ${logs?.name ?? ""}`} wide>
        <Pre className="max-h-[60vh]">{logs?.lines.join("\n") || "(vide)"}</Pre>
      </Dialog>
    </Card>
  );
}

function AddProjectDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { openProject } = useApp();
  const [path, setPath] = useState("");
  const [env, setEnv] = useState<"windows" | "wsl">("windows");
  const [distro, setDistro] = useState("");
  const [scan, setScan] = useState<{ detection: { project_type: string; markers: string[]; notes: string[]; compose_services: string[]; env_keys: string[] }; toml: string } | null>(null);
  const [toml, setToml] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { data: wsl } = useQuery<WslStatus>({ queryKey: ["wsl"], queryFn: () => call("wsl_status") });

  useEffect(() => {
    if (!distro && wsl?.default) setDistro(wsl.default);
  }, [wsl, distro]);

  const analyse = async (target = path) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await call<typeof scan>("scan_project", { path: target.trim(), wsl: env === "wsl" ? distro : null });
      setScan(r);
      setToml(r!.toml);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const cfg = await call<ProjectConfig>("add_project", { toml });
      toast.success(`Projet « ${cfg.project.name} » ajouté`);
      qc.invalidateQueries({ queryKey: ["projects"] });
      openProject(cfg.project.slug);
      onClose();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      wide
      title="Ajouter un projet"
      description="DevPilot analyse les fichiers du projet (sans exécuter aucun script) et propose une configuration modifiable."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Annuler</Button>
          {scan ? <Button loading={busy} onClick={save}>Enregistrer le projet</Button> : <Button loading={busy} disabled={!path.trim()} onClick={() => analyse()}>Analyser</Button>}
        </>
      }
    >
      <div className="grid grid-cols-[1fr_160px_180px] gap-3">
        <div>
          <Label hint={env === "wsl" ? "chemin Linux (/home/…) ou \\\\wsl.localhost\\…" : "ex. C:\\Dev\\mon-projet"}>Dossier du projet</Label>
          <PathInput
            value={path}
            onChange={(v) => { setPath(v); setScan(null); }}
            onPicked={(v) => void analyse(v)}
            title="Choisir le dossier du projet"
            placeholder={env === "wsl" ? "/home/moi/projets/api" : "C:\\Dev\\mon-projet"}
            autoFocus
          />
        </div>
        <div>
          <Label>Environnement</Label>
          <Select className="w-full" value={env} onChange={(e) => { setEnv(e.target.value as "windows" | "wsl"); setScan(null); }}>
            <option value="windows">Windows natif</option>
            <option value="wsl" disabled={!wsl?.installed}>WSL2</option>
          </Select>
        </div>
        <div>
          <Label>Distribution</Label>
          <Select className="w-full" value={distro} disabled={env !== "wsl"} onChange={(e) => setDistro(e.target.value)}>
            {wsl?.distributions.filter((d) => d.name !== "docker-desktop").map((d) => <option key={d.name} value={d.name}>{d.name} ({d.state})</option>)}
          </Select>
        </div>
      </div>
      {err && <div className="mt-3 rounded-md border border-danger/30 bg-danger/5 p-2 text-[12px] text-danger">{err}</div>}
      {scan && (
        <div className="mt-4 grid grid-cols-[240px_1fr] gap-4">
          <div className="space-y-3 text-[12px]">
            <div><div className="text-muted-foreground">Type détecté</div><Badge tone="accent">{scan.detection.project_type}</Badge></div>
            <div><div className="text-muted-foreground">Fichiers détectés</div><div className="mt-1 flex flex-wrap gap-1">{scan.detection.markers.map((m) => <Badge key={m}>{m}</Badge>)}</div></div>
            {!!scan.detection.compose_services.length && <div><div className="text-muted-foreground">Services Compose</div>{scan.detection.compose_services.join(", ")}</div>}
            <div><div className="text-muted-foreground">Variables .env</div>{scan.detection.env_keys.length} (noms uniquement, valeurs non lues)</div>
            {scan.detection.notes.map((n, i) => <div key={i} className="rounded border border-warning/30 bg-warning/5 p-2">{n}</div>)}
          </div>
          <div>
            <Label hint="modifiable avant validation">Configuration proposée</Label>
            <Textarea rows={22} value={toml} onChange={(e) => setToml(e.target.value)} />
          </div>
        </div>
      )}
    </Dialog>
  );
}
