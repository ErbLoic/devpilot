import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle, ArrowUpRight, CheckCircle2, Code2, Container, Cpu, FileText, FolderGit2, Globe, HardDrive, History, Info, MemoryStick, Play, RefreshCw, Square, SquareTerminal, Sun } from "lucide-react";
import { useState } from "react";
import { LifecycleView, WorkflowView } from "@/components/Reports";
import { useProjects } from "@/components/Topbar";
import { Avatar, Badge, Button, Card, Dialog, Dot, ErrorBox, Meter, PageHeader, Skeleton, Textarea } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call, inTauri } from "@/lib/api";
import { useApp } from "@/lib/store";
import type { LifecycleReport, Overview, WorkflowReport } from "@/lib/types";
import { cn, formatBytes, formatDuration, relativeTime } from "@/lib/utils";

interface Alert { id: string; tone: "danger" | "warning" | "info"; title: string; body?: string; action?: { label: string; run: () => void } }

function greeting(now = new Date()) {
  const h = now.getHours();
  const hello = h < 5 || h >= 18 ? "Bonsoir" : "Bonjour";
  const day = now.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  return `${hello} · ${day}`;
}

export function OverviewPage() {
  const qc = useQueryClient();
  const { activeProject, setPage, openProject } = useApp();
  const { data: projects } = useProjects();
  const { data, error, refetch, isFetching } = useQuery<Overview>({ queryKey: ["overview"], queryFn: () => call<Overview>("overview"), enabled: inTauri, refetchInterval: 15_000 });
  const { data: session } = useQuery<{ profile: string; started_at: string } | null>({ queryKey: ["workday-status"], queryFn: () => call("workday_status"), enabled: inTauri });
  const [result, setResult] = useState<{ title: string; lifecycle?: LifecycleReport[]; workflow?: WorkflowReport } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["overview"] });
    void qc.invalidateQueries({ queryKey: ["projects"] });
    void qc.invalidateQueries({ queryKey: ["workday-status"] });
  };

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const workday = (start: boolean) =>
    run("workday", async () => {
      const r = await runAction<{ report: WorkflowReport }>(() => call(start ? "workday_start" : "workday_stop", { profile: null, dryRun: false, taskId: null }));
      if (r) setResult({ title: start ? "Journée démarrée" : "Journée terminée", workflow: r.report });
    });

  const project = (start: boolean, skip: string[] = []) =>
    run("project", async () => {
      const r = await runAction<LifecycleReport>(() => call(start ? "start_project" : "stop_project", { slug: activeProject, dryRun: false, build: false, skip, taskId: null }));
      if (r) setResult({ title: start ? "Projet démarré" : "Projet arrêté", lifecycle: [r] });
    });

  if (!inTauri) return <ErrorBox error={new Error("Lancez DevPilot via l'application de bureau.")} />;
  if (error) return <ErrorBox error={error} onRetry={() => refetch()} />;

  const sys = data?.system;
  const ramPct = sys ? (sys.memory_used / sys.memory_total) * 100 : 0;
  const disk = sys?.disks.find((d) => d.mount.toUpperCase().startsWith("C:")) ?? sys?.disks[0];
  const diskUsedPct = disk ? 100 - (disk.available / disk.total) * 100 : 0;
  const current = projects?.find((p) => p.slug === activeProject);
  const currentRunning = !!activeProject && !!data?.running_projects.includes(activeProject);

  // Seulement ce qui demande une action : le reste est sur les pages dédiées.
  const alerts: Alert[] = [];
  if (data && !data.docker.daemon_running) {
    alerts.push({
      id: "docker",
      tone: "warning",
      title: data.docker.cli_installed ? "Docker est arrêté" : "Docker n'est pas installé",
      action: data.docker.desktop_installed ? { label: "Démarrer Docker", run: () => void runAction(() => call("docker_start_desktop"), { success: "Docker opérationnel" }).then(refresh) } : undefined,
    });
  }
  if ((data?.containers_unhealthy ?? 0) > 0) {
    alerts.push({ id: "unhealthy", tone: "danger", title: `${data!.containers_unhealthy} conteneur(s) en erreur`, action: { label: "Voir", run: () => setPage("docker") } });
  }
  if (disk && diskUsedPct > 90) {
    alerts.push({ id: "disk", tone: "warning", title: `Disque presque plein : ${formatBytes(disk.available)} libres`, action: { label: "Libérer de l'espace", run: () => setPage("docker") } });
  }
  for (const n of data?.notifications ?? []) {
    alerts.push({ id: String(n.id), tone: n.level === "error" ? "danger" : n.level === "warning" ? "warning" : "info", title: n.title, body: `${n.body ? `${n.body} · ` : ""}${relativeTime(n.at)}` });
  }

  return (
    <div className="pb-10">
      <PageHeader
        title="Vue d'ensemble"
        description={<span className="first-letter:uppercase">{greeting()}</span>}
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={async () => setReport((await call<{ markdown: string }>("report_daily", { days: null })).markdown)}>
              <FileText /> Rapport du jour
            </Button>
            <Button variant="ghost" size="icon" onClick={refresh} aria-label="Rafraîchir" title="Rafraîchir">
              <RefreshCw className={isFetching ? "animate-spin" : ""} />
            </Button>
          </>
        }
      />
      <div className="mx-auto max-w-6xl space-y-4 px-6">
        <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
          {/* Projet actif : la carte principale. */}
          <Card className={cn("relative overflow-hidden p-5", currentRunning && "border-success/30")}>
            {currentRunning && <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(500px_200px_at_0%_0%,hsl(var(--success)/0.10),transparent_70%)]" />}
            {current ? (
              <div className="relative flex h-full flex-col gap-4">
                <div className="flex items-start gap-3.5">
                  <Avatar name={current.config.project.name} color={current.config.project.color} size="lg" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[11.5px] font-medium uppercase tracking-[0.08em] text-muted-foreground">Projet actif</div>
                    <button className="group flex max-w-full items-center gap-1 text-left" onClick={() => openProject(current.slug)} title="Ouvrir la fiche du projet">
                      <span className="truncate font-display text-[20px] font-semibold tracking-tight">{current.config.project.name}</span>
                      <ArrowUpRight className="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                    </button>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge tone={currentRunning ? "success" : "neutral"}>
                        <Dot tone={currentRunning ? "success" : "neutral"} pulse={currentRunning} />
                        {currentRunning ? "Démarré" : "Arrêté"}
                      </Badge>
                      <Badge tone={current.config.project.environment === "wsl" ? "accent" : "neutral"}>{current.config.project.environment === "wsl" ? `WSL · ${current.config.project.distribution ?? "défaut"}` : "Windows"}</Badge>
                      {current.config.project.tags.slice(0, 3).map((t) => (
                        <Badge key={t}>{t}</Badge>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="mt-auto flex flex-wrap items-center gap-2">
                  {currentRunning ? (
                    <Button size="lg" variant="secondary" loading={busy === "project"} onClick={() => project(false)}>
                      {busy !== "project" && <Square />} Arrêter
                    </Button>
                  ) : (
                    <Button size="lg" loading={busy === "project"} onClick={() => project(true)}>
                      {busy !== "project" && <Play />} Démarrer
                    </Button>
                  )}
                  <Button variant="secondary" onClick={() => runAction(() => call("open_project", { slug: current.slug, target: "ide" }))}>
                    <Code2 /> Éditeur
                  </Button>
                  <Button variant="secondary" onClick={() => runAction(() => call("open_project", { slug: current.slug, target: "terminal" }))}>
                    <SquareTerminal /> Terminal
                  </Button>
                  {current.config.project.url && (
                    <Button variant="secondary" onClick={() => runAction(() => call("open_project", { slug: current.slug, target: "browser" }))} title={current.config.project.url}>
                      <Globe /> Site
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex h-full items-center gap-4">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-dashed text-muted-foreground">
                  <FolderGit2 className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">Aucun projet actif</div>
                  <div className="text-[12.5px] text-muted-foreground">Choisissez le projet sur lequel vous travaillez : il sera à portée de clic partout.</div>
                </div>
                <Button variant="secondary" onClick={() => setPage("projects")}>
                  Choisir un projet
                </Button>
              </div>
            )}
          </Card>

          {/* Ma journée */}
          <Card className="flex flex-col gap-4 p-5">
            <div className="flex items-start gap-3.5">
              <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-lg", data?.workday_active ? "bg-warning/15 text-warning" : "bg-muted text-muted-foreground")}>
                <Sun className="size-5" />
              </span>
              <div className="min-w-0">
                <div className="text-[11.5px] font-medium uppercase tracking-[0.08em] text-muted-foreground">Ma journée</div>
                <div className="font-display text-[20px] font-semibold tracking-tight">{!data ? "…" : data.workday_active ? "En cours" : "Pas démarrée"}</div>
                <div className="text-[12px] text-muted-foreground">
                  {data?.workday_active && session ? `Profil « ${session.profile} » · démarrée ${relativeTime(session.started_at)}` : "Docker, projets, éditeur : tout en un clic."}
                </div>
              </div>
            </div>
            <div className="mt-auto flex items-center gap-2">
              {data?.workday_active ? (
                <Button size="lg" variant="secondary" loading={busy === "workday"} onClick={() => workday(false)}>
                  {busy !== "workday" && <Square />} Terminer la journée
                </Button>
              ) : (
                <Button size="lg" loading={busy === "workday"} disabled={!data} onClick={() => workday(true)}>
                  {busy !== "workday" && <Play />} Démarrer la journée
                </Button>
              )}
              <Button variant="ghost" onClick={() => setPage("workflows")}>
                Profils
              </Button>
            </div>
          </Card>
        </div>

        {/* État du poste */}
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          <Tile
            icon={<Container />}
            label="Conteneurs"
            onClick={() => setPage("docker")}
            value={!data ? null : data.docker.daemon_running ? String(data.containers_running ?? 0) : "—"}
            sub={!data ? "" : data.docker.daemon_running ? `en marche${data.containers_unhealthy ? ` · ${data.containers_unhealthy} en erreur` : ""}` : "Docker arrêté"}
            tone={data && (!data.docker.daemon_running || (data.containers_unhealthy ?? 0) > 0) ? "warning" : undefined}
          />
          <Tile icon={<Cpu />} label="Processeur" onClick={() => setPage("system")} value={sys ? `${sys.cpu_percent.toFixed(0)} %` : null} sub={sys ? `${sys.cpu_count} cœurs` : ""} meter={sys?.cpu_percent} />
          <Tile icon={<MemoryStick />} label="Mémoire" onClick={() => setPage("system")} value={sys ? `${ramPct.toFixed(0)} %` : null} sub={sys ? `${formatBytes(sys.memory_used)} / ${formatBytes(sys.memory_total)}` : ""} meter={ramPct} />
          <Tile
            icon={<HardDrive />}
            label={disk ? `Disque ${disk.mount.replace(/\\$/, "")}` : "Disque"}
            onClick={() => setPage("system")}
            value={disk ? formatBytes(disk.available) : null}
            sub={disk ? `libres sur ${formatBytes(disk.total)}` : ""}
            meter={disk ? diskUsedPct : undefined}
          />
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          {/* À surveiller */}
          <Card className="flex flex-col">
            <SectionTitle icon={<AlertTriangle />} title="À surveiller" count={data ? alerts.length : undefined} />
            {!data ? (
              <div className="space-y-2 p-5">
                <Skeleton />
                <Skeleton className="w-2/3" />
              </div>
            ) : !alerts.length ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 px-5 py-10 text-center">
                <span className="flex size-10 items-center justify-center rounded-full bg-success/10 text-success">
                  <CheckCircle2 className="size-5" />
                </span>
                <span className="font-medium">Tout va bien</span>
                <span className="text-[12px] text-muted-foreground">Rien ne demande votre attention.</span>
              </div>
            ) : (
              <ul className="divide-y">
                {alerts.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 px-4 py-2.5">
                    <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-md [&_svg]:size-3.5", a.tone === "danger" ? "bg-danger/10 text-danger" : a.tone === "warning" ? "bg-warning/10 text-warning" : "bg-info/10 text-info")}>
                      {a.tone === "danger" ? <AlertCircle /> : a.tone === "warning" ? <AlertTriangle /> : <Info />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{a.title}</span>
                      {a.body && <span className="block truncate text-[11.5px] text-muted-foreground">{a.body}</span>}
                    </span>
                    {a.action && (
                      <Button size="sm" variant="secondary" onClick={a.action.run}>
                        {a.action.label}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {/* Activité récente */}
          <Card className="flex flex-col">
            <SectionTitle icon={<History />} title="Activité récente" action={<Button size="sm" variant="ghost" onClick={() => setPage("logs")}>Journaux</Button>} />
            {!data ? (
              <div className="space-y-2 p-5">
                <Skeleton />
                <Skeleton className="w-3/4" />
              </div>
            ) : !data.recent_commands.length ? (
              <div className="px-5 py-10 text-center text-[12.5px] text-muted-foreground">Aucune commande lancée récemment.</div>
            ) : (
              <ul className="divide-y">
                {data.recent_commands.slice(0, 6).map((c) => {
                  const ok = c.exit_code === 0;
                  const p = projects?.find((x) => x.slug === c.project);
                  return (
                    <li key={c.run_id} className="flex items-center gap-3 px-4 py-2">
                      <Dot tone={c.exit_code == null ? "neutral" : ok ? "success" : "danger"} />
                      <span className="min-w-0 flex-1">
                        <code className="block truncate text-[12px]">{c.command}</code>
                        <span className="block truncate text-[11.5px] text-muted-foreground">
                          {p?.config.project.name ?? c.project ?? "—"} · {c.environment} · {formatDuration(c.duration_ms)}
                          {!ok && c.exit_code != null && <span className="text-danger"> · code {c.exit_code}</span>}
                        </span>
                      </span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">{relativeTime(c.at)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <Dialog open={!!result} onClose={() => setResult(null)} title={result?.title ?? ""} wide>
        {result?.lifecycle && (
          <LifecycleView
            reports={result.lifecycle}
            onRerun={(skip) => {
              setResult(null);
              void project(true, skip);
            }}
          />
        )}
        {result?.workflow && <WorkflowView report={result.workflow} />}
      </Dialog>
      <Dialog
        open={report != null}
        onClose={() => setReport(null)}
        title="Rapport du jour"
        description="Modifiable avant copie. Données locales, GitHub et GitLab (si configurés)."
        wide
        footer={
          <Button
            onClick={() => {
              void navigator.clipboard.writeText(report ?? "");
              setReport(null);
            }}
          >
            Copier
          </Button>
        }
      >
        <Textarea rows={22} value={report ?? ""} onChange={(e) => setReport(e.target.value)} />
      </Dialog>
    </div>
  );
}

function SectionTitle({ icon, title, count, action }: { icon: React.ReactNode; title: string; count?: number; action?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 border-b px-4 py-2.5">
      <span className="text-muted-foreground [&_svg]:size-3.5">{icon}</span>
      <span className="font-semibold">{title}</span>
      {count != null && count > 0 && <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums text-muted-foreground">{count}</span>}
      {action && <span className="ml-auto -mr-1.5">{action}</span>}
    </div>
  );
}

function Tile({ icon, label, value, sub, meter, onClick, tone }: { icon: React.ReactNode; label: string; value: string | null; sub: string; meter?: number; onClick: () => void; tone?: "warning" }) {
  return (
    <button onClick={onClick} className={cn("group flex flex-col gap-2 rounded-xl border bg-card p-4 text-left shadow-card transition-colors hover:border-input", tone === "warning" && "border-warning/30")}>
      <span className="flex items-center gap-2 text-[12px] text-muted-foreground">
        <span className={cn("[&_svg]:size-3.5", tone === "warning" && "text-warning")}>{icon}</span>
        {label}
        <ArrowUpRight className="ml-auto size-3.5 opacity-0 transition-opacity group-hover:opacity-100" />
      </span>
      {value == null ? <Skeleton className="h-7 w-20" /> : <span className="font-display text-[24px] font-semibold leading-none tracking-tight tabular-nums">{value}</span>}
      {meter != null ? <Meter value={meter} className="mt-1" /> : <span className="mt-1 h-1.5" />}
      <span className={cn("truncate text-[11.5px] text-muted-foreground", tone === "warning" && "text-warning")}>{sub}</span>
    </button>
  );
}
