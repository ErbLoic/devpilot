import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cloud, GitBranch, Laptop, RefreshCw, Search, Tag } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, CardHeader, Dialog, Empty, ErrorBox, Input, Pre, Select, SkeletonRows } from "@/components/ui";
import { call, errorMessage } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";

interface GraphRef { name: string; kind: "head" | "local" | "remote" | "tag" }
interface Commit { hash: string; parents: string[]; refs: GraphRef[]; author: string; date: string; subject: string }

interface Row {
  c: Commit;
  lane: number;
  before: (string | null)[];
  after: (string | null)[];
  /** Voies (après la ligne) qui partent du nœud de ce commit vers un parent. */
  fromNode: Set<number>;
}

/**
 * Affectation des voies : chaque voie « attend » un hash de commit. Un commit
 * prend la voie qui l'attend (ou une voie libre), puis la cède à son premier
 * parent ; les parents suivants (merges) ouvrent ou rejoignent d'autres voies.
 */
function layout(commits: Commit[]): { rows: Row[]; width: number } {
  const lanes: (string | null)[] = [];
  const rows: Row[] = [];
  let width = 1;
  for (const c of commits) {
    let lane = lanes.indexOf(c.hash);
    if (lane === -1) {
      lane = lanes.indexOf(null);
      if (lane === -1) lane = lanes.length;
      lanes[lane] = c.hash;
    }
    const before = lanes.slice();
    for (let i = 0; i < lanes.length; i++) if (i !== lane && lanes[i] === c.hash) lanes[i] = null;
    const fromNode = new Set<number>();
    lanes[lane] = c.parents[0] ?? null;
    if (c.parents[0]) fromNode.add(lane);
    for (const p of c.parents.slice(1)) {
      let j = lanes.indexOf(p);
      if (j === -1) {
        j = lanes.indexOf(null);
        if (j === -1) j = lanes.length;
        lanes[j] = p;
      }
      fromNode.add(j);
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    const after = lanes.slice();
    width = Math.max(width, before.length, after.length);
    rows.push({ c, lane, before, after, fromNode });
  }
  return { rows, width };
}

const COLORS = ["#6366f1", "#22c55e", "#f59e0b", "#ec4899", "#06b6d4", "#a855f7", "#ef4444", "#84cc16"];
const color = (i: number) => COLORS[i % COLORS.length]!;
const LANE = 14;
const H = 28;

function RowGraph({ r, width }: { r: Row; width: number }) {
  const x = (i: number) => LANE / 2 + i * LANE;
  const mid = H / 2;
  const isMerge = r.c.parents.length > 1;
  return (
    <svg width={width * LANE} height={H} className="shrink-0">
      {/* lignes entrantes (depuis la ligne du dessus) */}
      {r.before.map((h, i) =>
        h == null ? null : h === r.c.hash ? (
          <path key={`b${i}`} d={`M${x(i)} 0 C ${x(i)} ${mid / 2}, ${x(r.lane)} ${mid / 2}, ${x(r.lane)} ${mid}`} stroke={color(i)} strokeWidth={2} fill="none" />
        ) : r.after[i] === h ? (
          <line key={`p${i}`} x1={x(i)} y1={0} x2={x(i)} y2={H} stroke={color(i)} strokeWidth={2} />
        ) : (
          <line key={`b${i}`} x1={x(i)} y1={0} x2={x(i)} y2={mid} stroke={color(i)} strokeWidth={2} />
        ),
      )}
      {/* lignes sortantes (vers les parents) */}
      {r.after.map((h, j) =>
        h == null || (r.before[j] === h && !r.fromNode.has(j)) ? null : r.fromNode.has(j) ? (
          <path key={`a${j}`} d={`M${x(r.lane)} ${mid} C ${x(r.lane)} ${mid + mid / 2}, ${x(j)} ${mid + mid / 2}, ${x(j)} ${H}`} stroke={color(j)} strokeWidth={2} fill="none" />
        ) : (
          <line key={`a${j}`} x1={x(j)} y1={mid} x2={x(j)} y2={H} stroke={color(j)} strokeWidth={2} />
        ),
      )}
      <circle cx={x(r.lane)} cy={mid} r={isMerge ? 3.5 : 4.5} fill={isMerge ? "hsl(var(--card))" : color(r.lane)} stroke={color(r.lane)} strokeWidth={2} />
    </svg>
  );
}

function RefBadge({ r }: { r: GraphRef }) {
  if (r.kind === "tag") return <Badge tone="warning"><Tag className="size-3" />{r.name}</Badge>;
  if (r.kind === "remote") return <Badge tone="neutral" className="border border-dashed border-muted-foreground/40" ><Cloud className="size-3" />{r.name}</Badge>;
  if (r.kind === "head") return <Badge tone="accent"><Laptop className="size-3" />{r.name} · HEAD</Badge>;
  return <Badge tone="success"><Laptop className="size-3" />{r.name}</Badge>;
}

export function GitGraph({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const [limit, setLimit] = useState("400");
  const [q, setQ] = useState("");
  const [fetching, setFetching] = useState(false);
  const [detail, setDetail] = useState<{ c: Commit; text: string } | null>(null);
  const { data, error, isLoading, refetch } = useQuery<Commit[]>({ queryKey: ["graph", slug, limit], queryFn: () => call("git_query", { slug, what: "graph", arg: limit }) });
  const { rows, width } = useMemo(() => layout(data ?? []), [data]);

  // Synthèse local / en ligne : branches locales sans équivalent distant et inversement.
  const summary = useMemo(() => {
    const refs = (data ?? []).flatMap((c) => c.refs);
    const local = new Set(refs.filter((r) => r.kind === "local" || r.kind === "head").map((r) => r.name));
    const remote = new Set(refs.filter((r) => r.kind === "remote").map((r) => r.name.split("/").slice(1).join("/")));
    return { onlyLocal: [...local].filter((b) => !remote.has(b)), onlyRemote: [...remote].filter((b) => !local.has(b)), local: local.size, remote: remote.size };
  }, [data]);

  const match = (c: Commit) => !q || `${c.subject} ${c.author} ${c.hash} ${c.refs.map((r) => r.name).join(" ")}`.toLowerCase().includes(q.toLowerCase());

  const fetchAll = async () => {
    setFetching(true);
    try {
      await call("git_action", { slug, action: "fetch", arg: null, paths: null, confirmed: false });
      toast.success("Références distantes mises à jour");
      refetch();
      qc.invalidateQueries({ queryKey: ["git-status", slug] });
    } catch (e) {
      toast.error(errorMessage(e));
    }
    setFetching(false);
  };

  if (error) return <Card><ErrorBox error={error} onRetry={() => refetch()} /></Card>;
  return (
    <Card>
      <CardHeader
        title="Graphe des commits"
        icon={<GitBranch />}
        description={data ? `${data.length} commits · ${summary.local} branche(s) sur le poste · ${summary.remote} en ligne` : undefined}
        actions={
          <>
            <div className="relative w-56"><Search className="absolute left-2 top-2 size-4 text-muted-foreground" /><Input className="pl-7" placeholder="Message, auteur, branche…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <Select value={limit} onChange={(e) => setLimit(e.target.value)}><option value="200">200 commits</option><option value="400">400 commits</option><option value="1000">1000 commits</option></Select>
            <Button size="sm" variant="secondary" loading={fetching} onClick={fetchAll} title="git fetch --all (aucune modification locale)"><RefreshCw /> Fetch</Button>
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-3 border-b px-4 py-2 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1"><Laptop className="size-3 text-success" /> sur le poste</span>
        <span className="flex items-center gap-1"><Cloud className="size-3" /> en ligne (remote)</span>
        <span className="flex items-center gap-1"><Tag className="size-3 text-warning" /> tag</span>
        {!!summary.onlyLocal.length && <span>Pas encore poussées : {summary.onlyLocal.map((b) => <code key={b} className="mr-1 text-success">{b}</code>)}</span>}
        {!!summary.onlyRemote.length && <span>Uniquement en ligne : {summary.onlyRemote.map((b) => <code key={b} className="mr-1">{b}</code>)}</span>}
      </div>
      {isLoading && <SkeletonRows rows={10} />}
      {data && !data.length && <Empty title="Aucun commit" />}
      <div className="max-h-[calc(100vh-17rem)] overflow-auto">
        {rows.map((r) => (
          <button
            key={r.c.hash}
            onClick={async () => setDetail({ c: r.c, text: await call<string>("git_query", { slug, what: "show", arg: r.c.hash }) })}
            className={cn("flex h-7 w-full items-center gap-3 px-3 text-left hover:bg-muted/50", !match(r.c) && "opacity-25")}
          >
            <RowGraph r={r} width={width} />
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              {r.c.refs.map((ref) => <RefBadge key={ref.kind + ref.name} r={ref} />)}
              <span className={cn("truncate", r.c.parents.length > 1 && "text-muted-foreground")}>{r.c.subject}</span>
            </span>
            <span className="w-28 shrink-0 truncate text-[11px] text-muted-foreground">{r.c.author}</span>
            <span className="w-24 shrink-0 text-right text-[11px] text-muted-foreground">{relativeTime(r.c.date)}</span>
            <code className="w-16 shrink-0 text-[11px] text-muted-foreground">{r.c.hash.slice(0, 7)}</code>
          </button>
        ))}
      </div>
      <Dialog open={!!detail} onClose={() => setDetail(null)} wide title={detail?.c.subject ?? ""} description={detail ? `${detail.c.hash.slice(0, 10)} · ${detail.c.author}` : undefined}>
        {detail && (
          <>
            <div className="mb-2 flex flex-wrap gap-1">{detail.c.refs.map((r) => <RefBadge key={r.kind + r.name} r={r} />)}</div>
            <Pre className="max-h-[60vh]">{detail.text}</Pre>
            <Button size="sm" variant="ghost" className="mt-2" onClick={() => { void navigator.clipboard.writeText(detail.c.hash); toast.success("Hash copié"); }}>Copier le hash</Button>
          </>
        )}
      </Dialog>
    </Card>
  );
}
