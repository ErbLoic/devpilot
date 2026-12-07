import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown, ArrowUp, Cloud, Copy, FileText, GitBranch, GitCommitHorizontal, LogIn, GitMerge, GitPullRequestArrow, Laptop, RefreshCw, Search, Tag } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button, Card, CardHeader, Dialog, Empty, ErrorBox, Input, Pre, Select, SkeletonRows } from "@/components/ui";
import { confirmAction } from "@/lib/actions";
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
  const out: { name: string; ref: string; local: boolean; remote: boolean; head: boolean; tag: boolean }[] = [];
  for (const r of refs) {
    if (r.kind === "tag") {
      out.push({ name: r.name, ref: r.name, local: false, remote: false, head: false, tag: true });
      continue;
    }
    const short = r.kind === "remote" ? r.name.split("/").slice(1).join("/") : r.name;
    let g = out.find((o) => !o.tag && o.name === short);
    if (!g) {
      g = { name: short, ref: r.name, local: false, remote: false, head: false, tag: false };
      out.push(g);
    }
    if (r.kind === "remote") g.remote = true;
    else {
      g.local = true;
      g.ref = r.name;
    }
    if (r.kind === "head") g.head = true;
  }
  return out.sort((a, b) => Number(b.head) - Number(a.head) || Number(a.tag) - Number(b.tag));
}

const DRAG_TYPE = "application/x-devpilot-branch";

/** Branches d'un commit utilisables pour merge/rebase (locales, sinon distantes). */
export function branchesOf(c: Commit) {
  return groupRefs(c.refs).filter((g) => !g.tag);
}

export function GraphView({
  commits,
  onSelect,
  selected,
  filter,
  onContextMenu,
  onDropBranch,
}: {
  commits: Commit[];
  onSelect: (c: Commit, x: number, y: number) => void;
  selected?: string | null;
  filter?: string;
  onContextMenu?: (c: Commit, x: number, y: number) => void;
  onDropBranch?: (source: string, target: Commit) => void;
}) {
  const { nodes, edges, width } = useMemo(() => layoutGraph(commits), [commits]);
  const [dropRow, setDropRow] = useState<string | null>(null);
  const gw = PAD * 2 + (width - 1) * LANE;
  const match = (c: Commit) => !filter || `${c.subject} ${c.author} ${c.hash} ${c.refs.map((r) => r.name).join(" ")}`.toLowerCase().includes(filter.toLowerCase());
  return (
    <div className="relative" style={{ height: commits.length * ROW }}>
      {/* lignes de fond (survol / sélection) */}
      {nodes.map((n) => (
        <button
          key={n.c.hash}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(n.c, e.clientX, e.clientY);
          }}
          onContextMenu={(e) => {
            if (!onContextMenu) return;
            e.preventDefault();
            onContextMenu(n.c, e.clientX, e.clientY);
          }}
          onDragOver={(e) => {
            if (!onDropBranch || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setDropRow(n.c.hash);
          }}
          onDragLeave={() => setDropRow((r) => (r === n.c.hash ? null : r))}
          onDrop={(e) => {
            const src = e.dataTransfer.getData(DRAG_TYPE);
            setDropRow(null);
            if (src && onDropBranch) {
              e.preventDefault();
              onDropBranch(src, n.c);
            }
          }}
          className={cn(
            "group absolute left-0 right-0 flex items-center gap-3 pr-4 text-left transition-colors",
            dropRow === n.c.hash ? "bg-accent/20 ring-1 ring-inset ring-accent" : selected === n.c.hash ? "bg-accent/10" : "hover:bg-muted/50",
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
                  draggable={!g.tag && !!onDropBranch}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(DRAG_TYPE, g.ref);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => setDropRow(null)}
                  className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", g.head && "ring-1", !g.tag && onDropBranch && "cursor-grab active:cursor-grabbing")}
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

type Op =
  | { kind: "merge"; source: string; target: string }
  | { kind: "rebase"; source: string; target: string }
  | { kind: "cherry-pick"; commit: Commit }
  | { kind: "switch"; branch: string };

const OP_LABEL: Record<string, string> = { merge: "fusion (merge)", rebase: "rebase", "cherry-pick": "cherry-pick" };

/** Nom court affiché : « origin/feature/x » → « feature/x ». */
const short = (ref: string, remotes: Set<string>) => (remotes.has(ref) ? ref.split("/").slice(1).join("/") : ref);

export function GitGraph({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const [limit, setLimit] = useState("400");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ c: Commit; text: string } | null>(null);
  const [menu, setMenu] = useState<{ c: Commit; x: number; y: number } | null>(null);
  const [drop, setDrop] = useState<{ source: string; target: string } | null>(null);
  const { data, error, isLoading, refetch } = useQuery<Commit[]>({ queryKey: ["graph", slug, limit], queryFn: () => call("git_query", { slug, what: "graph", arg: limit }) });
  const { data: pendingOp, refetch: refetchOp } = useQuery<string | null>({ queryKey: ["git-operation", slug], queryFn: () => call("git_query", { slug, what: "operation", arg: null }) });

  const head = useMemo(() => data?.flatMap((c) => c.refs).find((r) => r.kind === "head")?.name ?? null, [data]);
  const remoteRefs = useMemo(() => new Set((data ?? []).flatMap((c) => c.refs).filter((r) => r.kind === "remote").map((r) => r.name)), [data]);

  const summary = useMemo(() => {
    const refs = (data ?? []).flatMap((c) => c.refs);
    const local = new Set(refs.filter((r) => r.kind === "local" || r.kind === "head").map((r) => r.name));
    const remote = new Set(refs.filter((r) => r.kind === "remote").map((r) => r.name.split("/").slice(1).join("/")));
    return { onlyLocal: [...local].filter((b) => !remote.has(b)), localList: [...local].sort(), local: local.size, remote: remote.size };
  }, [data]);

  const refresh = () => {
    void refetch();
    void refetchOp();
    void qc.invalidateQueries({ queryKey: ["git-status", slug] });
  };

  const openDetail = async (c: Commit) => {
    setMenu(null);
    setDetail({ c, text: await call<string>("git_query", { slug, what: "show", arg: c.hash }) });
  };

  const git = (action: string, arg: string | null = null, confirmed = true) => call<string>("git_action", { slug, action, arg, paths: null, confirmed });

  /** Lance une action ; l'erreur (conflit…) est affichée et le bandeau d'opération mis à jour. */
  const act = async (key: string, fn: () => Promise<unknown>, success: string) => {
    setBusy(key);
    setMenu(null);
    setDrop(null);
    try {
      await fn();
      toast.success(success);
    } catch (e) {
      toast.error(errorMessage(e), { duration: 10000 });
    }
    setBusy(null);
    refresh();
  };

  const run = (op: Op) => {
    switch (op.kind) {
      case "switch":
        return act("switch", () => git("switch", op.branch), `Branche courante : ${op.branch}`);
      case "merge":
        return act("merge", async () => {
          if (op.target !== head) await git("switch", op.target);
          await git("merge", op.source);
        }, `${op.source} fusionnée dans ${op.target}`);
      case "rebase":
        return act("rebase", async () => {
          if (op.source !== head) await git("switch", op.source);
          await git("rebase", op.target);
        }, `${op.source} rebasée sur ${op.target}`);
      case "cherry-pick":
        return act("cherry-pick", () => git("cherry-pick", op.commit.hash), `Commit ${op.commit.hash.slice(0, 7)} appliqué sur ${head}`);
    }
  };

  const onDropBranch = (source: string, target: Commit) => {
    const t = branchesOf(target).find((b) => b.head) ?? branchesOf(target).find((b) => b.local) ?? branchesOf(target)[0];
    if (!t) {
      toast.info("Déposez la branche sur une ligne qui porte une autre branche.");
      return;
    }
    if (t.ref === source) return;
    setDrop({ source, target: t.ref });
  };

  const simple = async (cmd: "fetch" | "pull" | "push", success: string) => {
    if (cmd === "push") {
      const ok = await confirmAction({ title: "Pousser la branche", message: `Envoyer les commits de ${head ?? "la branche courante"} sur le serveur ?` });
      if (!ok) return;
      const isNew = !!head && summary.onlyLocal.includes(head);
      return act(cmd, () => git("push", isNew ? "set-upstream" : null, true), success);
    }
    return act(cmd, () => git(cmd, null, false), success);
  };

  if (error) return <Card><ErrorBox error={error} onRetry={() => refetch()} /></Card>;
  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Graphe des commits"
        icon={<GitBranch />}
        description={data ? <>Branche courante : <b className="text-foreground">{head ?? "—"}</b> · cliquez sur un commit pour checkout, rebase ou merge — ou glissez une branche sur une autre</> : undefined}
        actions={
          <>
            <div className="relative w-52"><Search className="absolute left-2 top-2 size-4 text-muted-foreground" /><Input className="pl-7" placeholder="Rechercher…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <Button size="sm" variant="secondary" loading={busy === "fetch"} onClick={() => simple("fetch", "Références distantes mises à jour")} title="Récupère les nouveautés du serveur sans rien modifier"><RefreshCw /> Fetch</Button>
            <Button size="sm" variant="secondary" loading={busy === "pull"} onClick={() => simple("pull", "Branche à jour")} title="Récupère et applique les nouveautés (avance rapide uniquement)"><ArrowDown /> Pull</Button>
            <Button size="sm" variant="secondary" loading={busy === "push"} onClick={() => simple("push", "Branche poussée")} title="Envoie vos commits sur le serveur"><ArrowUp /> Push</Button>
          </>
        }
      />
      {pendingOp && (
        <div className="flex flex-wrap items-center gap-3 border-b border-warning/30 bg-warning/10 px-4 py-2.5 text-[13px]">
          <AlertTriangle className="size-4 shrink-0 text-warning" />
          <span className="flex-1">
            <b>{OP_LABEL[pendingOp] ?? pendingOp} en cours avec des conflits.</b> Résolvez les fichiers en conflit (onglet Modifications), puis continuez — ou annulez pour revenir à l'état d'avant.
          </span>
          <Button size="sm" loading={busy === "continue"} onClick={() => act("continue", () => git("continue"), "Opération terminée")}>Continuer</Button>
          <Button size="sm" variant="secondary" loading={busy === "abort"} onClick={() => act("abort", () => git("abort"), "Opération annulée, retour à l'état précédent")}>Annuler</Button>
        </div>
      )}
      {!!summary.onlyLocal.length && (
        <div className="border-b bg-muted/20 px-4 py-1.5 text-[11px] text-muted-foreground">
          <Laptop className="mr-1 inline size-3.5" /> Pas encore poussées : {summary.onlyLocal.map((b) => <code key={b} className="ml-1 text-foreground">{b}</code>)}
        </div>
      )}
      {isLoading && <SkeletonRows rows={10} />}
      {data && !data.length && <Empty title="Aucun commit" />}
      {!!data?.length && (
        <div className="max-h-[calc(100vh-17rem)] overflow-auto py-1" onScroll={() => setMenu(null)}>
          <GraphView
            commits={data}
            filter={q}
            selected={detail?.c.hash ?? menu?.c.hash}
            onSelect={(c, x, y) => setMenu({ c, x, y })}
            onContextMenu={(c, x, y) => setMenu({ c, x, y })}
            onDropBranch={onDropBranch}
          />
        </div>
      )}
      {data && data.length >= Number(limit) && (
        <div className="border-t px-4 py-1.5 text-center">
          <Button size="sm" variant="ghost" onClick={() => setLimit(String(Number(limit) * 2))}>Afficher plus de commits</Button>
        </div>
      )}

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          <NodePanel
            c={menu.c}
            head={head}
            local={summary.localList}
            remote={[...remoteRefs]}
            busy={busy}
            onRun={run}
            onDetail={() => openDetail(menu.c)}
            onCopy={() => { void navigator.clipboard.writeText(menu.c.hash); toast.success("Hash copié"); setMenu(null); }}
          />
        </ContextMenu>
      )}

      <Dialog
        open={!!drop}
        onClose={() => setDrop(null)}
        title="Que voulez-vous faire ?"
        description={drop ? <>Avec <b>{short(drop.source, remoteRefs)}</b> et <b>{short(drop.target, remoteRefs)}</b></> : undefined}
      >
        {drop && (
          <div className="grid gap-2">
            <Choice
              icon={<GitMerge />}
              title={`Fusionner ${short(drop.source, remoteRefs)} dans ${short(drop.target, remoteRefs)}`}
              hint="Crée un commit de fusion. L'historique est conservé tel quel. Le choix le plus sûr."
              loading={busy === "merge"}
              onClick={() => run({ kind: "merge", source: drop.source, target: drop.target })}
            />
            {!remoteRefs.has(drop.source) && (
              <Choice
                icon={<GitPullRequestArrow />}
                title={`Rebaser ${short(drop.source, remoteRefs)} sur ${short(drop.target, remoteRefs)}`}
                hint="Rejoue les commits au-dessus de la cible : historique linéaire. À éviter sur une branche déjà partagée."
                loading={busy === "rebase"}
                onClick={() => run({ kind: "rebase", source: drop.source, target: drop.target })}
              />
            )}
            <p className="pt-1 text-[11px] text-muted-foreground">
              En cas de conflit, un bandeau vous permettra de continuer après résolution ou d'annuler pour revenir à l'état d'avant.
            </p>
          </div>
        )}
      </Dialog>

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

function ContextMenu({ x, y, onClose, children }: { x: number; y: number; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const close = () => onClose();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("click", close);
    window.addEventListener("keydown", esc);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", esc);
      window.removeEventListener("resize", close);
    };
  }, [onClose]);
  const left = Math.max(8, Math.min(x, window.innerWidth - 348));
  const top = Math.max(8, Math.min(y, window.innerHeight - 380));
  return (
    <div role="menu" className="fixed z-50 w-[340px] overflow-hidden rounded-md border bg-card text-[13px] shadow-2xl animate-fade-in" style={{ left, top }} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {children}
    </div>
  );
}

function MenuItem({ icon, onClick, children }: { icon: React.ReactNode; onClick: () => void; children: React.ReactNode }) {
  return (
    <button role="menuitem" className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground" onClick={onClick}>
      {icon}
      <span className="truncate">{children}</span>
    </button>
  );
}

function Choice({ icon, title, hint, loading, onClick }: { icon: React.ReactNode; title: string; hint: string; loading?: boolean; onClick: () => void }) {
  return (
    <button disabled={loading} onClick={onClick} className="flex items-start gap-3 rounded-md border p-3 text-left transition-colors hover:border-accent hover:bg-accent/5 disabled:opacity-60 [&_svg]:mt-0.5 [&_svg]:size-5 [&_svg]:shrink-0 [&_svg]:text-accent">
      {icon}
      <span>
        <span className="block font-medium">{loading ? "En cours…" : title}</span>
        <span className="block text-[12px] text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
}

/** Panneau d'un nœud : checkout, rebase sur…, fusion dans…, cherry-pick. */
function NodePanel({ c, head, local, remote, busy, onRun, onDetail, onCopy }: { c: Commit; head: string | null; local: string[]; remote: string[]; busy: string | null; onRun: (op: Op) => void; onDetail: () => void; onCopy: () => void }) {
  const onNode = branchesOf(c);
  const isHead = c.refs.some((r) => r.kind === "head");
  // Branche sur laquelle on agit : celle du nœud, sinon la branche courante.
  const [subject, setSubject] = useState(onNode.find((b) => b.local)?.ref ?? onNode[0]?.ref ?? head ?? "");
  const subjectLocal = local.includes(subject);
  const others = (list: string[]) => list.filter((b) => b !== subject);
  const defaultTarget = (list: string[]) => others(list).find((b) => b === head) ?? others(list).find((b) => /^(main|master|develop)$/.test(b)) ?? others(list)[0] ?? "";
  const [rebaseOn, setRebaseOn] = useState(defaultTarget([...local, ...remote]));
  const [mergeInto, setMergeInto] = useState(defaultTarget(local));
  const display = (b: string) => (remote.includes(b) ? `${b} (en ligne)` : b);

  return (
    <div className="text-[13px]">
      <div className="border-b px-3 py-2">
        <div className="truncate font-medium">{c.subject}</div>
        <div className="text-[11px] text-muted-foreground">{c.hash.slice(0, 7)} · {c.author} · {relativeTime(c.date)}</div>
      </div>
      {subject ? (
        <div className="space-y-2 border-b px-3 py-2.5">
          <Row label="Branche">
            <Select className="h-8 flex-1" value={subject} onChange={(e) => { setSubject(e.target.value); }}>
              {[...new Set([...onNode.map((b) => b.ref), ...local, ...remote])].map((b) => <option key={b} value={b}>{display(b)}{b === head ? " — courante" : ""}</option>)}
            </Select>
            <Button size="sm" variant="secondary" disabled={subject === head} loading={busy === "switch"} title="Basculer sur cette branche (checkout)"
              onClick={() => onRun({ kind: "switch", branch: remote.includes(subject) ? subject.split("/").slice(1).join("/") : subject })}>
              <LogIn /> Checkout
            </Button>
          </Row>
          <Row label="Rebaser sur">
            <Select className="h-8 flex-1" value={rebaseOn} onChange={(e) => setRebaseOn(e.target.value)} disabled={!subjectLocal}>
              {others([...local, ...remote]).map((b) => <option key={b} value={b}>{display(b)}</option>)}
            </Select>
            <Button size="sm" variant="secondary" disabled={!subjectLocal || !rebaseOn} loading={busy === "rebase"} title={subjectLocal ? `Rejoue ${subject} au-dessus de ${rebaseOn}` : "Seule une branche locale peut être rebasée"}
              onClick={() => onRun({ kind: "rebase", source: subject, target: rebaseOn })}>
              <GitPullRequestArrow /> Rebase
            </Button>
          </Row>
          <Row label="Fusionner dans">
            <Select className="h-8 flex-1" value={mergeInto} onChange={(e) => setMergeInto(e.target.value)}>
              {others(local).map((b) => <option key={b} value={b}>{b}</option>)}
            </Select>
            <Button size="sm" variant="secondary" disabled={!mergeInto} loading={busy === "merge"} title={`Fusionne ${subject} dans ${mergeInto} (bascule sur ${mergeInto} si besoin)`}
              onClick={() => onRun({ kind: "merge", source: subject, target: mergeInto })}>
              <GitMerge /> Merge
            </Button>
          </Row>
        </div>
      ) : null}
      <div className="py-1">
        {head && !isHead && (
          <MenuItem icon={<GitCommitHorizontal />} onClick={() => onRun({ kind: "cherry-pick", commit: c })}>Copier ce commit sur {head} (cherry-pick)</MenuItem>
        )}
        <MenuItem icon={<FileText />} onClick={onDetail}>Voir le détail du commit</MenuItem>
        <MenuItem icon={<Copy />} onClick={onCopy}>Copier le hash</MenuItem>
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}
