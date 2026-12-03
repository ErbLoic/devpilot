import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ExternalLink, FileDiff, MessageSquare } from "lucide-react";
import { useState } from "react";
import { DiffView } from "./Diff";
import { Badge, Button, Dialog, ErrorBox, SkeletonRows, StatusBadge, Textarea } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call } from "@/lib/api";
import { relativeTime } from "@/lib/utils";

interface FileChange { path: string; status?: string; additions?: number; deletions?: number; patch: string }
interface Comment { author: string; body: string; at: string; resolved?: boolean | null }
interface Detail { title: string; number: number; state: string; draft: boolean; url: string; source: string; target: string; description: string; author: string; approvals: string; mergeable?: string; files: FileChange[]; comments: Comment[] }

/** Normalise une PR GitHub. */
function fromGitHub(d: { pr: any; reviews: any[]; files: any[]; comments: any[] }): Detail { // eslint-disable-line @typescript-eslint/no-explicit-any
  const approved = new Set(d.reviews.filter((r) => r.state === "APPROVED").map((r) => r.user?.login));
  return {
    title: d.pr.title, number: d.pr.number, state: d.pr.merged_at ? "merged" : d.pr.state, draft: d.pr.draft, url: d.pr.html_url,
    source: d.pr.head?.ref ?? "", target: d.pr.base?.ref ?? "", description: d.pr.body ?? "", author: d.pr.user?.login ?? "",
    approvals: approved.size ? `${approved.size} (${[...approved].join(", ")})` : "aucune", mergeable: d.pr.mergeable_state,
    files: d.files.map((f) => ({ path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch ?? "" })),
    comments: [
      ...d.comments.map((c) => ({ author: c.user?.login, body: c.body, at: c.created_at })),
      ...d.reviews.filter((r) => r.body).map((r) => ({ author: `${r.user?.login} (revue ${String(r.state).toLowerCase()})`, body: r.body, at: r.submitted_at })),
    ].sort((a, b) => String(a.at).localeCompare(String(b.at))),
  };
}

/** Normalise une MR GitLab. */
function fromGitLab(d: { mr: any; approvals: any; discussions: any[]; diffs: any[] }): Detail { // eslint-disable-line @typescript-eslint/no-explicit-any
  const ap = d.approvals;
  return {
    title: d.mr.title, number: d.mr.iid, state: d.mr.state, draft: d.mr.draft, url: d.mr.web_url, source: d.mr.source_branch, target: d.mr.target_branch,
    description: d.mr.description ?? "", author: d.mr.author?.username ?? "",
    approvals: ap ? `${ap.approved_by?.length ?? 0} / ${ap.approvals_required ?? 0} requise(s)` : "—", mergeable: d.mr.detailed_merge_status,
    files: d.diffs.map((f) => ({ path: f.new_path, status: f.new_file ? "added" : f.deleted_file ? "removed" : f.renamed_file ? "renamed" : "modified", patch: f.diff ?? "" })),
    comments: d.discussions.flatMap((disc) => (disc.notes ?? []).filter((n: any) => !n.system).map((n: any) => ({ author: n.author?.username, body: n.body, at: n.created_at, resolved: n.resolvable ? n.resolved : null }))), // eslint-disable-line @typescript-eslint/no-explicit-any
  };
}

export function ReviewDetail({ forge, slug, number, onClose }: { forge: "github" | "gitlab"; slug: string; number: number; onClose: () => void }) {
  const { data, error, isLoading, refetch } = useQuery<Detail>({
    queryKey: ["review", forge, slug, number],
    queryFn: async () => (forge === "github" ? fromGitHub(await call("github_pr_detail", { slug, number })) : fromGitLab(await call("gitlab_mr_detail", { slug, iid: number }))),
  });
  const [tab, setTab] = useState<"files" | "comments">("files");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [comment, setComment] = useState("");
  const label = forge === "github" ? "PR" : "MR";
  const prefix = forge === "github" ? "#" : "!";

  const act = async (action: "approve" | "merge" | "comment") => {
    const r = await runAction(
      (y) =>
        forge === "github"
          ? call("github_pr_action", { slug, number, action, body: action === "comment" ? comment : null, method: "squash", confirmed: y })
          : call("gitlab_mr_action", { slug, iid: number, action, body: action === "comment" ? comment : null, confirmed: y }),
      { success: action === "approve" ? `${label} approuvée` : action === "merge" ? `${label} fusionnée` : "Commentaire publié", title: `Fusion de la ${label}` },
    );
    if (r !== undefined) {
      if (action === "comment") setComment("");
      refetch();
    }
  };

  const unresolved = data?.comments.filter((c) => c.resolved === false).length ?? 0;
  return (
    <Dialog open onClose={onClose} wide title={data ? `${prefix}${data.number} ${data.title}` : `${label} ${prefix}${number}`} description={data ? `${data.source} → ${data.target} · ${data.author}` : undefined}>
      {error && <ErrorBox error={error} />}
      {isLoading && <SkeletonRows rows={6} />}
      {data && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={data.state === "open" ? "opened" : data.state} />
            {data.draft && <Badge>Draft</Badge>}
            <Badge tone="accent">Approbations : {data.approvals}</Badge>
            {data.mergeable && <Badge>{data.mergeable}</Badge>}
            {unresolved > 0 && <Badge tone="warning">{unresolved} discussion(s) non résolue(s)</Badge>}
            <div className="ml-auto flex gap-1">
              {["open", "opened"].includes(data.state) && (
                <>
                  <Button size="sm" variant="secondary" onClick={() => act("approve")}>Approuver</Button>
                  <Button size="sm" variant="danger" onClick={() => act("merge")}>Fusionner…</Button>
                </>
              )}
              <Button size="sm" variant="ghost" onClick={() => runAction(() => call("open_url", { url: data.url }))}><ExternalLink /> Ouvrir</Button>
            </div>
          </div>
          {data.description && <div className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border bg-background p-3 text-[12px]">{data.description}</div>}
          <div className="flex gap-1 border-b">
            <button className={`-mb-px border-b-2 px-2 py-1.5 ${tab === "files" ? "border-accent" : "border-transparent text-muted-foreground"}`} onClick={() => setTab("files")}><FileDiff className="mr-1 inline size-3.5" />Fichiers ({data.files.length})</button>
            <button className={`-mb-px border-b-2 px-2 py-1.5 ${tab === "comments" ? "border-accent" : "border-transparent text-muted-foreground"}`} onClick={() => setTab("comments")}><MessageSquare className="mr-1 inline size-3.5" />Discussions ({data.comments.length})</button>
          </div>
          {tab === "files" && (
            <ul className="space-y-1">
              {data.files.map((f) => (
                <li key={f.path} className="rounded-md border">
                  <button className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted/50" onClick={() => setOpen({ ...open, [f.path]: !open[f.path] })}>
                    {open[f.path] ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                    <span className="mono min-w-0 flex-1 truncate">{f.path}</span>
                    {f.status && <Badge>{f.status}</Badge>}
                    {f.additions != null && <span className="text-[11px] text-success">+{f.additions}</span>}
                    {f.deletions != null && <span className="text-[11px] text-danger">−{f.deletions}</span>}
                  </button>
                  {open[f.path] && <div className="border-t p-2"><DiffView patch={f.patch} /></div>}
                </li>
              ))}
            </ul>
          )}
          {tab === "comments" && (
            <div className="space-y-2">
              {data.comments.map((c, i) => (
                <div key={i} className="rounded-md border p-2.5 text-[12px]">
                  <div className="mb-1 flex items-center gap-2 text-muted-foreground"><span className="font-medium text-foreground">{c.author}</span>{relativeTime(c.at)}{c.resolved === false && <Badge tone="warning">non résolue</Badge>}{c.resolved === true && <Badge tone="success">résolue</Badge>}</div>
                  <div className="whitespace-pre-wrap">{c.body}</div>
                </div>
              ))}
              {!data.comments.length && <p className="text-muted-foreground">Aucune discussion.</p>}
              <Textarea rows={3} placeholder="Ajouter un commentaire (publié sur la forge)" value={comment} onChange={(e) => setComment(e.target.value)} className="font-sans text-[13px]" />
              <Button size="sm" disabled={!comment.trim()} onClick={() => act("comment")}>Publier le commentaire</Button>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
