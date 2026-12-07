import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Code2, Container, Cpu, FileText, FolderGit2, Globe, HardDrive, MemoryStick, Play, RefreshCw, Square, SquareTerminal, Sun } from "lucide-react";
import { useState } from "react";
import { LifecycleView, WorkflowView } from "@/components/Reports";
import { useProjects } from "@/components/Topbar";
import { Button, Card, Dialog, ErrorBox, PageHeader, Skeleton, Textarea } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call, inTauri } from "@/lib/api";
import { useApp } from "@/lib/store";
import type { LifecycleReport, Overview, WorkflowReport } from "@/lib/types";
import { cn, formatBytes, relativeTime } from "@/lib/utils";

interface Alert { id: string; tone: "danger" | "warning" | "info"; title: string; body?: string; action?: { label: string; run: () => void } }

export function OverviewPage() {
  const qc = useQueryClient();
  const { activeProject, setPage, openProject } = useApp();
  const { data: projects } = useProjects();
  const { data, error, refetch, isFetching } = useQuery<Overview>({ queryKey: ["overview"], queryFn: () => call<Overview>("overview"), enabled: inTauri, refetchInterval: 15_000 });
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
  const diskFreePct = disk ? (disk.available / disk.total) * 100 : 100;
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
  if (disk && diskFreePct < 10) {
    alerts.push({ id: "disk", tone: "warning", title: `Disque presque plein : ${formatBytes(disk.available)} libres`, action: { label: "Libérer de l'espace", run: () => setPage("docker") } });
  }
  for (const n of data?.notifications ?? []) {
    alerts.push({ id: String(n.id), tone: n.level === "error" ? "danger" : n.level === "warning" ? "warning" : "info", title: n.title, body: `${n.body ? `${n.body} · ` : ""}${relativeTime(n.at)}` });
  }

  return (
    <div className="pb-8">
      <PageHeader
        title="Vue d'ensemble"
        actions={
          <>
            <Button variant="ghost" size="sm" onClick={async () => setReport((await call<{ markdown: string }>("report_daily", { days: null })).markdown)}>
              <FileText /> Rapport du jour
            </Button>
            <Button variant="ghost" size="icon" onClick={refresh} aria-label="Rafraîchir">
              <RefreshCw className={isFetching ? "animate-spin" : ""} />
            </Button>
          </>
        }
      />
      <div className="mx-auto max-w-5xl space-y-4 px-6">
        <div className="grid gap-4 md:grid-cols-2">
          {/* Journée */}
          <Card className="flex items-center gap-4 p-5">
            <div className={cn("flex size-11 shrink-0 items-center justify-center rounded-full", data?.workday_active ? "bg-success/15 text-success" : "bg-muted text-muted-foreground")}>
              <Sun className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[12px] text-muted-foreground">Ma journée</div>
              <div className="font-semibold">{!data ? "…" : data.workday_active ? "En cours" : "Pas démarrée"}</div>
            </div>
            {data?.workday_active ? (
              <Button variant="secondary" loading={busy === "workday"} onClick={() => workday(false)}><Square /> Terminer</Button>
            ) : (
              <Button loading={busy === "workday"} disabled={!data} onClick={() => workday(true)}><Play /> Démarrer</Button>
            )}
          </Card>

          {/* Projet actif */}
          <Card className="flex items-center gap-4 p-5">
            <div className={cn("flex size-11 shrink-0 items-center justify-center rounded-full", currentRunning ? "bg-success/15 text-success" : "bg-muted text-muted-foreground")}>
              <FolderGit2 className="size-5" />
            </div>
            {current ? (
              <>
                <button className="min-w-0 flex-1 text-left" onClick={() => openProject(current.slug)} title="Ouvrir la fiche du projet">
                  <div className="text-[12px] text-muted-foreground">Projet actif · {currentRunning ? "démarré" : "arrêté"}</div>
                  <div className="truncate font-semibold hover:underline">{current.config.project.name}</div>
                </button>
                <span className="flex shrink-0 items-center gap-0.5">
                  <Button size="icon" variant="ghost" title="Ouvrir dans l'éditeur" aria-label="Ouvrir dans l'éditeur" onClick={() => runAction(() => call("open_project", { slug: current.slug, target: "ide" }))}><Code2 /></Button>
                  <Button size="icon" variant="ghost" title="Ouvrir le site" aria-label="Ouvrir le site" onClick={() => runAction(() => call("open_project", { slug: current.slug, target: "browser" }))}><Globe /></Button>
                  <Button size="icon" variant="ghost" title="Ouvrir un terminal" aria-label="Ouvrir un terminal" onClick={() => runAction(() => call("open_project", { slug: current.slug, target: "terminal" }))}><SquareTerminal /></Button>
                  {currentRunning ? (
                    <Button variant="secondary" className="ml-1" loading={busy === "project"} onClick={() => project(false)}><Square /> Arrêter</Button>
                  ) : (
                    <Button className="ml-1" loading={busy === "project"} onClick={() => project(true)}><Play /> Démarrer</Button>
                  )}
                </span>
              </>
            ) : (
              <>
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] text-muted-foreground">Projet actif</div>
                  <div className="font-semibold">Aucun</div>
                </div>
                <Button variant="secondary" onClick={() => setPage("projects")}>Choisir un projet</Button>
              </>
            )}
          </Card>
        </div>

        {/* À surveiller */}
        <Card>
          {!data ? (
            <div className="space-y-2 p-5"><Skeleton /><Skeleton className="w-2/3" /></div>
          ) : !alerts.length ? (
            <div className="flex items-center gap-3 p-5 text-[13px]">
              <CheckCircle2 className="size-5 text-success" />
              <span>Tout va bien, rien ne demande votre attention.</span>
            </div>
          ) : (
            <>
              <div className="px-5 pb-1 pt-4 text-[12px] font-medium text-muted-foreground">À surveiller</div>
              <ul className="divide-y">
                {alerts.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 px-5 py-2.5">
                    <AlertTriangle className={cn("size-4 shrink-0", a.tone === "danger" ? "text-danger" : a.tone === "warning" ? "text-warning" : "text-muted-foreground")} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{a.title}</span>
                      {a.body && <span className="block truncate text-[11px] text-muted-foreground">{a.body}</span>}
                    </span>
                    {a.action && <Button size="sm" variant="secondary" onClick={a.action.run}>{a.action.label}</Button>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>

        {/* État du poste, en une ligne */}
        <div className="flex flex-wrap gap-2">
          <Chip icon={<Container />} onClick={() => setPage("docker")} label={!data ? "…" : data.docker.daemon_running ? `${data.containers_running ?? 0} conteneur(s) en marche` : "Docker arrêté"} tone={data && !data.docker.daemon_running ? "warning" : undefined} />
          <Chip icon={<Cpu />} onClick={() => setPage("system")} label={sys ? `CPU ${sys.cpu_percent.toFixed(0)} %` : "…"} />
          <Chip icon={<MemoryStick />} onClick={() => setPage("system")} label={sys ? `RAM ${ramPct.toFixed(0)} %` : "…"} tone={ramPct > 90 ? "warning" : undefined} />
          {disk && <Chip icon={<HardDrive />} onClick={() => setPage("system")} label={`${formatBytes(disk.available)} libres`} tone={diskFreePct < 10 ? "warning" : undefined} />}
          <Chip icon={<FolderGit2 />} onClick={() => setPage("projects")} label={data ? `${data.projects} projet(s), ${data.running_projects.length} démarré(s)` : "…"} />
        </div>
      </div>

      <Dialog open={!!result} onClose={() => setResult(null)} title={result?.title ?? ""} wide>
        {result?.lifecycle && <LifecycleView reports={result.lifecycle} onRerun={(skip) => { setResult(null); void project(true, skip); }} />}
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

function Chip({ icon, label, onClick, tone }: { icon: React.ReactNode; label: string; onClick: () => void; tone?: "warning" }) {
  return (
    <button onClick={onClick} className={cn("flex items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-[12px] text-muted-foreground transition-colors hover:border-accent/40 hover:text-foreground [&_svg]:size-3.5", tone === "warning" && "border-warning/40 text-warning")}>
      {icon}
      {label}
    </button>
  );
}
