import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Container, Cpu, FolderGit2, HardDrive, MemoryStick, Play, PlugZap, RefreshCw, Sparkles, Square, Stethoscope, FileText, Code2, SquareTerminal, Globe, RotateCw, FlaskConical, Eraser } from "lucide-react";
import { useState } from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, YAxis } from "recharts";
import { LifecycleView, WorkflowView } from "@/components/Reports";
import { Badge, Button, Card, CardHeader, Dialog, Dot, Empty, ErrorBox, PageHeader, Skeleton, Textarea } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call, inTauri } from "@/lib/api";
import { useApp } from "@/lib/store";
import type { LifecycleReport, Overview, WorkflowReport } from "@/lib/types";
import { formatBytes, formatDuration, relativeTime } from "@/lib/utils";

/** Historique CPU/RAM conservé en mémoire pendant la session (échantillons réels). */
const samples: { t: number; cpu: number; ram: number }[] = [];

export function OverviewPage() {
  const qc = useQueryClient();
  const { activeProject, setPage, openProject } = useApp();
  const { data, isLoading, error, refetch, isFetching } = useQuery<Overview>({
    queryKey: ["overview"],
    queryFn: async () => {
      const o = await call<Overview>("overview");
      samples.push({ t: Date.now(), cpu: Math.round(o.system.cpu_percent), ram: Math.round((o.system.memory_used / o.system.memory_total) * 100) });
      if (samples.length > 60) samples.shift();
      return o;
    },
    enabled: inTauri,
    refetchInterval: 15_000,
  });
  const [result, setResult] = useState<{ title: string; lifecycle?: LifecycleReport[]; workflow?: WorkflowReport } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["overview"] });
    qc.invalidateQueries({ queryKey: ["projects"] });
  };

  const quick = async (id: string) => {
    setBusy(id);
    try {
      if (id === "workday_start" || id === "workday_stop") {
        const r = await runAction<{ report: WorkflowReport }>(() => call(id, { profile: null, dryRun: false, taskId: null }));
        if (r) setResult({ title: id === "workday_start" ? "Journée démarrée" : "Journée terminée", workflow: r.report });
      } else if (!activeProject) {
        setPage("projects");
      } else if (id === "start" || id === "stop") {
        const r = await runAction<LifecycleReport>(() => call(id === "start" ? "start_project" : "stop_project", { slug: activeProject, dryRun: false, build: false, taskId: null }));
        if (r) setResult({ title: id === "start" ? "Démarrage" : "Arrêt", lifecycle: [r] });
      } else if (id === "restart") {
        const r = await runAction<LifecycleReport[]>(() => call("restart_project", { slug: activeProject, taskId: null }));
        if (r) setResult({ title: "Redémarrage", lifecycle: r });
      } else if (id === "tests") {
        await runAction<{ tool: string; success: boolean }[]>(() => call("quality", { slug: activeProject, tools: null, tests: true, taskId: null }), { success: (r) => r.map((x) => `${x.tool} : ${x.success ? "succès" : "échec"}`).join(" · ") });
      } else if (id === "cache") {
        await runAction((y) => call("symfony_console", { slug: activeProject, args: ["cache:clear"], confirmed: y, taskId: null }), { success: "Cache vidé" });
      } else {
        await runAction(() => call("open_project", { slug: activeProject, target: id }));
      }
    } finally {
      setBusy(null);
      refresh();
    }
  };

  if (!inTauri) return <ErrorBox error={new Error("Lancez DevPilot via l'application de bureau.")} />;
  if (error) return <ErrorBox error={error} onRetry={() => refetch()} />;

  const sys = data?.system;
  const ramPct = sys ? (sys.memory_used / sys.memory_total) * 100 : 0;
  const disk = sys?.disks.find((d) => d.mount.toUpperCase().startsWith("C:")) ?? sys?.disks[0];

  return (
    <div className="pb-8">
      <PageHeader
        title="Vue d'ensemble"
        description={data ? `${data.system.hostname ?? ""} · ${data.system.os ?? ""}` : "Chargement de l'état réel du poste…"}
        actions={
          <>
            <Button variant="secondary" onClick={async () => setReport((await call<{ markdown: string }>("report_daily", { days: null })).markdown)}>
              <FileText /> Daily report
            </Button>
            <Button variant="ghost" size="icon" onClick={refresh} aria-label="Rafraîchir">
              <RefreshCw className={isFetching ? "animate-spin" : ""} />
            </Button>
          </>
        }
      />
      <div className="space-y-4 px-6">
        {/* Actions rapides */}
        <Card className="flex flex-wrap items-center gap-2 p-3">
          <Button loading={busy === "workday_start"} onClick={() => quick("workday_start")}>
            <Sparkles /> Démarrer la journée
          </Button>
          <Button variant="secondary" loading={busy === "workday_stop"} onClick={() => quick("workday_stop")}>
            <Square /> Terminer la journée
          </Button>
          <div className="mx-1 h-6 w-px bg-border" />
          {activeProject ? (
            <>
              <Button variant="secondary" size="sm" loading={busy === "start"} onClick={() => quick("start")}><Play /> Start</Button>
              <Button variant="secondary" size="sm" loading={busy === "stop"} onClick={() => quick("stop")}><Square /> Stop</Button>
              <Button variant="secondary" size="sm" loading={busy === "restart"} onClick={() => quick("restart")}><RotateCw /> Restart</Button>
              <Button variant="ghost" size="sm" onClick={() => quick("ide")}><Code2 /> IDE</Button>
              <Button variant="ghost" size="sm" onClick={() => quick("terminal")}><SquareTerminal /> Terminal</Button>
              <Button variant="ghost" size="sm" onClick={() => quick("browser")}><Globe /> Navigateur</Button>
              <Button variant="ghost" size="sm" loading={busy === "tests"} onClick={() => quick("tests")}><FlaskConical /> Tests</Button>
              <Button variant="ghost" size="sm" loading={busy === "cache"} onClick={() => quick("cache")}><Eraser /> Clear cache</Button>
              <Button variant="ghost" size="sm" onClick={() => openProject(activeProject)}><Stethoscope /> Doctor</Button>
            </>
          ) : (
            <span className="text-[12px] text-muted-foreground">Sélectionnez un projet actif (barre supérieure) pour les actions de projet.</span>
          )}
        </Card>

        {/* Indicateurs */}
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <Stat icon={<FolderGit2 />} label="Projets" value={data?.projects} sub={data ? `${data.running_projects.length} démarré(s)` : undefined} onClick={() => setPage("projects")} />
          <Stat
            icon={<Container />}
            label="Conteneurs actifs"
            value={data?.containers_running ?? (data ? "—" : undefined)}
            sub={data ? (data.docker.daemon_running ? `${data.containers_unhealthy ?? 0} en erreur · ${data.containers_exited ?? 0} arrêté(s)` : "Docker arrêté") : undefined}
            tone={data && (data.containers_unhealthy ?? 0) > 0 ? "danger" : undefined}
            onClick={() => setPage("docker")}
          />
          <Stat icon={<Cpu />} label="CPU" value={sys ? `${sys.cpu_percent.toFixed(0)} %` : undefined} sub={sys ? `${sys.cpu_count} cœurs` : undefined} onClick={() => setPage("system")} />
          <Stat icon={<MemoryStick />} label="RAM" value={sys ? `${ramPct.toFixed(0)} %` : undefined} sub={sys ? `${formatBytes(sys.memory_used)} / ${formatBytes(sys.memory_total)}` : undefined} onClick={() => setPage("system")} />
        </div>

        <div className="grid gap-4 xl:grid-cols-3">
          <Card className="xl:col-span-2">
            <CardHeader title="Charge système" description={`${samples.length} échantillon(s) réel(s) depuis l'ouverture`} icon={<Cpu />} />
            <div className="h-40 p-2">
              {samples.length < 2 ? (
                <div className="flex h-full items-center justify-center text-[12px] text-muted-foreground">Collecte des mesures (toutes les 15 s)…</div>
              ) : (
                <ResponsiveContainer>
                  <AreaChart data={[...samples]}>
                    <YAxis domain={[0, 100]} hide />
                    <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", fontSize: 12 }} formatter={(v: number, n: string) => [`${v} %`, n === "cpu" ? "CPU" : "RAM"]} labelFormatter={() => ""} />
                    <Area dataKey="cpu" stroke="hsl(var(--accent))" fill="hsl(var(--accent) / 0.15)" isAnimationActive={false} />
                    <Area dataKey="ram" stroke="hsl(var(--success))" fill="hsl(var(--success) / 0.08)" isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </Card>
          <Card>
            <CardHeader title="Environnement" icon={<PlugZap />} />
            <div className="space-y-2.5 p-4 text-[13px]">
              {!data ? (
                <>
                  <Skeleton /> <Skeleton /> <Skeleton />
                </>
              ) : (
                <>
                  <Row label="Docker">
                    <Dot tone={data.docker.daemon_running ? "success" : data.docker.cli_installed ? "danger" : "neutral"} />
                    {data.docker.daemon_running ? `${data.docker.server_version} · compose ${data.docker.compose_version ?? "?"}` : data.docker.cli_installed ? "daemon arrêté" : "non installé"}
                  </Row>
                  {!data.docker.daemon_running && data.docker.desktop_installed && (
                    <Button size="sm" variant="secondary" onClick={() => runAction(() => call("docker_start_desktop"), { success: "Docker opérationnel" }).then(refresh)}>
                      Démarrer Docker Desktop
                    </Button>
                  )}
                  <Row label="WSL">
                    <Dot tone={data.wsl.installed ? "success" : "neutral"} />
                    {data.wsl.installed ? data.wsl.distributions.map((d) => `${d.name} (${d.state})`).join(", ") || "aucune distribution" : "non installé"}
                  </Row>
                  <Row label="Ports">{data.listening_ports} en écoute</Row>
                  {disk && (
                    <Row label="Disque">
                      <HardDrive className="size-3.5 text-muted-foreground" />
                      {formatBytes(disk.available)} libres / {formatBytes(disk.total)}
                    </Row>
                  )}
                  <Row label="Journée">{data.workday_active ? <Badge tone="success">en cours</Badge> : <span className="text-muted-foreground">inactif</span>}</Row>
                </>
              )}
            </div>
          </Card>
        </div>

        <div className="grid gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader title="Dernières commandes" icon={<SquareTerminal />} />
            {!data ? (
              <div className="p-4"><Skeleton /></div>
            ) : !data.recent_commands.length ? (
              <Empty title="Aucune commande exécutée" description="Les commandes lancées par DevPilot (GUI ou CLI) apparaîtront ici." />
            ) : (
              <ul className="divide-y">
                {data.recent_commands.map((h) => (
                  <li key={h.run_id} className="flex items-center gap-2 px-4 py-2">
                    <Dot tone={h.exit_code === 0 ? "success" : h.exit_code == null ? "neutral" : "danger"} />
                    <code className="min-w-0 flex-1 truncate">{h.command}</code>
                    <span className="text-[11px] text-muted-foreground">{h.project ?? ""}</span>
                    <span className="w-16 text-right text-[11px] text-muted-foreground">{formatDuration(h.duration_ms)}</span>
                    <span className="w-20 text-right text-[11px] text-muted-foreground">{relativeTime(h.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader title="Notifications importantes" icon={<PlugZap />} />
            {!data?.notifications.length ? (
              <Empty title="Rien à signaler" description="Pipelines, journée en cours et erreurs de services s'afficheront ici." />
            ) : (
              <ul className="divide-y">
                {data.notifications.map((n) => (
                  <li key={n.id} className="px-4 py-2">
                    <div className="flex items-center gap-2">
                      <Dot tone={n.level === "error" ? "danger" : n.level === "warning" ? "warning" : "success"} />
                      <span className="font-medium">{n.title}</span>
                      <span className="ml-auto text-[11px] text-muted-foreground">{relativeTime(n.at)}</span>
                    </div>
                    {n.body && <div className="pl-4 text-[12px] text-muted-foreground">{n.body}</div>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        {isLoading && <p className="text-center text-[12px] text-muted-foreground">Lecture de l'état Docker, WSL et système…</p>}
      </div>

      <Dialog open={!!result} onClose={() => setResult(null)} title={result?.title ?? ""} wide>
        {result?.lifecycle && <LifecycleView reports={result.lifecycle} />}
        {result?.workflow && <WorkflowView report={result.workflow} />}
      </Dialog>
      <Dialog
        open={report != null}
        onClose={() => setReport(null)}
        title="Daily report"
        description="Modifiable avant copie. Données locales et GitLab (si configuré)."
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

function Stat({ icon, label, value, sub, onClick, tone }: { icon: React.ReactNode; label: string; value?: React.ReactNode; sub?: string; onClick?: () => void; tone?: "danger" }) {
  return (
    <Card className="cursor-pointer p-4 transition-colors hover:border-accent/40" onClick={onClick}>
      <div className="flex items-center gap-2 text-[12px] text-muted-foreground [&_svg]:size-3.5">
        {icon}
        {label}
      </div>
      <div className={`mt-1.5 text-[22px] font-semibold tabular-nums ${tone === "danger" ? "text-danger" : ""}`}>{value ?? <Skeleton className="h-7 w-16" />}</div>
      <div className="text-[12px] text-muted-foreground">{sub ?? " "}</div>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
      <span className="flex min-w-0 items-center gap-1.5 truncate">{children}</span>
    </div>
  );
}

