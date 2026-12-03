import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cloud, GitBranch, GitMerge, Laptop, RefreshCw, Search, Tag } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button, Card, CardHeader, Dialog, Empty, ErrorBox, Input, Pre, Select, SkeletonRows } from "@/components/ui";
import { call, errorMessage } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";

export interface GraphRef { name: string; kind: "head" | "local" | "remote" | "tag" }
export interface Commit { hash: string; parents: string[]; refs: GraphRef[]; author: string; date: string; subject: string }

interface Node { c: Commit; row: number; lane: number; color: number }
interface Edge { from: Node; to: Node; lane: number; color: number; merge: boolean }

const PALETTE = ["#7c83ff", "#34d399", "#fbbf24", "#f472b6", "#38bdf8", "#c084fc", "#fb7185", "#a3e635", "#2dd4bf", "#fb923c"];
const ROW = 38;
const LANE = 22;
const PAD = 18;

/**
 * Placement : chaque voie attend un hash. Un commit prend la voie qui l'attend
 * (ou une voie libre), la transmet à son premier parent ; les autres parents
 * ouvrent une voie. Chaque voie garde sa couleur tant qu'elle vit (= une branche).
 */
export function layoutGraph(commits: Commit[]) {
  const lanes: (string | null)[] = [];
  const laneColor: number[] = [];
  let nextColor = 0;
  const nodes = new Map<string, Node>();
  const pending: { from: string; parent: string; lane: number; color: number; merge: boolean }[] = [];
  let width = 1;

  commits.forEach((c, row) => {
    let lane = lanes.indexOf(c.hash);
    if (lane === -1) {
      lane = lanes.indexOf(null);
      if (lane === -1) lane = lanes.length;
      lanes[lane] = c.hash;
      laneColor[lane] = nextColor++;
    }
    const node: Node = { c, row, lane, color: laneColor[lane]! };
    nodes.set(c.hash, node);
    for (let i = 0; i < lanes.length; i++) if (i !== lane && lanes[i] === c.hash) lanes[i] = null;

    c.parents.forEach((p, k) => {
      let j: number;
      if (k === 0) {
        const existing = lanes.indexOf(p);
        // Le premier parent continue la voie. S'il est déjà attendu sur une autre
        // voie, on garde la plus à gauche : le tronc (main) reste droit.
        if (existing !== -1 && existing !== lane) {
          j = Math.min(existing, lane);
          const other = j === lane ? existing : lane;
          lanes[other] = null;
          // Les arêtes déjà tracées sur l'autre voie rejoignent le parent par une courbe.
          lanes[j] = p;
        } else {
          j = lane;
          lanes[lane] = p;
        }
      } else {
        j = lanes.indexOf(p);
        if (j === -1) {
          j = lanes.indexOf(null);
          if (j === -1) j = lanes.length;
          lanes[j] = p;
          laneColor[j] = nextColor++;
        }
      }
      pending.push({ from: c.hash, parent: p, lane: j, color: laneColor[j]!, merge: k > 0 });
    });
    if (!c.parents.length) lanes[lane] = null;
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    width = Math.max(width, lanes.length, lane + 1);
  });

  const edges: Edge[] = [];
  for (const e of pending) {
    const from = nodes.get(e.from)!;
    const to = nodes.get(e.parent);
    // Parent hors de la fenêtre affichée : prolonger jusqu'en bas.
    const target: Node = to ?? { c: from.c, row: commits.length, lane: e.lane, color: e.color };
    edges.push({ from, to: target, lane: e.lane, color: e.merge ? e.color : from.color === e.color ? from.color : e.color, merge: e.merge });
  }
  return { nodes: [...nodes.values()], edges, width };
}

const x = (lane: number) => PAD + lane * LANE;
const y = (row: number) => row * ROW + ROW / 2;

/** Tracé : courbe vers la voie, ligne droite, puis courbe vers le parent. */
function edgePath(e: Edge) {
  const x1 = x(e.from.lane);
  const y1 = y(e.from.row);
  const xl = x(e.lane);
  const x2 = x(e.to.lane);
  const y2 = y(e.to.row);
  const r = ROW * 0.8;
  let d = `M${x1} ${y1}`;
  if (xl !== x1) d += ` C ${x1} ${y1 + r * 0.6}, ${xl} ${y1 + r * 0.4}, ${xl} ${y1 + r}`;
  const yEnd = x2 !== xl ? y2 - r : y2;
  d += ` L ${xl} ${Math.max(yEnd, xl !== x1 ? y1 + r : y1)}`;
  if (x2 !== xl) d += ` C ${xl} ${y2 - r * 0.4}, ${x2} ${y2 - r * 0.6}, ${x2} ${y2}`;
  return d;
}

function initials(name: string) {
  return name.split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();
}

/** Regroupe « features/orga » + « origin/features/orga » en une seule étiquette. */
function groupRefs(refs: GraphRef[]) {
  const out: { name: string; local: boolean; remote: boolean; head: boolean; tag: boolean }[] = [];
  for (const r of refs) {
    if (r.kind === "tag") {
      out.push({ name: r.name, local: false, remote: false, head: false, tag: true });
      continue;
    }
    const short = r.kind === "remote" ? r.name.split("/").slice(1).join("/") : r.name;
    let g = out.find((o) => !o.tag && o.name === short);
    if (!g) {
      g = { name: short, local: false, remote: false, head: false, tag: false };
      out.push(g);
    }
    if (r.kind === "remote") g.remote = true;
    else g.local = true;
    if (r.kind === "head") g.head = true;
  }
  return out.sort((a, b) => Number(b.head) - Number(a.head) || Number(a.tag) - Number(b.tag));
}

export function GraphView({ commits, onSelect, selected, filter }: { commits: Commit[]; onSelect: (c: Commit) => void; selected?: string | null; filter?: string }) {
  const { nodes, edges, width } = useMemo(() => layoutGraph(commits), [commits]);
  const gw = PAD * 2 + (width - 1) * LANE;
  const match = (c: Commit) => !filter || `${c.subject} ${c.author} ${c.hash} ${c.refs.map((r) => r.name).join(" ")}`.toLowerCase().includes(filter.toLowerCase());
  return (
    <div className="relative" style={{ height: commits.length * ROW }}>
      {/* lignes de fond (survol / sélection) */}
      {nodes.map((n) => (
        <button
          key={n.c.hash}
          onClick={() => onSelect(n.c)}
          className={cn(
            "group absolute left-0 right-0 flex items-center gap-3 pr-4 text-left transition-colors",
            selected === n.c.hash ? "bg-accent/10" : "hover:bg-muted/50",
            !match(n.c) && "opacity-25",
          )}
          style={{ top: n.row * ROW, height: ROW, paddingLeft: gw + 8 }}
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            {groupRefs(n.c.refs).map((g) => {
              const col = PALETTE[n.color % PALETTE.length];
              return (
                <span
                  key={g.name + g.tag}
                  className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", g.head && "ring-1")}
                  style={g.tag ? { background: "rgba(251,191,36,.15)", color: "#fbbf24" } : { background: `${col}22`, color: col, boxShadow: g.head ? `0 0 0 1px ${col}` : undefined }}
                  title={g.tag ? "tag" : `${g.local ? "sur le poste" : ""}${g.local && g.remote ? " + " : ""}${g.remote ? "en ligne" : ""}${g.head ? " · branche courante" : ""}`}
                >
                  {g.tag ? <Tag className="size-3" /> : (
                    <>
                      {g.local && <Laptop className="size-3" />}
                      {g.remote && <Cloud className={cn("size-3", !g.local && "opacity-90")} />}
                    </>
                  )}
                  {g.name}
                </span>
              );
            })}
            {n.c.parents.length > 1 && <GitMerge className="size-3.5 shrink-0 text-muted-foreground" />}
            <span className={cn("truncate", n.c.parents.length > 1 ? "text-muted-foreground" : "text-foreground")}>{n.c.subject}</span>
          </span>
          <span className="flex w-36 shrink-0 items-center gap-2 text-[12px] text-muted-foreground">
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[9px] font-semibold text-foreground">{initials(n.c.author)}</span>
            <span className="truncate">{n.c.author}</span>
          </span>
          <span className="w-24 shrink-0 text-right text-[12px] text-muted-foreground">{relativeTime(n.c.date)}</span>
          <code className="w-16 shrink-0 text-right text-[11px] text-muted-foreground/70 group-hover:text-muted-foreground">{n.c.hash.slice(0, 7)}</code>
        </button>
      ))}
      {/* graphe : un seul SVG continu au-dessus des lignes */}
      <svg className="pointer-events-none absolute left-0 top-0" width={gw} height={commits.length * ROW}>
        <defs>
          <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="3" />
          </filter>
        </defs>
        {edges.map((e, i) => (
          <path key={i} d={edgePath(e)} fill="none" stroke={PALETTE[e.color % PALETTE.length]} strokeWidth={2.5} strokeLinecap="round" opacity={match(e.from.c) ? 0.9 : 0.25} />
        ))}
        {nodes.map((n) => {
          const col = PALETTE[n.color % PALETTE.length]!;
          const head = n.c.refs.some((r) => r.kind === "head");
          const merge = n.c.parents.length > 1;
          return (
            <g key={n.c.hash} opacity={match(n.c) ? 1 : 0.3}>
              {head && <circle cx={x(n.lane)} cy={y(n.row)} r={10} fill={col} opacity={0.45} filter="url(#glow)" />}
              <circle cx={x(n.lane)} cy={y(n.row)} r={merge ? 5.5 : head ? 7.5 : 6.5} fill={merge ? "hsl(var(--card))" : col} stroke={merge ? col : "hsl(var(--card))"} strokeWidth={merge ? 2.5 : 2} />
              {head && <circle cx={x(n.lane)} cy={y(n.row)} r={2.5} fill="hsl(var(--card))" />}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function GitGraph({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const [limit, setLimit] = useState("400");
  const [q, setQ] = useState("");
  const [fetching, setFetching] = useState(false);
  const [detail, setDetail] = useState<{ c: Commit; text: string } | null>(null);
  const { data, error, isLoading, refetch } = useQuery<Commit[]>({ queryKey: ["graph", slug, limit], queryFn: () => call("git_query", { slug, what: "graph", arg: limit }) });

  const summary = useMemo(() => {
    const refs = (data ?? []).flatMap((c) => c.refs);
    const local = new Set(refs.filter((r) => r.kind === "local" || r.kind === "head").map((r) => r.name));
    const remote = new Set(refs.filter((r) => r.kind === "remote").map((r) => r.name.split("/").slice(1).join("/")));
    return { onlyLocal: [...local].filter((b) => !remote.has(b)), onlyRemote: [...remote].filter((b) => !local.has(b)), local: local.size, remote: remote.size };
  }, [data]);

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
    <Card className="overflow-hidden">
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
      <div className="flex flex-wrap items-center gap-4 border-b bg-muted/20 px-4 py-2 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5"><Laptop className="size-3.5" /> sur le poste</span>
        <span className="flex items-center gap-1.5"><Cloud className="size-3.5" /> en ligne</span>
        <span className="flex items-center gap-1.5"><Tag className="size-3.5" /> tag</span>
        <span className="flex items-center gap-1.5"><span className="inline-block size-3 rounded-full border-2 border-muted-foreground" /> merge</span>
        {!!summary.onlyLocal.length && <span className="ml-auto">Non poussées : {summary.onlyLocal.map((b) => <code key={b} className="ml-1 text-foreground">{b}</code>)}</span>}
        {!!summary.onlyRemote.length && <span>Uniquement en ligne : {summary.onlyRemote.map((b) => <code key={b} className="ml-1 text-foreground">{b}</code>)}</span>}
      </div>
      {isLoading && <SkeletonRows rows={10} />}
      {data && !data.length && <Empty title="Aucun commit" />}
      {!!data?.length && (
        <div className="max-h-[calc(100vh-17rem)] overflow-auto py-1">
          <GraphView commits={data} filter={q} selected={detail?.c.hash} onSelect={async (c) => setDetail({ c, text: await call<string>("git_query", { slug, what: "show", arg: c.hash }) })} />
        </div>
      )}
      <Dialog open={!!detail} onClose={() => setDetail(null)} wide title={detail?.c.subject ?? ""} description={detail ? `${detail.c.hash.slice(0, 10)} · ${detail.c.author} · ${new Date(detail.c.date).toLocaleString("fr-FR")}` : undefined}>
        {detail && (
          <>
            <Pre className="max-h-[60vh]">{detail.text}</Pre>
            <Button size="sm" variant="ghost" className="mt-2" onClick={() => { void navigator.clipboard.writeText(detail.c.hash); toast.success("Hash copié"); }}>Copier le hash</Button>
          </>
        )}
      </Dialog>
    </Card>
  );
}
