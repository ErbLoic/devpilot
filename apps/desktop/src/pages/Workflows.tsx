import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Play, Sparkles, Square, Workflow } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { WorkflowView } from "@/components/Reports";
import { Badge, Button, Card, CardHeader, Dialog, Empty, ErrorBox, PageHeader, Select, SkeletonRows, Tabs, Textarea } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call, errorMessage } from "@/lib/api";
import type { WorkflowReport } from "@/lib/types";
import { relativeTime } from "@/lib/utils";

interface Profile { name: string; projects: string[]; check_prerequisites: boolean; start_docker_desktop: boolean; start_projects: boolean; git_status: boolean; open_ide: boolean; open_browser: boolean; stop_docker_services: boolean }

export function WorkflowsPage() {
  const [tab, setTab] = useState<"workday" | "workflows">("workday");
  return (
    <div>
      <PageHeader title="Workflows" icon={<Workflow />} description="Workday et automatisations déclaratives (TOML). Toute exécution peut être simulée au préalable." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "workday", label: "Workday" }, { id: "workflows", label: "Workflows personnalisés" }]} />
      <div className="p-6">{tab === "workday" ? <Workday /> : <Workflows />}</div>
    </div>
  );
}

const TOGGLES: [keyof Profile, string][] = [
  ["check_prerequisites", "Vérifier les prérequis"],
  ["start_docker_desktop", "Démarrer Docker Desktop si nécessaire"],
  ["git_status", "Vérifier l'état Git"],
  ["start_projects", "Démarrer les projets (Compose, workers, front)"],
  ["open_ide", "Ouvrir l'IDE"],
  ["open_browser", "Ouvrir les URL locales"],
  ["stop_docker_services", "Stop : arrêter les services Docker des projets"],
];

function Workday() {
  const qc = useQueryClient();
  const { data: profiles, error } = useQuery<Profile[]>({ queryKey: ["workday-profiles"], queryFn: () => call("workday_profiles") });
  const { data: session, refetch } = useQuery<{ profile: string; started_at: string; projects: string[] } | null>({ queryKey: ["workday-status"], queryFn: () => call("workday_status") });
  const [name, setName] = useState<string | null>(null);
  const [report, setReport] = useState<WorkflowReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const profile = profiles?.find((p) => p.name === (name ?? profiles[0]?.name));

  const run = async (kind: "start" | "stop", dryRun: boolean) => {
    setBusy(kind + dryRun);
    const r = await runAction<{ report: WorkflowReport }>(() => call(kind === "start" ? "workday_start" : "workday_stop", { profile: profile?.name ?? null, dryRun, taskId: null }));
    setBusy(null);
    if (r) setReport(r.report);
    refetch();
    qc.invalidateQueries({ queryKey: ["overview"] });
  };

  const save = async (next: Profile) => {
    if (!profiles) return;
    const list = profiles.map((p) => (p.name === next.name ? next : p));
    try {
      await call("save_workday_profiles", { profiles: list });
      qc.setQueryData(["workday-profiles"], list);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  if (error) return <ErrorBox error={error} />;
  if (!profiles) return <SkeletonRows />;
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_420px]">
      <Card>
        <CardHeader
          title="Profil de journée"
          description={session ? `Journée « ${session.profile} » en cours depuis ${relativeTime(session.started_at)}` : "Aucune journée en cours"}
          actions={<Select value={profile?.name} onChange={(e) => setName(e.target.value)}>{profiles.map((p) => <option key={p.name}>{p.name}</option>)}</Select>}
        />
        {profile && (
          <div className="space-y-2 p-4">
            {TOGGLES.map(([k, label]) => (
              <label key={k} className="flex items-center gap-2">
                <input type="checkbox" checked={!!profile[k]} onChange={(e) => save({ ...profile, [k]: e.target.checked })} />
                {label}
              </label>
            ))}
            <p className="pt-2 text-[12px] text-muted-foreground">
              Projets : {profile.projects.length ? profile.projects.join(", ") : "tous les projets dont workday.include = true"}. DevPilot n'effectue jamais de git pull, composer update ni migration automatique.
            </p>
          </div>
        )}
      </Card>
      <Card className="p-4">
        <div className="space-y-2">
          <Button className="w-full" size="lg" loading={busy === "startfalse"} onClick={() => run("start", false)}><Sparkles /> Start Workday</Button>
          <Button className="w-full" variant="secondary" loading={busy === "starttrue"} onClick={() => run("start", true)}>Simuler le démarrage</Button>
          <div className="h-2" />
          <Button className="w-full" variant="secondary" size="lg" loading={busy === "stopfalse"} onClick={() => run("stop", false)}><Square /> Stop Workday</Button>
          <Button className="w-full" variant="ghost" loading={busy === "stoptrue"} onClick={() => run("stop", true)}>Simuler l'arrêt</Button>
        </div>
      </Card>
      <Dialog open={!!report} onClose={() => setReport(null)} title="Résumé" wide>{report && <WorkflowView report={report} />}</Dialog>
    </div>
  );
}

interface WfEntry { file: string; name: string; description: string; steps: number; error?: string }
interface Step { id: string; name?: string; type: string; [k: string]: unknown }

function Workflows() {
  const qc = useQueryClient();
  const { data, error } = useQuery<{ workflows: WfEntry[]; actions: [string, string][]; dir: string }>({ queryKey: ["workflows"], queryFn: () => call("workflows") });
  const [sel, setSel] = useState<string | null>(null);
  const [report, setReport] = useState<WorkflowReport | null>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <SkeletonRows />;
  const current = sel ?? data.workflows[0]?.file ?? null;
  return (
    <div className="grid gap-4 xl:grid-cols-[300px_1fr]">
      <Card>
        <CardHeader title="Workflows" description={data.dir} />
        <ul className="divide-y">
          {data.workflows.map((w) => (
            <li key={w.file}>
              <button className={`w-full px-4 py-2 text-left hover:bg-muted/50 ${current === w.file ? "bg-muted" : ""}`} onClick={() => setSel(w.file)}>
                <div className="font-medium">{w.name}</div>
                <div className="text-[11px] text-muted-foreground">{w.error ? <span className="text-danger">{w.error}</span> : `${w.steps} étape(s) · ${w.description}`}</div>
              </button>
            </li>
          ))}
        </ul>
        {!data.workflows.length && <Empty title="Aucun workflow" />}
      </Card>
      {current ? <WorkflowEditor key={current} name={current} actions={data.actions} onRun={setReport} onSaved={() => qc.invalidateQueries({ queryKey: ["workflows"] })} /> : <div />}
      <Dialog open={!!report} onClose={() => setReport(null)} title="Exécution" wide>{report && <WorkflowView report={report} />}</Dialog>
    </div>
  );
}

function WorkflowEditor({ name, actions, onRun, onSaved }: { name: string; actions: [string, string][]; onRun: (r: WorkflowReport) => void; onSaved: () => void }) {
  const { data, refetch } = useQuery<{ workflow: { name: string; step: Step[] }; toml: string }>({ queryKey: ["workflow", name], queryFn: () => call("workflow_get", { name }) });
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const toml = text ?? data?.toml ?? "";
  const steps: Step[] = (data?.workflow as unknown as { step?: Step[]; steps?: Step[] })?.step ?? (data?.workflow as unknown as { steps?: Step[] })?.steps ?? [];

  const save = async (content: string) => {
    try {
      await call("workflow_save", { toml: content });
      setText(null);
      setErr(null);
      toast.success("Workflow enregistré");
      refetch();
      onSaved();
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  /** Réorganisation graphique : déplace un bloc [[step]] dans le TOML. */
  const move = (idx: number, dir: -1 | 1) => {
    const blocks = toml.split(/(?=^\[\[step\]\])/m);
    const head = blocks[0]!.startsWith("[[step]]") ? "" : blocks.shift()!;
    const j = idx + dir;
    if (j < 0 || j >= blocks.length) return;
    [blocks[idx], blocks[j]] = [blocks[j]!, blocks[idx]!];
    const next = head + blocks.map((b) => (b.endsWith("\n") ? b : b + "\n")).join("");
    void save(next);
  };

  const exec = async (dryRun: boolean) => {
    const r = await runAction<WorkflowReport>(() => call("workflow_run", { name, dryRun, vars: {}, taskId: null }));
    if (r) onRun(r);
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title={data?.workflow.name ?? name}
          actions={
            <>
              <Button size="sm" variant="secondary" onClick={() => exec(true)}>Simuler</Button>
              <Button size="sm" onClick={() => exec(false)}><Play /> Exécuter</Button>
            </>
          }
        />
        <ol className="divide-y">
          {steps.map((s, i) => (
            <li key={s.id} className="flex items-center gap-3 px-4 py-2">
              <span className="w-5 text-right text-muted-foreground">{i + 1}</span>
              <Badge tone="accent">{s.type}</Badge>
              <span className="font-medium">{s.name || s.id}</span>
              <span className="truncate text-[12px] text-muted-foreground">{String(s.action ?? s.program ?? s.url ?? s.address ?? s.message ?? s.path ?? (s.seconds != null ? `${s.seconds}s` : ""))}</span>
              <span className="ml-auto flex gap-1">
                {s.parallel === true && <Badge>parallèle</Badge>}
                {s.continue_on_error === true && <Badge tone="warning">continue si erreur</Badge>}
                {s.if != null && <Badge>si {String(s.if)}</Badge>}
                <Button size="icon" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Monter"><ArrowUp /></Button>
                <Button size="icon" variant="ghost" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Descendre"><ArrowDown /></Button>
              </span>
            </li>
          ))}
        </ol>
      </Card>
      <Card>
        <CardHeader title="Définition TOML" actions={<Button size="sm" disabled={text == null} onClick={() => save(toml)}>Enregistrer</Button>} />
        {err && <div className="border-b bg-danger/5 px-4 py-2 text-[12px] text-danger">{err}</div>}
        <Textarea className="min-h-[320px] rounded-none border-0" value={toml} onChange={(e) => setText(e.target.value)} />
        <details className="border-t px-4 py-2 text-[12px] text-muted-foreground">
          <summary className="cursor-pointer">Types d'étapes et actions disponibles</summary>
          <p className="mt-2">Types : command, http, tcp, wait, notify, open_url, open_path, action. Options : parallel, depends_on, continue_on_error, retries, timeout_secs, if.</p>
          <ul className="mt-1 grid grid-cols-2 gap-x-4">{actions.map(([a, d]) => <li key={a}><code>{a}</code> — {d}</li>)}</ul>
        </details>
      </Card>
    </div>
  );
}
