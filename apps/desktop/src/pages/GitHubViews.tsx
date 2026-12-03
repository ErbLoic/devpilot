import { useQuery } from "@tanstack/react-query";
import { ExternalLink, GitPullRequest, Play, RotateCw, ScrollText, Ticket, XCircle } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card, CardHeader, Dialog, Empty, ErrorBox, Input, Pre, Select, SkeletonRows, StatusBadge, Textarea } from "@/components/ui";
import { ReviewDetail } from "@/components/ReviewDetail";
import { confirmAction, runAction } from "@/lib/actions";
import { call } from "@/lib/api";
import { useApp } from "@/lib/store";
import { relativeTime } from "@/lib/utils";

const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*[A-Za-z]", "g");

interface PR {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  html_url: string;
  user?: { login: string };
  labels: { name: string }[];
  head?: { ref: string };
  base?: { ref: string };
  updated_at: string;
  comments?: number;
  repository?: string;
}

export function GitHubPullRequests() {
  const { activeProject } = useApp();
  const [scope, setScope] = useState<"review" | "mine" | "assigned" | "all">(activeProject ? "all" : "review");
  const [state, setState] = useState("open");
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<number | null>(null);
  const { data, error, isFetching, refetch } = useQuery<PR[]>({
    queryKey: ["gh-prs", scope, state, activeProject],
    queryFn: () => call("github_prs", { slug: scope === "all" ? activeProject : null, scope, state }),
    enabled: scope !== "all" || !!activeProject,
  });
  return (
    <Card>
      <CardHeader
        title="Pull Requests"
        icon={<GitPullRequest />}
        actions={
          <>
            <Select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
              <option value="all">Projet actif</option>
              <option value="review">Revues demandées</option>
              <option value="mine">Les miennes</option>
              <option value="assigned">Assignées</option>
            </Select>
            <Select value={state} onChange={(e) => setState(e.target.value)}>
              <option value="open">Ouvertes</option>
              <option value="merged">Fusionnées</option>
              <option value="closed">Fermées</option>
              <option value="all">Toutes</option>
            </Select>
            <Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}>Rafraîchir</Button>
            {activeProject && <Button size="sm" onClick={() => setCreating(true)}>Nouvelle PR</Button>}
          </>
        }
      />
      {error && <ErrorBox error={error} />}
      {isFetching && !data && <SkeletonRows />}
      {data && !data.length && <Empty title="Aucune Pull Request" />}
      {!!data?.length && (
        <table className="table-base">
          <thead><tr><th>#</th><th>Titre</th><th>Branches</th><th>État</th><th>Activité</th><th /></tr></thead>
          <tbody>
            {data.map((p) => (
              <tr key={`${p.repository}-${p.number}`}>
                <td className="mono text-muted-foreground">#{p.number}</td>
                <td className="max-w-[420px]">
                  <button className="truncate text-left font-medium hover:text-accent disabled:hover:text-foreground" disabled={!activeProject || scope !== "all"} onClick={() => setDetail(p.number)}>{p.draft && <Badge className="mr-1">Draft</Badge>}{p.title}</button>
                  <div className="text-[11px] text-muted-foreground">{p.repository} · {p.user?.login}{p.comments != null ? ` · ${p.comments} commentaire(s)` : ""} {p.labels.map((l) => <Badge key={l.name} className="ml-1">{l.name}</Badge>)}</div>
                </td>
                <td className="mono text-[11px]">{p.head && p.base ? `${p.head.ref} → ${p.base.ref}` : ""}</td>
                <td><StatusBadge status={p.state === "open" ? "opened" : p.state} /></td>
                <td className="text-[11px] text-muted-foreground">{relativeTime(p.updated_at)}</td>
                <td className="whitespace-nowrap text-right">
                  {activeProject && scope === "all" && p.state === "open" && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => runAction(() => call("github_pr_action", { slug: activeProject, number: p.number, action: "approve", body: null, method: null, confirmed: false }), { success: "PR approuvée" })}>Approuver</Button>
                      <Button size="sm" variant="ghost" onClick={() => runAction((y) => call("github_pr_action", { slug: activeProject, number: p.number, action: "merge", body: null, method: "squash", confirmed: y }), { success: "PR fusionnée", title: "Fusion de la Pull Request (squash)" }).then(() => refetch())}>Fusionner…</Button>
                    </>
                  )}
                  <Button size="icon" variant="ghost" title="Ouvrir sur GitHub" onClick={() => runAction(() => call("open_url", { url: p.html_url }))}><ExternalLink /></Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {creating && activeProject && <CreatePr slug={activeProject} onClose={() => setCreating(false)} />}
      {detail != null && activeProject && <ReviewDetail forge="github" slug={activeProject} number={detail} onClose={() => { setDetail(null); refetch(); }} />}
    </Card>
  );
}

function CreatePr({ slug, onClose }: { slug: string; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [issue, setIssue] = useState("");
  const [draft, setDraft] = useState(true);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Créer une Pull Request"
      description="Branche courante du projet actif vers sa branche par défaut. La branche doit déjà être poussée."
      footer={
        <Button
          onClick={async () => {
            const r = await runAction((y) => call("github_create_pr", { slug, title: title || null, body: body || null, issue: issue ? Number(issue) : null, draft, confirmed: y }), { success: "Pull Request créée" });
            if (r) onClose();
          }}
        >
          Créer
        </Button>
      }
    >
      <div className="space-y-3">
        <Input placeholder="Titre (défaut : dernier commit)" value={title} onChange={(e) => setTitle(e.target.value)} />
        <Textarea rows={6} placeholder="Description" value={body} onChange={(e) => setBody(e.target.value)} className="font-sans text-[13px]" />
        <div className="flex items-center gap-3">
          <Input className="w-40" placeholder="Ticket lié (#)" value={issue} onChange={(e) => setIssue(e.target.value.replace(/\D/g, ""))} />
          <label className="flex items-center gap-2"><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Draft</label>
        </div>
      </div>
    </Dialog>
  );
}

interface Run { run: { id: number; name?: string; display_title?: string; head_branch?: string; head_sha: string; event: string; html_url: string; created_at: string }; status: string }
interface JobRow { job: { id: number; name: string; status: string; conclusion?: string; steps: { name: string; status: string; conclusion?: string }[] }; deployment: boolean }

export function GitHubActions({ slug }: { slug: string }) {
  const { data, error, isFetching, refetch } = useQuery<Run[]>({ queryKey: ["gh-runs", slug], queryFn: () => call("github_runs", { slug, branch: null }), refetchInterval: 30_000 });
  const [sel, setSel] = useState<number | null>(null);
  return (
    <div className="grid gap-4 xl:grid-cols-[440px_1fr]">
      <Card>
        <CardHeader title="GitHub Actions" description="Exécutions récentes" actions={<Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}>Rafraîchir</Button>} />
        {error && <ErrorBox error={error} />}
        {data && !data.length && <Empty title="Aucune exécution" description="Ce dépôt n'a pas de workflow GitHub Actions, ou il n'a jamais tourné." />}
        <ul className="divide-y">
          {data?.map(({ run, status }) => (
            <li key={run.id}>
              <button className={`flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-muted/50 ${sel === run.id ? "bg-muted" : ""}`} onClick={() => setSel(run.id)}>
                <StatusBadge status={status === "failure" ? "failed" : status === "in_progress" ? "running" : status} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{run.display_title ?? run.name}</div>
                  <div className="text-[11px] text-muted-foreground">{run.name} · {run.head_branch} · {run.event} · {relativeTime(run.created_at)}</div>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </Card>
      {sel ? <RunDetail slug={slug} run={data?.find((r) => r.run.id === sel)} id={sel} /> : <Card><Empty title="Sélectionnez une exécution" /></Card>}
    </div>
  );
}

function RunDetail({ slug, id, run }: { slug: string; id: number; run?: Run }) {
  const { data, refetch } = useQuery<JobRow[]>({ queryKey: ["gh-jobs", slug, id], queryFn: () => call("github_run_jobs", { slug, id }), refetchInterval: 15_000 });
  const [log, setLog] = useState<{ name: string; text: string } | null>(null);
  const act = async (action: string) => {
    if (data?.some((j) => j.deployment) && action !== "cancel") {
      const ok = await confirmAction({ title: "Workflow de déploiement", message: "Cette exécution contient un job de déploiement. DevPilot ne déclenche jamais de déploiement en production automatiquement.", typed: "deployer", danger: true });
      if (!ok) return;
      await runAction(() => call("github_run_action", { slug, action, id, confirmed: true }), { success: "Action envoyée" });
    } else {
      await runAction((y) => call("github_run_action", { slug, action, id, confirmed: y }), { success: "Action envoyée" });
    }
    refetch();
  };
  return (
    <Card>
      <CardHeader
        title={`#${id} ${run?.run.name ?? ""}`}
        description={run ? `${run.run.head_branch} · ${run.run.head_sha.slice(0, 8)}` : undefined}
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={() => act("rerun_failed")}><RotateCw /> Relancer les échecs</Button>
            <Button size="sm" variant="secondary" onClick={() => act("rerun")}><Play /> Tout relancer</Button>
            <Button size="sm" variant="secondary" onClick={() => act("cancel")}><XCircle /> Annuler</Button>
            {run && <Button size="icon" variant="ghost" title="Ouvrir dans le navigateur" onClick={() => runAction(() => call("open_url", { url: run.run.html_url }))}><ExternalLink /></Button>}
          </>
        }
      />
      <div className="space-y-2 p-4">
        {!data && <SkeletonRows />}
        {data?.map(({ job, deployment }) => (
          <div key={job.id} className="rounded-md border bg-background p-3">
            <div className="flex items-center gap-2">
              <StatusBadge status={job.status === "completed" ? (job.conclusion === "failure" ? "failed" : job.conclusion) : job.status} />
              <span className="font-medium">{job.name}</span>
              {deployment && <Badge tone="warning">déploiement</Badge>}
              <Button size="sm" variant="ghost" className="ml-auto" onClick={async () => setLog({ name: job.name, text: await call<string>("github_job_log", { slug, id: job.id }) })}><ScrollText /> Logs</Button>
            </div>
            <ol className="mt-2 space-y-0.5 pl-1 text-[12px]">
              {job.steps.map((st, i) => (
                <li key={i} className="flex items-center gap-2 text-muted-foreground">
                  <span className={st.conclusion === "failure" ? "text-danger" : st.conclusion === "success" ? "text-success" : ""}>{st.conclusion === "success" ? "✓" : st.conclusion === "failure" ? "✗" : st.conclusion === "skipped" ? "–" : "•"}</span>
                  {st.name}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
      <Dialog open={!!log} onClose={() => setLog(null)} title={`Job · ${log?.name}`} wide>
        <Pre className="max-h-[65vh]">{log?.text.replace(ANSI, "") ?? ""}</Pre>
      </Dialog>
    </Card>
  );
}

interface IssueRow { issue: { number: number; title: string; state: string; html_url: string; labels: { name: string }[]; updated_at: string }; repository?: string }

export function GitHubIssues() {
  const { activeProject, setActiveProject } = useApp();
  const [mine, setMine] = useState(!activeProject);
  const [state, setState] = useState("open");
  const [start, setStart] = useState<IssueRow | null>(null);
  const { data, error, isFetching, refetch } = useQuery<IssueRow[]>({
    queryKey: ["gh-issues", mine, state, activeProject],
    queryFn: () => call("github_issues", { slug: mine ? null : activeProject, assignedToMe: mine, state }),
    enabled: mine || !!activeProject,
  });
  const { data: proposal, error: propErr, isFetching: propLoading } = useQuery<{ branch: string; base: string; warnings: string[] }>({
    queryKey: ["gh-start", activeProject, start?.issue.number],
    queryFn: () => call("github_start_issue", { slug: activeProject, number: start!.issue.number, kind: null, create: false }),
    enabled: !!start && !!activeProject,
  });
  return (
    <Card>
      <CardHeader
        title="Tickets GitHub"
        icon={<Ticket />}
        actions={
          <>
            <Select value={mine ? "mine" : "project"} onChange={(e) => setMine(e.target.value === "mine")}>
              <option value="project">Projet actif</option>
              <option value="mine">Assignés à moi</option>
            </Select>
            <Select value={state} onChange={(e) => setState(e.target.value)}><option value="open">Ouverts</option><option value="closed">Fermés</option><option value="all">Tous</option></Select>
            <Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}>Rafraîchir</Button>
          </>
        }
      />
      {error && <ErrorBox error={error} />}
      {data && !data.length && <Empty title="Aucun ticket" />}
      {!!data?.length && (
        <table className="table-base">
          <thead><tr><th>#</th><th>Titre</th><th>Dépôt</th><th>Labels</th><th>Activité</th><th /></tr></thead>
          <tbody>
            {data.map(({ issue, repository }) => (
              <tr key={`${repository}-${issue.number}`}>
                <td className="mono text-muted-foreground">#{issue.number}</td>
                <td className="font-medium">{issue.title}</td>
                <td className="text-muted-foreground">{repository}</td>
                <td>{issue.labels.map((l) => <Badge key={l.name} className="mr-1">{l.name}</Badge>)}</td>
                <td className="text-[11px] text-muted-foreground">{relativeTime(issue.updated_at)}</td>
                <td className="whitespace-nowrap text-right">
                  {issue.state === "open" && activeProject && !mine && <Button size="sm" variant="secondary" onClick={() => setStart({ issue, repository })}>Commencer</Button>}
                  <Button size="icon" variant="ghost" title="Ouvrir dans le navigateur" onClick={() => runAction(() => call("open_url", { url: issue.html_url }))}><ExternalLink /></Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Dialog
        open={!!start}
        onClose={() => setStart(null)}
        title={`Commencer #${start?.issue.number}`}
        description={start?.issue.title}
        footer={
          <Button disabled={!proposal} loading={propLoading} onClick={async () => {
            const r = await runAction<{ branch: string }>(() => call("github_start_issue", { slug: activeProject, number: start!.issue.number, kind: null, create: true }), { success: (x) => `Branche ${x.branch} prête` });
            if (r) { setActiveProject(activeProject); setStart(null); }
          }}>Créer la branche</Button>
        }
      >
        {propErr && <ErrorBox error={propErr} />}
        {proposal && (
          <div className="rounded-md border bg-background p-3">
            <div className="text-[12px] text-muted-foreground">Branche proposée (après fetch, depuis {proposal.base})</div>
            <div className="mono mt-1 text-[14px]">{proposal.branch}</div>
            {proposal.warnings.map((w, i) => <div key={i} className="mt-2 text-[12px] text-warning">{w}</div>)}
          </div>
        )}
      </Dialog>
    </Card>
  );
}
