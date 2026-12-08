import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Boxes, Code2, Container, Copy, Download, FlaskConical, FolderGit2, FolderOpen, Globe, Layers, Play, Plus, RotateCw, Search, Send, Square, SquareTerminal, Stethoscope, Trash2, Wrench } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { LifecycleView } from "@/components/Reports";
import { useProjects } from "@/components/Topbar";
import { Avatar, Badge, Button, Card, CardHeader, Dialog, Dot, Empty, ErrorBox, Input, Label, MoreMenu, Pre, Select, SkeletonRows, StatusBadge, Tabs } from "@/components/ui";
import { confirmAction, runAction } from "@/lib/actions";
import { call, errorMessage } from "@/lib/api";
import { PathInput } from "@/components/PathInput";
import { ProjectForm, type Detection, type FullConfig } from "@/components/ProjectForm";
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
  const running = data?.filter((p) => p.running).length ?? 0;

  useEffect(() => {
    if (!projectDetail && data?.[0]) openProject(data[0].slug);
  }, [data, projectDetail, openProject]);

  return (
    <div className="flex h-[calc(100vh-3rem)]">
      <div className="flex w-[280px] shrink-0 flex-col border-r bg-sidebar/40">
        <div className="flex items-center justify-between px-4 pb-2 pt-4">
          <div>
            <div className="font-display text-[15px] font-semibold tracking-tight">Projets</div>
            <div className="text-[11.5px] text-muted-foreground">{data ? `${data.length} projet(s) · ${running} démarré(s)` : "…"}</div>
          </div>
          <Button size="icon" className="h-8 w-8" onClick={() => setAdding(true)} aria-label="Ajouter un projet" title="Ajouter un projet">
            <Plus />
          </Button>
        </div>
        <div className="px-3 pb-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
            <Input className="pl-8" placeholder="Filtrer…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
        </div>
        <div className="min-h-0 flex-1 space-y-px overflow-auto px-2 pb-2">
          {isLoading && <SkeletonRows />}
          {error && <ErrorBox error={error} onRetry={() => refetch()} />}
          {data && !data.length && (
            <Empty
              icon={<FolderGit2 />}
              title="Aucun projet"
              description="Ajoutez un projet existant : DevPilot détecte Symfony, Docker Compose, Node.js…"
              action={
                <Button onClick={() => setAdding(true)}>
                  <Plus /> Ajouter un projet
                </Button>
              }
            />
          )}
          {data && !!data.length && !list.length && <div className="px-3 py-6 text-center text-[12px] text-muted-foreground">Aucun projet ne correspond.</div>}
          {list.map((p) => {
            const active = p.slug === projectDetail;
            return (
              <button
                key={p.slug}
                onClick={() => openProject(p.slug)}
                className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors", active ? "bg-muted shadow-[inset_0_0_0_1px_hsl(var(--border))]" : "hover:bg-muted/50")}
              >
                <Avatar name={p.config.project.name} color={p.config.project.color} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{p.config.project.name}</div>
                  <div className="truncate text-[11.5px] text-muted-foreground">
                    {p.config.project.environment === "wsl" ? `WSL · ${p.config.project.distribution ?? ""}` : "Windows"}
                    {p.config.project.tags.length ? ` · ${p.config.project.tags.join(", ")}` : ""}
                  </div>
                </div>
                <Dot tone={p.running ? "success" : "neutral"} pulse={p.running} />
              </button>
            );
          })}
        </div>
      </div>
      <div className="app-glow min-w-0 flex-1 overflow-auto">{selected ? <ProjectDetail key={selected.slug} item={selected} /> : data?.length ? null : <div />}</div>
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

  const open = (target: string) => runAction(() => call("open_project", { slug: item.slug, target }), target === "ide" ? { success: (n) => `${n} ouvert` } : undefined);

  const components = [
    { icon: <Container />, name: "Docker Compose", on: c.docker.enabled, detail: c.docker.enabled ? `${c.docker.compose_files.join(", ")}${c.docker.services.length ? ` · ${c.docker.services.join(", ")}` : " · tous les services"}` : "Non utilisé" },
    { icon: <Boxes />, name: "Symfony", on: c.symfony.enabled, detail: c.symfony.enabled ? `${c.symfony.execution}${c.symfony.service ? ` (${c.symfony.service})` : ""}${c.symfony.use_symfony_server ? " · symfony server" : ""}` : "Non utilisé" },
    { icon: <Send />, name: "Messenger", on: c.messenger.enabled, detail: c.messenger.enabled ? c.messenger.transports.join(", ") : "Non utilisé" },
    { icon: <Layers />, name: "Front-end", on: c.frontend.enabled, detail: c.frontend.enabled ? `${c.frontend.package_manager}${c.frontend.script ? ` run ${c.frontend.script}` : ""} · ${c.frontend.execution}` : "Non utilisé" },
  ];

  return (
    <div className="pb-10">
      <div className="flex items-start justify-between gap-4 px-6 pb-4 pt-6">
        <div className="flex min-w-0 items-center gap-3.5">
          <Avatar name={c.project.name} color={c.project.color} size="lg" />
          <div className="min-w-0">
            <h1 className="truncate text-[20px] font-semibold leading-tight tracking-tight">{c.project.name}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <Badge tone={item.running ? "success" : "neutral"}>
                <Dot tone={item.running ? "success" : "neutral"} pulse={item.running} />
                {item.running ? "démarré" : "arrêté"}
              </Badge>
              <Badge tone={c.project.environment === "wsl" ? "accent" : "neutral"}>{c.project.environment === "wsl" ? `WSL · ${c.project.distribution ?? "défaut"}` : "Windows"}</Badge>
              {item.archived && <Badge tone="warning">archivé</Badge>}
              <code className="truncate text-[11.5px] text-muted-foreground" title={c.project.path}>
                {c.project.path}
              </code>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {item.running ? (
            <>
              <Button variant="secondary" loading={busy === "restart"} onClick={() => lifecycle("restart")}>
                {busy !== "restart" && <RotateCw />} Restart
              </Button>
              <Button variant="secondary" loading={busy === "stop"} onClick={() => lifecycle("stop")}>
                {busy !== "stop" && <Square />} Stop
              </Button>
            </>
          ) : (
            <Button loading={busy === "start"} onClick={() => lifecycle("start")}>
              {busy !== "start" && <Play />} Start
            </Button>
          )}
          <MoreMenu
            variant="secondary"
            items={[
              { label: "Simuler le démarrage", icon: <FlaskConical />, onClick: () => void lifecycle("start", true) },
              !item.running && { label: "Restart", icon: <RotateCw />, onClick: () => void lifecycle("restart") },
              {
                label: "Exporter (TOML)",
                icon: <Download />,
                onClick: async () => {
                  const r = await call<{ toml: string }>("get_project", { slug: item.slug });
                  await navigator.clipboard.writeText(r.toml);
                  toast.success("Configuration TOML copiée");
                },
              },
              {
                label: "Dupliquer",
                icon: <Copy />,
                onClick: async () => {
                  const name = window.prompt("Nom du nouveau projet", `${c.project.name} (copie)`);
                  if (!name) return;
                  const r = await runAction<ProjectConfig>(() => call("duplicate_project", { slug: item.slug, name }), { success: "Projet dupliqué" });
                  refresh();
                  if (r) openProject(r.project.slug);
                },
              },
              { label: item.archived ? "Restaurer" : "Archiver", icon: <Archive />, onClick: () => void runAction(() => call("archive_project", { slug: item.slug, archived: !item.archived }), { success: item.archived ? "Projet restauré" : "Projet archivé" }).then(refresh) },
              {
                label: "Supprimer",
                icon: <Trash2 />,
                danger: true,
                onClick: async () => {
                  const ok = await confirmAction({ title: "Supprimer la configuration", message: `La configuration « ${c.project.name} » sera supprimée de DevPilot.\nLes fichiers du projet ne sont jamais touchés.`, danger: true });
                  if (!ok) return;
                  await runAction(() => call("remove_project", { slug: item.slug }), { success: "Configuration supprimée" });
                  openProject(null);
                  refresh();
                },
              },
            ]}
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-2 px-6 pb-4">
        <QuickOpen icon={<Code2 />} label="Éditeur" onClick={() => void open("ide")} />
        <QuickOpen icon={<SquareTerminal />} label="Terminal" onClick={() => void open("terminal")} />
        <QuickOpen icon={<FolderOpen />} label="Explorateur" onClick={() => void open("folder")} />
        {c.project.url && <QuickOpen icon={<Globe />} label={c.project.url.replace(/^https?:\/\//, "")} onClick={() => void runAction(() => call("open_url", { url: c.project.url }))} />}
        <QuickOpen icon={<Stethoscope />} label="Diagnostiquer" onClick={() => setTab("doctor")} />
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        className="px-5"
        tabs={[
          { id: "overview", label: "Vue d'ensemble" },
          { id: "config", label: "Réglages" },
          { id: "doctor", label: "Doctor" },
          ...(c.docker.enabled ? [{ id: "services" as const, label: "Services" }] : []),
          { id: "processes", label: "Processus" },
        ]}
      />
      <div className="p-6">
        {tab === "overview" && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
              {components.map((k) => (
                <div key={k.name} className={cn("rounded-xl border p-3.5 shadow-card", k.on ? "bg-card" : "bg-card/40")}>
                  <div className="flex items-center gap-2">
                    <span className={cn("flex size-7 items-center justify-center rounded-md [&_svg]:size-3.5", k.on ? "bg-accent/15 text-accent" : "bg-muted text-muted-foreground/60")}>{k.icon}</span>
                    <span className={cn("font-medium", !k.on && "text-muted-foreground")}>{k.name}</span>
                    {k.on && <span className="ml-auto size-1.5 rounded-full bg-success" title="Activé" />}
                  </div>
                  <div className="mt-2 truncate text-[12px] text-muted-foreground" title={k.detail}>
                    {k.detail}
                  </div>
                </div>
              ))}
            </div>
            <Card>
              <CardHeader title="Détails" icon={<Wrench />} />
              <dl className="grid grid-cols-[150px_1fr] gap-x-4 gap-y-2.5 p-4 text-[13px] [&_dt]:text-muted-foreground">
                <dt>Type</dt>
                <dd className="flex flex-wrap gap-1">{c.project.tags.length ? c.project.tags.map((t) => <Badge key={t}>{t}</Badge>) : "—"}</dd>
                <dt>URL locale</dt>
                <dd>
                  {c.project.url ? (
                    <button className="text-accent hover:underline" onClick={() => runAction(() => call("open_url", { url: c.project.url }))}>
                      {c.project.url}
                    </button>
                  ) : (
                    "—"
                  )}
                </dd>
                <dt>PHP / Node</dt>
                <dd>
                  {c.project.php_version ?? "—"} / {c.project.node_version ?? "—"}
                </dd>
                <dt>Ports</dt>
                <dd className="font-mono text-[12px]">{c.project.ports.join(", ") || "—"}</dd>
                <dt>Qualité</dt>
                <dd>{c.quality.tools.join(", ") || "—"}</dd>
                <dt>Mis à jour</dt>
                <dd>{relativeTime(item.updated_at)}</dd>
              </dl>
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

function QuickOpen({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex max-w-[260px] items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-[12px] text-muted-foreground shadow-sm transition-colors hover:border-input hover:text-foreground [&_svg]:size-3.5 [&_svg]:shrink-0">
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}

function ConfigEditor({ slug, onSaved }: { slug: string; onSaved: () => void }) {
  const { data, refetch } = useQuery<{ config: FullConfig }>({ queryKey: ["project", slug], queryFn: () => call("get_project", { slug }) });
  const [draft, setDraft] = useState<FullConfig | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const value = draft ?? data?.config;
  if (!value) return <Card><SkeletonRows /></Card>;
  return (
    <Card>
      <CardHeader
        title="Réglages du projet"
        description="Ne stockez aucun secret ici : utilisez le Gestionnaire d'identifiants."
        actions={
          <>
            <Button variant="ghost" size="sm" disabled={!draft} onClick={() => { setDraft(null); setErr(null); }}>Annuler</Button>
            <Button
              size="sm"
              disabled={!draft}
              onClick={async () => {
                try {
                  await call("update_project_config", { slug, config: value });
                  toast.success("Réglages enregistrés");
                  setDraft(null);
                  setErr(null);
                  void refetch();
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
      <div className="p-4">
        <ProjectForm value={value} onChange={setDraft} />
      </div>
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
  const [scan, setScan] = useState<{ detection: Detection & { proposal: FullConfig } } | null>(null);
  const [cfg, setCfg] = useState<FullConfig | null>(null);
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
      setCfg(r!.detection.proposal);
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
      const saved = await call<ProjectConfig>("add_project_config", { config: cfg });
      toast.success(`Projet « ${saved.project.name} » ajouté`);
      qc.invalidateQueries({ queryKey: ["projects"] });
      openProject(saved.project.slug);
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
      description={scan ? "Cochez ce que DevPilot doit gérer pour ce projet. Tout reste modifiable ensuite." : "Choisissez le dossier : DevPilot l'analyse (sans exécuter aucun script) et vous propose les réglages."}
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
      {scan && cfg && (
        <div className="mt-4">
          <ProjectForm value={cfg} onChange={setCfg} detection={scan.detection} />
        </div>
      )}
    </Dialog>
  );
}
