import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, GitBranch, GitMerge, GitPullRequest, Play, RefreshCw, RotateCw, ScrollText, Ticket, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useProjects } from "@/components/Topbar";
import { DiffView as SharedDiff } from "@/components/Diff";
import { ReviewDetail } from "@/components/ReviewDetail";
import { CiView, RegistryView } from "./CiViews";
import { GitGraph } from "./GitGraph";
import { Kanban } from "./Kanban";
import { GitHubActions, GitHubIssues, GitHubPullRequests } from "./GitHubViews";
import { Badge, Button, Card, CardHeader, Dialog, Empty, ErrorBox, Input, PageHeader, Pre, Select, SkeletonRows, StatusBadge, Tabs, Textarea } from "@/components/ui";
import { confirmAction, runAction } from "@/lib/actions";
import { call } from "@/lib/api";
import { useApp } from "@/lib/store";
import type { RepoStatus } from "@/lib/types";
import { relativeTime } from "@/lib/utils";

const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*[A-Za-z]", "g");

type Tab = "repos" | "graph" | "changes" | "mrs" | "pipelines" | "issues" | "ci" | "registry" | "kanban";

export function GitPage() {
  const [tab, setTab] = useState<Tab>("repos");
  const { activeProject, setPage } = useApp();
  const { data: accounts } = useQuery<{ url: string }[]>({ queryKey: ["gitlab-accounts"], queryFn: () => call("gitlab_accounts", { verify: false }) });
  const { data: ghAccounts } = useQuery<{ url: string }[]>({ queryKey: ["github-accounts"], queryFn: () => call("github_accounts", { verify: false }) });
  // Forge du projet actif (remote origin) : GitHub ou GitLab.
  const { data: forge } = useQuery<"github" | "gitlab" | null>({ queryKey: ["forge", activeProject], queryFn: () => call("project_forge", { slug: activeProject }), enabled: !!activeProject });
  const hasGitlab = !!accounts?.length;
  const hasGithub = !!ghAccounts?.length;
  const github = forge === "github" || (!activeProject && hasGithub && !hasGitlab);
  const connected = github ? hasGithub : hasGitlab;
  const name = github ? "GitHub" : "GitLab";
  return (
    <div>
      <PageHeader
        title={`Git & ${name}`}
        icon={<GitBranch />}
        description={connected ? `Projet hébergé sur ${name} · compte configuré` : `${name} non configuré : les fonctions Git locales restent disponibles.`}
        actions={!connected && <Button variant="secondary" onClick={() => setPage("settings")}>Configurer {name}</Button>}
      />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "repos", label: "Tous les dépôts" },
          { id: "graph", label: "Graphe" },
          { id: "changes", label: "Projet actif" },
          { id: "mrs", label: github ? "Pull Requests" : "Merge Requests" },
          { id: "pipelines", label: github ? "Actions" : "Pipelines" },
          { id: "issues", label: "Tickets" },
          { id: "kanban", label: "Kanban" },
          { id: "ci", label: "CI" },
          ...(!github ? [{ id: "registry" as const, label: "Registry" }] : []),
        ]}
      />
      <div className="p-6">
        {tab === "repos" && <Repos />}
        {tab === "graph" && (activeProject ? <GitGraph key={activeProject} slug={activeProject} /> : <NoProject />)}
        {tab === "changes" && (activeProject ? <Changes slug={activeProject} /> : <NoProject />)}
        {tab === "mrs" && (!connected ? <NoForge name={name} /> : github ? <GitHubPullRequests /> : <MergeRequests />)}
        {tab === "pipelines" && (!connected ? <NoForge name={name} /> : !activeProject ? <NoProject /> : github ? <GitHubActions slug={activeProject} /> : <Pipelines slug={activeProject} />)}
        {tab === "issues" && (!connected ? <NoForge name={name} /> : github ? <GitHubIssues /> : <Issues />)}
        {tab === "kanban" && (!connected ? <NoForge name={name} /> : !activeProject ? <NoProject /> : <Kanban slug={activeProject} forge={github ? "github" : "gitlab"} />)}
        {tab === "ci" && (activeProject ? <CiView slug={activeProject} /> : <NoProject />)}
        {tab === "registry" && (!connected ? <NoForge name={name} /> : activeProject ? <RegistryView slug={activeProject} /> : <NoProject />)}
      </div>
    </div>
  );
}

const NoProject = () => <Card><Empty title="Aucun projet actif" description="Sélectionnez un projet dans la barre supérieure." /></Card>;
function NoForge({ name }: { name: string }) {
  const setPage = useApp((s) => s.setPage);
  return <Card><Empty icon={<GitMerge />} title={`${name} n'est pas configuré`} description="Ajoutez un compte et un token dans les paramètres. Le token est stocké dans le Gestionnaire d'identifiants Windows." action={<Button onClick={() => setPage("settings")}>Ajouter un compte</Button>} /></Card>;
}

function Repos() {
  const [fetching, setFetching] = useState(false);
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery<{ project: string; status?: RepoStatus; error?: string; fetch_error?: string }[]>({ queryKey: ["git-overview"], queryFn: () => call("git_overview", { fetch: false }) });
  if (error) return <ErrorBox error={error} />;
  return (
    <Card>
      <CardHeader
        title="Dashboard multi-projets"
        description="Aucun pull automatique n'est effectué."
        actions={
          <>
            <Button size="sm" variant="secondary" loading={fetching} onClick={async () => { setFetching(true); try { qc.setQueryData(["git-overview"], await call("git_overview", { fetch: true })); toast.success("Fetch All terminé"); } catch (e) { toast.error(String((e as Error).message)); } setFetching(false); }}>
              <RefreshCw /> Fetch All
            </Button>
            <Button size="sm" variant="ghost" onClick={() => refetch()}>Rafraîchir</Button>
          </>
        }
      />
      {isLoading && <SkeletonRows />}
      <table className="table-base">
        <thead><tr><th>Projet</th><th>Branche</th><th>↑ / ↓</th><th>Modifiés</th><th>Non suivis</th><th>Stash</th><th>Dernier commit</th><th>Remote</th></tr></thead>
        <tbody>
          {data?.map((r) => {
            const s = r.status;
            if (!s || !s.is_repo) return <tr key={r.project}><td className="font-medium">{r.project}</td><td colSpan={7} className="text-muted-foreground">{r.error ?? "pas un dépôt Git"}</td></tr>;
            return (
              <tr key={r.project}>
                <td className="font-medium">{r.project}</td>
                <td className="mono">{s.branch ?? "détachée"}{s.default_branch && s.branch !== s.default_branch && <span className="ml-1 text-[11px] text-muted-foreground">← {s.default_branch}</span>}</td>
                <td className="tabular-nums">{s.ahead} / {s.behind > 0 ? <span className="text-warning">{s.behind}</span> : 0}</td>
                <td>{s.conflicts ? <Badge tone="danger">{s.conflicts} conflit(s)</Badge> : s.modified + s.staged}</td>
                <td>{s.untracked}</td>
                <td>{s.stashes || ""}</td>
                <td className="max-w-[280px] truncate" title={s.last_commit?.subject}>{s.last_commit?.subject}<div className="text-[11px] text-muted-foreground">{s.last_commit?.author} · {relativeTime(s.last_commit?.date)}</div></td>
                <td className="text-[11px] text-muted-foreground">{s.remote ? `${s.remote.host}/${s.remote.path}` : ""}{r.fetch_error && <div className="text-danger">{r.fetch_error}</div>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

function Changes({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const { data: st, refetch } = useQuery<RepoStatus>({ queryKey: ["git-status", slug], queryFn: () => call("git_query", { slug, what: "status", arg: null }) });
  const [diff, setDiff] = useState<{ path: string; text: string } | null>(null);
  const [msg, setMsg] = useState("");
  const [branch, setBranch] = useState("");
  const act = async (action: string, arg: string | null = null, paths: string[] | null = null, success?: string) => {
    await runAction((y) => call("git_action", { slug, action, arg, paths, confirmed: y }), { success: success ?? `${action} terminé` });
    refetch();
    qc.invalidateQueries({ queryKey: ["git-overview"] });
  };
  if (!st) return <SkeletonRows />;
  if (!st.is_repo) return <Card><Empty title="Ce projet n'est pas un dépôt Git" /></Card>;
  const staged = st.files.filter((f) => f.code[0] !== "." && f.code !== "??");
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
      <Card>
        <CardHeader
          title={<span className="mono">{st.branch ?? "HEAD détachée"}</span>}
          description={`${st.upstream ?? "pas d'upstream"} · ↑${st.ahead} ↓${st.behind}`}
          actions={
            <>
              <Button size="sm" variant="secondary" onClick={() => act("fetch")}>Fetch</Button>
              <Button size="sm" variant="secondary" onClick={() => act("pull", null, null, "Pull (fast-forward) terminé")}>Pull</Button>
              <Button size="sm" variant="secondary" onClick={() => act("push", st.upstream ? null : "set-upstream", null, "Push terminé")}>Push</Button>
              <Button size="sm" variant="ghost" onClick={() => act("stash", null, null, "Modifications mises de côté")}>Stash</Button>
            </>
          }
        />
        {st.clean ? <Empty title="Working tree propre" /> : (
          <ul className="divide-y">
            {st.files.map((f) => (
              <li key={f.path} className="flex items-center gap-2 px-4 py-1.5">
                <code className="w-7 text-warning">{f.code}</code>
                <button className="mono min-w-0 flex-1 truncate text-left hover:text-accent" onClick={async () => setDiff({ path: f.path, text: await call<string>("git_query", { slug, what: f.code[0] !== "." && f.code !== "??" ? "diff_staged" : "diff", arg: f.path }) })}>{f.path}</button>
                {f.code === "??" || f.code[1] !== "." ? <Button size="sm" variant="ghost" onClick={() => act("stage", null, [f.path], "Ajouté")}>Stage</Button> : <Button size="sm" variant="ghost" onClick={() => act("unstage", null, [f.path], "Retiré")}>Unstage</Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <div className="space-y-4">
        <Card className="p-3">
          <div className="mb-2 font-medium">Commit</div>
          <Textarea rows={4} placeholder="Message de commit" value={msg} onChange={(e) => setMsg(e.target.value)} className="font-sans text-[13px]" />
          <div className="mt-2 flex gap-2">
            <Button disabled={!msg.trim() || !staged.length} onClick={async () => { await act("commit", msg, null, "Commit créé"); setMsg(""); }}>Commit ({staged.length})</Button>
            <Button variant="ghost" disabled={!msg.trim()} onClick={() => act("amend", msg, null, "Dernier commit modifié")}>Amend…</Button>
          </div>
        </Card>
        <Card className="p-3">
          <div className="mb-2 font-medium">Nouvelle branche</div>
          <div className="flex gap-2"><Input placeholder="feature/123-ma-fonctionnalite" value={branch} onChange={(e) => setBranch(e.target.value)} /><Button disabled={!branch.trim()} onClick={() => act("create_branch", branch.trim(), null, "Branche créée")}>Créer</Button></div>
        </Card>
      </div>
      <Dialog open={!!diff} onClose={() => setDiff(null)} title={diff?.path ?? ""} wide>
        <SharedDiff patch={diff?.text ?? ""} />
      </Dialog>
    </div>
  );
}


interface MR { iid: number; project_id: number; title: string; state: string; draft: boolean; source_branch: string; target_branch: string; web_url: string; labels: string[]; has_conflicts: boolean; user_notes_count: number; updated_at: string; author?: { username: string }; head_pipeline?: { status: string } }

function MergeRequests() {
  const { activeProject } = useApp();
  const [scope, setScope] = useState<"mine" | "assigned" | "review" | "all">("review");
  const [state, setState] = useState("opened");
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<number | null>(null);
  const { data, error, isFetching, refetch } = useQuery<MR[]>({
    queryKey: ["mrs", scope, state, activeProject],
    queryFn: () => call("gitlab_merge_requests", { slug: scope === "all" ? activeProject : null, scope, state }),
    enabled: scope !== "all" || !!activeProject,
  });
  return (
    <Card>
      <CardHeader
        title="Merge Requests"
        icon={<GitPullRequest />}
        actions={
          <>
            <Select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
              <option value="review">À relire</option>
              <option value="assigned">Assignées</option>
              <option value="mine">Les miennes</option>
              <option value="all">Projet actif</option>
            </Select>
            <Select value={state} onChange={(e) => setState(e.target.value)}>
              <option value="opened">Ouvertes</option>
              <option value="merged">Fusionnées</option>
              <option value="closed">Fermées</option>
              <option value="all">Toutes</option>
            </Select>
            <Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}>Rafraîchir</Button>
            {activeProject && <Button size="sm" onClick={() => setCreating(true)}>Nouvelle MR</Button>}
          </>
        }
      />
      {error && <ErrorBox error={error} />}
      {data && !data.length && <Empty title="Aucune Merge Request" />}
      {!!data?.length && (
        <table className="table-base">
          <thead><tr><th>!</th><th>Titre</th><th>Branches</th><th>Pipeline</th><th>État</th><th>Activité</th><th /></tr></thead>
          <tbody>
            {data.map((m) => (
              <tr key={`${m.project_id}-${m.iid}`}>
                <td className="mono text-muted-foreground">!{m.iid}</td>
                <td className="max-w-[380px]">
                  <button className="truncate text-left font-medium hover:text-accent disabled:hover:text-foreground" disabled={!activeProject || scope !== "all"} onClick={() => setDetail(m.iid)}>{m.draft && <Badge className="mr-1">Draft</Badge>}{m.title}</button>
                  <div className="text-[11px] text-muted-foreground">{m.author?.username} · {m.user_notes_count} commentaire(s) {m.labels.map((l) => <Badge key={l} className="ml-1">{l}</Badge>)}</div>
                </td>
                <td className="mono text-[11px]">{m.source_branch} → {m.target_branch}</td>
                <td>{m.head_pipeline ? <StatusBadge status={m.head_pipeline.status} /> : "—"}</td>
                <td><StatusBadge status={m.state} /> {m.has_conflicts && <Badge tone="danger">conflits</Badge>}</td>
                <td className="text-[11px] text-muted-foreground">{relativeTime(m.updated_at)}</td>
                <td className="whitespace-nowrap text-right">
                  {activeProject && m.state === "opened" && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => runAction(() => call("gitlab_mr_action", { slug: activeProject, iid: m.iid, action: "approve", body: null, confirmed: false }), { success: "MR approuvée" })}>Approuver</Button>
                      <Button size="sm" variant="ghost" onClick={() => runAction((y) => call("gitlab_mr_action", { slug: activeProject, iid: m.iid, action: "merge", body: null, confirmed: y }), { success: "MR fusionnée", title: "Fusion de la Merge Request" }).then(() => refetch())}>Fusionner…</Button>
                    </>
                  )}
                  <Button size="icon" variant="ghost" title="Ouvrir dans GitLab" onClick={() => runAction(() => call("open_url", { url: m.web_url }))}><ExternalLink /></Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {creating && activeProject && <CreateMr slug={activeProject} onClose={() => setCreating(false)} />}
      {detail != null && activeProject && <ReviewDetail forge="gitlab" slug={activeProject} number={detail} onClose={() => { setDetail(null); refetch(); }} />}
    </Card>
  );
}

function CreateMr({ slug, onClose }: { slug: string; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [issue, setIssue] = useState("");
  const [draft, setDraft] = useState(true);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Créer une Merge Request"
      description="Pour la branche courante du projet actif, vers sa branche par défaut. Pensez à pousser la branche avant."
      footer={
        <Button onClick={async () => {
          const r = await runAction<{ web_url: string }>((y) => call("gitlab_create_mr", { slug, title: title || null, description: desc || null, issue: issue ? Number(issue) : null, draft, confirmed: y }), { success: "Merge Request créée" });
          if (r) onClose();
        }}>Créer</Button>
      }
    >
      <div className="space-y-3">
        <Input placeholder="Titre (défaut : dernier commit)" value={title} onChange={(e) => setTitle(e.target.value)} />
        <Textarea rows={6} placeholder="Description" value={desc} onChange={(e) => setDesc(e.target.value)} className="font-sans text-[13px]" />
        <div className="flex items-center gap-3">
          <Input className="w-40" placeholder="Ticket lié (#)" value={issue} onChange={(e) => setIssue(e.target.value.replace(/\D/g, ""))} />
          <label className="flex items-center gap-2"><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Draft</label>
        </div>
      </div>
    </Dialog>
  );
}

interface Pipeline { id: number; status: string; ref: string; sha: string; web_url: string; created_at?: string; duration?: number; source?: string }
interface JobRow { job: { id: number; name: string; stage: string; status: string; duration?: number; allow_failure: boolean; web_url: string }; deployment: boolean }

function Pipelines({ slug }: { slug: string }) {
  const { data, error, isFetching, refetch } = useQuery<Pipeline[]>({ queryKey: ["pipelines", slug], queryFn: () => call("gitlab_pipelines", { slug, gitRef: null }), refetchInterval: 30_000 });
  const [sel, setSel] = useState<number | null>(null);
  return (
    <div className="grid gap-4 xl:grid-cols-[420px_1fr]">
      <Card>
        <CardHeader title="Pipelines récents" actions={<Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}>Rafraîchir</Button>} />
        {error && <ErrorBox error={error} />}
        <ul className="divide-y">
          {data?.map((p) => (
            <li key={p.id}>
              <button className={`flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-muted/50 ${sel === p.id ? "bg-muted" : ""}`} onClick={() => setSel(p.id)}>
                <StatusBadge status={p.status} />
                <div className="min-w-0 flex-1"><div className="mono truncate">#{p.id} · {p.ref}</div><div className="text-[11px] text-muted-foreground">{p.sha.slice(0, 8)} · {relativeTime(p.created_at)}{p.duration ? ` · ${Math.round(p.duration)} s` : ""}</div></div>
              </button>
            </li>
          ))}
        </ul>
      </Card>
      {sel ? <PipelineDetail slug={slug} id={sel} pipeline={data?.find((p) => p.id === sel)} /> : <Card><Empty title="Sélectionnez un pipeline" /></Card>}
    </div>
  );
}

function PipelineDetail({ slug, id, pipeline }: { slug: string; id: number; pipeline?: Pipeline }) {
  const { data, refetch } = useQuery<JobRow[]>({ queryKey: ["jobs", slug, id], queryFn: () => call("gitlab_pipeline_jobs", { slug, id }), refetchInterval: 15_000 });
  const [log, setLog] = useState<{ name: string; text: string } | null>(null);
  const stages: string[] = [];
  data?.forEach((j) => !stages.includes(j.job.stage) && stages.push(j.job.stage));
  stages.reverse();
  const ci = async (action: string, jid: number, deployment = false) => {
    if (deployment) {
      const ok = await confirmAction({ title: "Job de déploiement", message: "Ce job semble déclencher un déploiement. DevPilot ne déclenche jamais de déploiement en production automatiquement.\n\nConfirmez uniquement si vous êtes autorisé à le faire.", typed: "deployer", danger: true });
      if (!ok) return;
      await runAction(() => call("gitlab_ci_action", { slug, action, id: jid, confirmed: true }), { success: "Job lancé" });
    } else {
      await runAction((y) => call("gitlab_ci_action", { slug, action, id: jid, confirmed: y }), { success: "Action envoyée" });
    }
    refetch();
  };
  return (
    <Card>
      <CardHeader
        title={`Pipeline #${id}`}
        description={pipeline?.ref}
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={() => ci("retry_pipeline", id)}><RotateCw /> Relancer</Button>
            <Button size="sm" variant="secondary" onClick={() => ci("cancel_pipeline", id)}><XCircle /> Annuler</Button>
            {pipeline && <Button size="icon" variant="ghost" title="Ouvrir dans le navigateur" onClick={() => runAction(() => call("open_url", { url: pipeline.web_url }))}><ExternalLink /></Button>}
          </>
        }
      />
      <div className="flex gap-3 overflow-x-auto p-4">
        {stages.map((s) => (
          <div key={s} className="w-56 shrink-0">
            <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{s}</div>
            <div className="space-y-1.5">
              {data?.filter((j) => j.job.stage === s).map(({ job, deployment }) => (
                <div key={job.id} className="rounded-md border bg-background p-2">
                  <div className="flex items-center gap-1.5"><StatusBadge status={job.status} /><span className="truncate font-medium" title={job.name}>{job.name}</span></div>
                  {deployment && <Badge tone="warning" className="mt-1">déploiement</Badge>}
                  <div className="mt-1 flex gap-1">
                    <Button size="icon" variant="ghost" title="Logs" onClick={async () => setLog({ name: job.name, text: await call<string>("gitlab_job_log", { slug, id: job.id }) })}><ScrollText /></Button>
                    {["failed", "canceled", "success"].includes(job.status) && <Button size="icon" variant="ghost" title="Relancer" onClick={() => ci("retry_job", job.id, deployment)}><RotateCw /></Button>}
                    {job.status === "manual" && <Button size="icon" variant="ghost" title="Exécuter" onClick={() => ci("play_job", job.id, deployment)}><Play /></Button>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <Dialog open={!!log} onClose={() => setLog(null)} title={`Job · ${log?.name}`} wide>
        <Pre className="max-h-[65vh]">{log?.text.replace(ANSI, "") ?? ""}</Pre>
      </Dialog>
    </Card>
  );
}

interface Issue { iid: number; project_id: number; title: string; state: string; labels: string[]; web_url: string; due_date?: string; updated_at: string }

function Issues() {
  const { activeProject } = useApp();
  const { data: projects } = useProjects();
  const [mine, setMine] = useState(true);
  const [state, setState] = useState("opened");
  const [search, setSearch] = useState("");
  const [start, setStart] = useState<Issue | null>(null);
  const { data, error, isFetching, refetch } = useQuery<Issue[]>({
    queryKey: ["issues", mine, state, search, activeProject],
    queryFn: () => call("gitlab_issues", { slug: mine ? null : activeProject, assignedToMe: mine, state, search: search || null }),
    enabled: mine || !!activeProject,
  });
  return (
    <Card>
      <CardHeader
        title="Tickets"
        icon={<Ticket />}
        actions={
          <>
            <Input className="w-56" placeholder="Rechercher" value={search} onChange={(e) => setSearch(e.target.value)} />
            <Select value={mine ? "mine" : "project"} onChange={(e) => setMine(e.target.value === "mine")}><option value="mine">Assignés à moi</option><option value="project">Projet actif</option></Select>
            <Select value={state} onChange={(e) => setState(e.target.value)}><option value="opened">Ouverts</option><option value="closed">Fermés</option><option value="all">Tous</option></Select>
            <Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}>Rafraîchir</Button>
          </>
        }
      />
      {error && <ErrorBox error={error} />}
      {data && !data.length && <Empty title="Aucun ticket" />}
      {!!data?.length && (
        <table className="table-base">
          <thead><tr><th>#</th><th>Titre</th><th>Labels</th><th>Échéance</th><th>Activité</th><th /></tr></thead>
          <tbody>
            {data.map((i) => (
              <tr key={`${i.project_id}-${i.iid}`}>
                <td className="mono text-muted-foreground">#{i.iid}</td>
                <td className="font-medium">{i.title}</td>
                <td>{i.labels.map((l) => <Badge key={l} className="mr-1">{l}</Badge>)}</td>
                <td>{i.due_date ?? ""}</td>
                <td className="text-[11px] text-muted-foreground">{relativeTime(i.updated_at)}</td>
                <td className="whitespace-nowrap text-right">
                  {i.state === "opened" && <Button size="sm" variant="secondary" onClick={() => setStart(i)}>Commencer</Button>}
                  <Button size="icon" variant="ghost" title="Ouvrir dans le navigateur" onClick={() => runAction(() => call("open_url", { url: i.web_url }))}><ExternalLink /></Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {start && <StartIssue issue={start} defaultSlug={activeProject} projects={projects?.map((p) => p.slug) ?? []} onClose={() => setStart(null)} />}
    </Card>
  );
}

function StartIssue({ issue, defaultSlug, projects, onClose }: { issue: Issue; defaultSlug: string | null; projects: string[]; onClose: () => void }) {
  const [slug, setSlug] = useState(defaultSlug ?? projects[0] ?? "");
  const [kind, setKind] = useState("feature");
  const { data, error, isFetching } = useQuery<{ branch: string; base: string; warnings: string[] }>({
    queryKey: ["start-issue", slug, issue.iid, kind],
    queryFn: () => call("gitlab_start_issue", { slug, iid: issue.iid, kind, create: false }),
    enabled: !!slug,
  });
  const { setActiveProject } = useApp();
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Commencer #${issue.iid}`}
      description={issue.title}
      footer={
        <Button disabled={!data} loading={isFetching} onClick={async () => {
          const r = await runAction<{ branch: string }>(() => call("gitlab_start_issue", { slug, iid: issue.iid, kind, create: true }), { success: (x) => `Branche ${x.branch} prête` });
          if (r) { setActiveProject(slug); onClose(); }
        }}>Créer la branche</Button>
      }
    >
      <div className="space-y-3">
        <div className="flex gap-2">
          <Select value={slug} onChange={(e) => setSlug(e.target.value)} className="flex-1">{projects.map((p) => <option key={p}>{p}</option>)}</Select>
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>{["feature", "fix", "refactor", "hotfix", "chore"].map((k) => <option key={k}>{k}</option>)}</Select>
        </div>
        {error && <ErrorBox error={error} />}
        {data && (
          <div className="rounded-md border bg-background p-3">
            <div className="text-[12px] text-muted-foreground">Branche proposée (après fetch, depuis {data.base})</div>
            <div className="mono mt-1 text-[14px]">{data.branch}</div>
            {data.warnings.map((w, i) => <div key={i} className="mt-2 text-[12px] text-warning">{w}</div>)}
          </div>
        )}
      </div>
    </Dialog>
  );
}
