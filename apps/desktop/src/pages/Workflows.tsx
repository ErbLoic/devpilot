import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, FlaskConical, ListChecks, Moon, Pencil, Play, Sun, Sunrise, Workflow } from "lucide-react";
import { useProjects } from "@/components/Topbar";
import { useState } from "react";
import { toast } from "sonner";
import { WorkflowView } from "@/components/Reports";
import { Avatar, Badge, Button, Card, CardHeader, Dialog, Dot, Empty, ErrorBox, PageHeader, Select, SkeletonRows, Switch, Textarea } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call, errorMessage } from "@/lib/api";
import type { WorkflowReport } from "@/lib/types";
import { cn, relativeTime } from "@/lib/utils";

interface Profile { name: string; projects: string[]; check_prerequisites: boolean; start_docker_desktop: boolean; start_projects: boolean; git_status: boolean; open_ide: boolean; open_browser: boolean; stop_docker_services: boolean }

export function WorkflowsPage() {
  const [report, setReport] = useState<{ title: string; r: WorkflowReport } | null>(null);
  return (
    <div>
      <PageHeader title="Ma journée" icon={<Sun />} description="Lancez tout votre environnement de travail en un clic le matin, et arrêtez-le le soir." />
      <div className="mx-auto max-w-4xl space-y-4 p-6">
        <Workday onReport={(title, r) => setReport({ title, r })} />
        <Automations onReport={(title, r) => setReport({ title, r })} />
      </div>
      <Dialog open={!!report} onClose={() => setReport(null)} title={report?.title ?? ""} wide>
        {report && <WorkflowView report={report.r} />}
      </Dialog>
    </div>
  );
}

/** Étapes du démarrage, dans l'ordre, avec une phrase claire chacune. */
const STEPS: { key: keyof Profile; label: string; hint: string }[] = [
  { key: "check_prerequisites", label: "Vérifier les outils", hint: "Git, Docker, PHP… sont bien installés" },
  { key: "start_docker_desktop", label: "Démarrer Docker Desktop", hint: "seulement s'il n'est pas déjà lancé" },
  { key: "git_status", label: "Vérifier l'état Git", hint: "signale les modifications non commitées et les retards" },
  { key: "start_projects", label: "Démarrer les projets", hint: "conteneurs, workers et serveur front" },
  { key: "open_ide", label: "Ouvrir l'éditeur", hint: "sur le dossier de chaque projet" },
  { key: "open_browser", label: "Ouvrir les sites locaux", hint: "dans le navigateur" },
];

function Workday({ onReport }: { onReport: (title: string, r: WorkflowReport) => void }) {
  const qc = useQueryClient();
  const { data: profiles, error } = useQuery<Profile[]>({ queryKey: ["workday-profiles"], queryFn: () => call("workday_profiles") });
  const { data: session, refetch } = useQuery<{ profile: string; started_at: string; projects: string[] } | null>({ queryKey: ["workday-status"], queryFn: () => call("workday_status") });
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { data: projects } = useProjects();
  const profile = profiles?.find((p) => p.name === (name ?? session?.profile ?? profiles[0]?.name));

  const run = async (kind: "start" | "stop", dryRun: boolean) => {
    setBusy(kind + (dryRun ? "-sim" : ""));
    const r = await runAction<{ report: WorkflowReport }>(() => call(kind === "start" ? "workday_start" : "workday_stop", { profile: profile?.name ?? null, dryRun, taskId: null }));
    setBusy(null);
    if (r) onReport(dryRun ? "Simulation — rien n'a été lancé" : kind === "start" ? "Journée démarrée" : "Journée terminée", r.report);
    void refetch();
    void qc.invalidateQueries({ queryKey: ["overview"] });
  };

  const save = async (next: Profile) => {
    if (!profiles) return;
    const list = profiles.map((p) => (p.name === next.name ? next : p));
    qc.setQueryData(["workday-profiles"], list);
    try {
      await call("save_workday_profiles", { profiles: list });
    } catch (e) {
      toast.error(errorMessage(e));
      void qc.invalidateQueries({ queryKey: ["workday-profiles"] });
    }
  };

  if (error) return <Card><ErrorBox error={error} /></Card>;
  if (!profiles) return <Card><SkeletonRows rows={4} /></Card>;
  const running = !!session;
  const included = profile?.projects.length ? profile.projects : (projects ?? []).map((p) => p.slug);
  const order = STEPS.filter((s) => profile?.[s.key]);

  return (
    <>
      <Card className={cn("relative overflow-hidden", running && "border-warning/30")}>
        {running && <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(520px_220px_at_0%_0%,hsl(var(--warning)/0.12),transparent_70%)]" />}
        <div className="relative flex flex-wrap items-center gap-4 p-6">
          <div className={cn("flex size-14 items-center justify-center rounded-2xl", running ? "bg-warning/15 text-warning shadow-[0_0_30px_-6px_hsl(var(--warning)/0.6)]" : "bg-muted text-muted-foreground")}>
            {running ? <Sun className="size-7" /> : <Sunrise className="size-7" />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="font-display text-[22px] font-semibold tracking-tight">{running ? "Journée en cours" : "Journée pas encore démarrée"}</div>
            <div className="text-[12.5px] text-muted-foreground">
              {running ? `Démarrée ${relativeTime(session.started_at)} · profil « ${session.profile} » · ${session.projects.length} projet(s)` : `${order.length} étape(s) prête(s) à être lancée(s) en un clic.`}
            </div>
          </div>
          {running ? (
            <Button size="lg" variant="secondary" loading={busy === "stop"} onClick={() => run("stop", false)}>
              {busy !== "stop" && <Moon />} Terminer la journée
            </Button>
          ) : (
            <Button size="lg" loading={busy === "start"} onClick={() => run("start", false)}>
              {busy !== "start" && <Play />} Démarrer la journée
            </Button>
          )}
        </div>
        {!!included.length && (
          <div className="relative flex flex-wrap items-center gap-2 border-t px-6 py-3">
            <span className="mr-1 text-[11.5px] font-medium uppercase tracking-[0.08em] text-muted-foreground">Projets</span>
            {included.map((slug) => {
              const p = projects?.find((x) => x.slug === slug);
              return (
                <span key={slug} className="flex items-center gap-1.5 rounded-full border bg-card/70 py-0.5 pl-0.5 pr-2.5 text-[12px]">
                  <Avatar name={p?.config.project.name ?? slug} color={p?.config.project.color} size="sm" className="rounded-full" />
                  {p?.config.project.name ?? slug}
                  {p?.running && <Dot tone="success" />}
                </span>
              );
            })}
            {!profile?.projects.length && <span className="text-[11.5px] text-muted-foreground">(projets marqués « inclus dans la journée »)</span>}
          </div>
        )}
      </Card>

      {profile && (
        <Card>
          <CardHeader
            title="Au démarrage"
            icon={<ListChecks />}
            description="Les étapes activées s'exécutent dans cet ordre."
            actions={
              <>
                {profiles.length > 1 && (
                  <Select className="h-7 w-40" value={profile.name} onChange={(e) => setName(e.target.value)} aria-label="Profil">
                    {profiles.map((p) => (
                      <option key={p.name}>{p.name}</option>
                    ))}
                  </Select>
                )}
                <Button size="sm" variant="ghost" loading={!!busy?.endsWith("-sim")} disabled={!!busy && !busy.endsWith("-sim")} onClick={() => run(running ? "stop" : "start", true)} title="Voir ce qui sera fait, sans rien lancer">
                  {!busy?.endsWith("-sim") && <FlaskConical />} Simuler
                </Button>
              </>
            }
          />
          <ol className="px-5 py-3">
            {STEPS.map((s, i) => {
              const on = !!profile[s.key];
              const n = on ? order.indexOf(s) + 1 : null;
              return (
                <li key={s.key} className="relative flex items-center gap-3.5 py-2">
                  {i < STEPS.length - 1 && <span className="absolute left-[13px] top-9 h-[calc(100%-20px)] w-px bg-border" aria-hidden />}
                  <span className={cn("relative z-10 flex size-[27px] shrink-0 items-center justify-center rounded-full border text-[11.5px] font-semibold tabular-nums", on ? "border-accent/40 bg-accent/15 text-accent" : "bg-card text-muted-foreground/50")}>{n ?? "–"}</span>
                  <span className={cn("min-w-0 flex-1", !on && "opacity-60")}>
                    <span className="block font-medium">{s.label}</span>
                    <span className="block text-[11.5px] text-muted-foreground">{s.hint}</span>
                  </span>
                  <Switch checked={on} label={s.label} onChange={(v) => save({ ...profile, [s.key]: v })} />
                </li>
              );
            })}
          </ol>
          <div className="flex items-center gap-3.5 border-t px-5 py-3.5">
            <span className="flex size-[27px] shrink-0 items-center justify-center rounded-full border bg-card text-muted-foreground">
              <Moon className="size-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Le soir, arrêter les conteneurs des projets</span>
              <span className="block text-[11.5px] text-muted-foreground">libère la mémoire ; les données sont conservées</span>
            </span>
            <Switch checked={profile.stop_docker_services} label="Le soir, arrêter les conteneurs des projets" onChange={(v) => save({ ...profile, stop_docker_services: v })} />
          </div>
          <p className="border-t bg-card/40 px-5 py-2.5 text-[11.5px] text-muted-foreground">Jamais de git pull, de mise à jour ni de migration automatique.</p>
        </Card>
      )}
    </>
  );
}

interface WfEntry { file: string; name: string; description: string; steps: number; error?: string }
interface Step { id: string; name?: string; type: string; [k: string]: unknown }

/** Automatisations personnalisées : repliées par défaut, pour utilisateurs avancés. */
function Automations({ onReport }: { onReport: (title: string, r: WorkflowReport) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const { data, error } = useQuery<{ workflows: WfEntry[]; actions: [string, string][]; dir: string }>({ queryKey: ["workflows"], queryFn: () => call("workflows"), enabled: open });

  const exec = async (w: WfEntry, dryRun: boolean) => {
    const r = await runAction<WorkflowReport>(() => call("workflow_run", { name: w.file, dryRun, vars: {}, taskId: null }));
    if (r) onReport(dryRun ? `${w.name} — simulation` : w.name, r);
  };

  return (
    <Card>
      <button className="flex w-full items-center gap-3 px-5 py-3.5 text-left hover:bg-muted/30" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Workflow className="size-4 text-muted-foreground" />
        <span className="flex-1">
          <span className="block text-[13px] font-medium">Automatisations personnalisées</span>
          <span className="block text-[11px] text-muted-foreground">Pour aller plus loin : vos propres suites d'étapes (commandes, appels HTTP, actions DevPilot)</span>
        </span>
        {open ? <ChevronDown className="size-4 text-muted-foreground" /> : <ChevronRight className="size-4 text-muted-foreground" />}
      </button>
      {open && (
        <div className="border-t">
          {error && <ErrorBox error={error} />}
          {!data && !error && <SkeletonRows rows={3} />}
          {data && !data.workflows.length && (
            <Empty title="Aucune automatisation" description={<>Ajoutez un fichier <code>.toml</code> dans <code>{data.dir}</code> : une liste d'étapes exécutées dans l'ordre.</>} />
          )}
          {data && (
            <ul className="divide-y">
              {data.workflows.map((w) => (
                <li key={w.file} className="flex items-center gap-3 px-5 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{w.name}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">{w.error ? <span className="text-danger">{w.error}</span> : `${w.steps} étape(s)${w.description ? ` · ${w.description}` : ""}`}</span>
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(w.file)}><Pencil /> Modifier</Button>
                  <Button size="sm" variant="ghost" disabled={!!w.error} onClick={() => exec(w, true)}>Simuler</Button>
                  <Button size="sm" disabled={!!w.error} onClick={() => exec(w, false)}><Play /> Lancer</Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <Dialog open={!!editing} onClose={() => setEditing(null)} wide title="Modifier l'automatisation">
        {editing && data && <WorkflowEditor key={editing} name={editing} actions={data.actions} onSaved={() => qc.invalidateQueries({ queryKey: ["workflows"] })} />}
      </Dialog>
    </Card>
  );
}

function WorkflowEditor({ name, actions, onSaved }: { name: string; actions: [string, string][]; onSaved: () => void }) {
  const { data, refetch } = useQuery<{ workflow: { name: string; step?: Step[]; steps?: Step[] }; toml: string }>({ queryKey: ["workflow", name], queryFn: () => call("workflow_get", { name }) });
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showToml, setShowToml] = useState(false);
  const toml = text ?? data?.toml ?? "";
  const steps: Step[] = data?.workflow.step ?? data?.workflow.steps ?? [];

  const save = async (content: string) => {
    try {
      await call("workflow_save", { toml: content });
      setText(null);
      setErr(null);
      toast.success("Automatisation enregistrée");
      void refetch();
      onSaved();
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  /** Déplace un bloc [[step]] dans le TOML. */
  const move = (idx: number, dir: -1 | 1) => {
    const blocks = toml.split(/(?=^\[\[step\]\])/m);
    const head = blocks[0]!.startsWith("[[step]]") ? "" : blocks.shift()!;
    const j = idx + dir;
    if (j < 0 || j >= blocks.length) return;
    [blocks[idx], blocks[j]] = [blocks[j]!, blocks[idx]!];
    void save(head + blocks.map((b) => (b.endsWith("\n") ? b : b + "\n")).join(""));
  };

  if (!data) return <SkeletonRows rows={4} />;
  return (
    <div className="space-y-4">
      <div>
        <div className="mb-2 text-[12px] font-medium text-muted-foreground">Étapes, dans l'ordre d'exécution</div>
        <ol className="divide-y rounded-md border">
          {steps.map((s, i) => (
            <li key={s.id} className="flex items-center gap-3 px-3 py-2">
              <span className="w-5 text-right text-muted-foreground">{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{s.name || s.id}</span>
                <span className="block truncate text-[11px] text-muted-foreground">{s.type} · {String(s.action ?? s.program ?? s.url ?? s.address ?? s.message ?? s.path ?? (s.seconds != null ? `${s.seconds}s` : ""))}</span>
              </span>
              {s.parallel === true && <Badge>en parallèle</Badge>}
              {s.continue_on_error === true && <Badge tone="warning">continue si erreur</Badge>}
              <Button size="icon" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Monter"><ArrowUp /></Button>
              <Button size="icon" variant="ghost" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Descendre"><ArrowDown /></Button>
            </li>
          ))}
          {!steps.length && <li className="px-3 py-3 text-[12px] text-muted-foreground">Aucune étape.</li>}
        </ol>
      </div>

      <div>
        <button className="flex items-center gap-1 text-[12px] font-medium text-muted-foreground hover:text-foreground" onClick={() => setShowToml(!showToml)}>
          {showToml ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />} Modifier le fichier (TOML)
        </button>
        {showToml && (
          <Card className="mt-2">
            <CardHeader title="Définition" actions={<Button size="sm" disabled={text == null} onClick={() => save(toml)}>Enregistrer</Button>} />
            {err && <div className="border-b bg-danger/5 px-4 py-2 text-[12px] text-danger">{err}</div>}
            <Textarea className="min-h-[280px] rounded-none border-0 font-mono text-[12px]" value={toml} onChange={(e) => setText(e.target.value)} />
            <details className="border-t px-4 py-2 text-[12px] text-muted-foreground">
              <summary className="cursor-pointer">Aide : types d'étapes et actions disponibles</summary>
              <p className="mt-2">Types : command, http, tcp, wait, notify, open_url, open_path, action. Options : parallel, depends_on, continue_on_error, retries, timeout_secs, if.</p>
              <ul className="mt-1 grid grid-cols-2 gap-x-4">{actions.map(([a, d]) => <li key={a}><code>{a}</code> — {d}</li>)}</ul>
            </details>
          </Card>
        )}
      </div>
    </div>
  );
}
