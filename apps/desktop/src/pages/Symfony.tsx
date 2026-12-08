import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Boxes, CheckCircle2, Copy, Download, ExternalLink, FileSearch, GitCompare, ListTree, Package, Play, RefreshCw, Search, ShieldAlert, ShieldCheck, Wand2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useProjects } from "@/components/Topbar";
import { Avatar, Badge, Button, Card, CardHeader, Dot, Empty, ErrorBox, Input, PageHeader, Pre, Segmented, SkeletonRows, Tabs } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call } from "@/lib/api";
import { useApp } from "@/lib/store";
import { cn } from "@/lib/utils";
import { methodColor } from "./ApiClient";

type Tab = "console" | "routes" | "doctrine" | "composer" | "php" | "quality";

/** Raccourcis de la console, groupés ; ceux qui modifient la base sont signalés. */
const SHORTCUT_GROUPS: { label: string; items: string[] }[] = [
  { label: "Cache", items: ["cache:clear", "cache:warmup"] },
  { label: "Débogage", items: ["about", "debug:router", "debug:container", "debug:config", "debug:autowiring", "debug:event-dispatcher", "debug:messenger"] },
  { label: "Vérifications", items: ["lint:yaml", "lint:twig", "lint:container", "doctrine:schema:validate"] },
  { label: "Doctrine", items: ["doctrine:migrations:status", "doctrine:migrations:diff", "doctrine:migrations:migrate"] },
  { label: "Messenger", items: ["messenger:stop-workers", "messenger:failed:show", "messenger:failed:retry"] },
];
const RISKY = /migrate|schema:update|fixtures|failed:retry/;

interface Output { code?: number | null; stdout: string; stderr: string; duration_ms: number; command: string }

export function SymfonyPage() {
  const { activeProject, setPage } = useApp();
  const { data: projects } = useProjects();
  const p = projects?.find((x) => x.slug === activeProject);
  const [tab, setTab] = useState<Tab>("console");
  if (!p)
    return (
      <div>
        <PageHeader title="Symfony" icon={<Boxes />} />
        <Card className="mx-6"><Empty icon={<Boxes />} title="Aucun projet actif" description="Sélectionnez un projet Symfony dans la barre latérale." action={<Button onClick={() => setPage("projects")}>Voir les projets</Button>} /></Card>
      </div>
    );
  if (!p.config.symfony.enabled)
    return (
      <div>
        <PageHeader title="Symfony" icon={<Boxes />} />
        <Card className="mx-6"><Empty icon={<Boxes />} title="Symfony n'est pas activé pour ce projet" description="Activez Symfony dans les réglages du projet." action={<Button variant="secondary" onClick={() => setPage("projects")}>Ouvrir les réglages</Button>} /></Card>
      </div>
    );
  const slug = p.slug;
  const sf = p.config.symfony;
  return (
    <div>
      <PageHeader
        title="Symfony"
        icon={<Boxes />}
        description={
          <span className="flex items-center gap-2">
            <Avatar name={p.config.project.name} color={p.config.project.color} size="sm" className="size-5 rounded-md text-[10px]" />
            {p.config.project.name}
          </span>
        }
        actions={
          <span className="flex items-center gap-1.5">
            {p.config.project.php_version && <Badge>PHP {p.config.project.php_version}</Badge>}
            <Badge tone="accent">{sf.execution === "docker" ? `Docker · ${sf.service ?? "php"}` : sf.execution === "wsl" ? "WSL" : "Local"}</Badge>
            {sf.use_symfony_server && <Badge>symfony server</Badge>}
          </span>
        }
      />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "console", label: "Console" }, { id: "routes", label: "Routes" }, { id: "doctrine", label: "Doctrine" }, { id: "composer", label: "Composer" }, { id: "php", label: "PHP" }, { id: "quality", label: "Qualité & tests" }]} />
      <div className="p-6">
        {tab === "console" && <ConsoleTab slug={slug} />}
        {tab === "routes" && <RoutesTab slug={slug} baseUrl={p.config.project.url} />}
        {tab === "doctrine" && <DoctrineTab slug={slug} />}
        {tab === "composer" && <ComposerTab slug={slug} />}
        {tab === "php" && <PhpTab slug={slug} />}
        {tab === "quality" && <QualityTab slug={slug} tools={p.config.quality.tools} />}
      </div>
    </div>
  );
}

function OutputView({ out, className }: { out: Output | null; className?: string }) {
  if (!out) return null;
  const ok = out.code === 0;
  const text = (out.stdout + (out.stderr ? `\n${out.stderr}` : "")).trim();
  return (
    <Card className={cn("overflow-hidden", className)}>
      <div className="flex items-center gap-2.5 border-b bg-muted/30 px-4 py-2 text-[12px]">
        <Dot tone={ok ? "success" : "danger"} />
        <code className="min-w-0 flex-1 truncate font-mono text-[12px]">{out.command}</code>
        <span className={cn("tabular-nums", ok ? "text-muted-foreground" : "text-danger")}>code {out.code ?? "?"}</span>
        <span className="tabular-nums text-muted-foreground">{(out.duration_ms / 1000).toFixed(1).replace(".", ",")} s</span>
        <Button size="icon" variant="ghost" className="size-7" title="Copier la sortie" aria-label="Copier la sortie" onClick={() => { void navigator.clipboard.writeText(text); toast.success("Sortie copiée"); }}>
          <Copy />
        </Button>
      </div>
      <Pre className="max-h-[55vh] rounded-none border-0">{text || "(aucune sortie)"}</Pre>
    </Card>
  );
}

function ConsoleTab({ slug }: { slug: string }) {
  const { data: commands, error, isLoading } = useQuery<{ name: string; description: string }[]>({ queryKey: ["sf-commands", slug], queryFn: () => call("symfony_info", { slug, what: "commands" }), staleTime: 300_000 });
  const [q, setQ] = useState("");
  const [args, setArgs] = useState("");
  const [out, setOut] = useState<Output | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const available = new Set(commands?.map((c) => c.name));
  const exec = async (line: string) => {
    const parts = line.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return;
    setBusy(line);
    const r = await runAction<Output>((y) => call("symfony_console", { slug, args: parts, confirmed: y, taskId: null }));
    setBusy(null);
    if (r) setOut(r);
  };
  const groups = useMemo(() => {
    const m = new Map<string, { name: string; description: string }[]>();
    for (const c of commands ?? []) {
      if (!`${c.name} ${c.description}`.toLowerCase().includes(q.toLowerCase())) continue;
      const ns = c.name.includes(":") ? c.name.split(":")[0]! : "général";
      m.set(ns, [...(m.get(ns) ?? []), c]);
    }
    return [...m.entries()];
  }, [commands, q]);

  return (
    <div className="grid gap-4 xl:grid-cols-[320px_1fr]">
      <Card className="flex max-h-[calc(100vh-15rem)] min-h-[320px] flex-col overflow-hidden">
        <div className="border-b p-3">
          <div className="relative">
            <Search className="absolute left-2.5 top-2 size-4 text-muted-foreground" />
            <Input className="pl-8" placeholder={commands ? `Filtrer ${commands.length} commandes…` : "Filtrer les commandes…"} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        {isLoading && <SkeletonRows />}
        {error && <div className="p-3"><ErrorBox error={error} /></div>}
        <div className="min-h-0 flex-1 overflow-auto py-1">
          {groups.map(([ns, list]) => (
            <div key={ns} className="pb-1">
              <div className="sticky top-0 bg-card/95 px-3 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground backdrop-blur">{ns}</div>
              {list.map((c) => (
                <button key={c.name} className={cn("block w-full px-3 py-1.5 text-left transition-colors hover:bg-muted/60", args === c.name && "bg-accent/10")} onClick={() => setArgs(c.name)} onDoubleClick={() => exec(c.name)} title="Double-clic pour exécuter">
                  <span className="flex items-center gap-1.5 font-mono text-[12px]">
                    {c.name}
                    {RISKY.test(c.name) && <AlertTriangle className="size-3 text-warning" />}
                  </span>
                  <span className="block truncate text-[11px] text-muted-foreground">{c.description}</span>
                </button>
              ))}
            </div>
          ))}
          {commands && !groups.length && <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">Aucune commande ne correspond.</p>}
        </div>
      </Card>

      <div className="min-w-0 space-y-4">
        <Card className="overflow-hidden">
          <form className="flex items-center gap-2 p-3" onSubmit={(e) => { e.preventDefault(); void exec(args); }}>
            <div className="flex h-9 min-w-0 flex-1 items-center rounded-lg border bg-background pl-3 font-mono text-[12.5px] focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/20">
              <span className="text-accent">›</span>
              <span className="ml-2 shrink-0 text-muted-foreground">bin/console</span>
              <input className="h-full min-w-0 flex-1 bg-transparent px-2 outline-none placeholder:text-muted-foreground/60" value={args} onChange={(e) => setArgs(e.target.value)} placeholder="debug:router --show-controllers" aria-label="Arguments de bin/console" />
            </div>
            <Button loading={busy === args && !!args} type="submit" disabled={!args.trim()}><Play /> Exécuter</Button>
          </form>
          <div className="space-y-2.5 border-t bg-muted/20 px-3 py-3">
            {SHORTCUT_GROUPS.map((g) => {
              const items = g.items.filter((s) => !commands || available.has(s));
              if (!items.length) return null;
              return (
                <div key={g.label} className="flex flex-wrap items-center gap-1.5">
                  <span className="w-24 shrink-0 text-[11.5px] text-muted-foreground">{g.label}</span>
                  {items.map((s) => (
                    <button
                      key={s}
                      onClick={() => exec(s)}
                      disabled={!!busy}
                      className={cn("flex items-center gap-1 rounded-md border bg-card px-2 py-0.5 font-mono text-[11.5px] transition-colors hover:border-accent/40 hover:text-accent disabled:opacity-50", RISKY.test(s) && "border-warning/40 text-warning hover:border-warning hover:text-warning")}
                    >
                      {busy === s && <RefreshCw className="size-3 animate-spin" />}
                      {s.replace(/^doctrine:migrations:/, "migrations:")}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
          <p className="flex items-center gap-1.5 border-t px-3 py-2 text-[11.5px] text-muted-foreground">
            <ShieldAlert className="size-3.5 text-warning" /> Les commandes qui modifient la base (migrations, schema:update --force, fixtures…) demandent une confirmation.
          </p>
        </Card>
        {out ? <OutputView out={out} /> : <p className="px-1 text-[12px] text-muted-foreground">Choisissez une commande à gauche (double-clic pour l'exécuter) ou utilisez un raccourci.</p>}
      </div>
    </div>
  );
}

type Route = { name: string; path: string; methods: string[]; controller?: string; requirements: Record<string, string> | unknown[] };

function PathView({ path }: { path: string }) {
  return (
    <span className="font-mono text-[12px]">
      {path.split(/(\{[^}]+\})/).map((part, i) => (part.startsWith("{") ? <span key={i} className="text-accent">{part}</span> : <span key={i}>{part}</span>))}
    </span>
  );
}

function RoutesTab({ slug, baseUrl }: { slug: string; baseUrl?: string }) {
  const { data, error, isLoading, refetch } = useQuery<Route[]>({ queryKey: ["routes", slug], queryFn: () => call("symfony_info", { slug, what: "routes" }) });
  const [q, setQ] = useState("");
  const [method, setMethod] = useState<"all" | "GET" | "POST" | "other">("all");
  const [internal, setInternal] = useState(false);
  const list = useMemo(
    () =>
      (data ?? []).filter((r) => {
        if (!internal && r.name.startsWith("_")) return false;
        if (method === "GET" && !r.methods.includes("GET")) return false;
        if (method === "POST" && !r.methods.includes("POST")) return false;
        if (method === "other" && r.methods.every((m) => m === "GET" || m === "POST")) return false;
        return `${r.name} ${r.path} ${r.controller ?? ""}`.toLowerCase().includes(q.toLowerCase());
      }),
    [data, q, method, internal],
  );
  if (error) return <ErrorBox error={error} onRetry={() => refetch()} />;
  const hidden = data?.filter((r) => r.name.startsWith("_")).length ?? 0;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-80">
          <Search className="absolute left-2.5 top-2 size-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Nom, chemin, contrôleur…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Segmented value={method} onChange={setMethod} options={[{ id: "all", label: "Toutes" }, { id: "GET", label: "GET" }, { id: "POST", label: "POST" }, { id: "other", label: "Autres" }]} />
        {!!hidden && (
          <button className="text-[12px] text-muted-foreground hover:text-foreground" onClick={() => setInternal(!internal)}>
            {internal ? "Masquer" : "Afficher"} les routes internes ({hidden})
          </button>
        )}
        <span className="ml-auto text-[12px] tabular-nums text-muted-foreground">{data ? `${list.length} / ${data.length} routes` : ""}</span>
      </div>
      <Card className="overflow-hidden">
        {isLoading && <SkeletonRows rows={8} />}
        <ul className="divide-y">
          {list.map((r) => {
            const reqs = !Array.isArray(r.requirements) ? Object.entries(r.requirements) : [];
            const openable = baseUrl && !r.path.includes("{") && (r.methods.includes("GET") || r.methods.includes("ANY"));
            return (
              <li key={r.name} className="group flex items-center gap-4 px-4 py-2.5 hover:bg-muted/30">
                <span className="flex w-24 shrink-0 flex-wrap gap-x-2">
                  {r.methods.map((m) => <span key={m} className={cn("font-mono text-[10.5px] font-bold", m === "ANY" ? "text-muted-foreground" : methodColor(m))}>{m}</span>)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate"><PathView path={r.path} /></span>
                  <span className="block truncate text-[11px] text-muted-foreground" title={r.controller}>
                    <span className="font-mono">{r.name}</span>
                    {r.controller && <> · {r.controller.replace(/^App\\Controller\\/, "")}</>}
                  </span>
                </span>
                {!!reqs.length && (
                  <span className="hidden shrink-0 gap-1 lg:flex">
                    {reqs.map(([k, v]) => <code key={k} className="rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">{k}: {String(v)}</code>)}
                  </span>
                )}
                <span className="flex shrink-0 opacity-0 transition-opacity group-hover:opacity-100">
                  <Button size="icon" variant="ghost" title="Copier le chemin" aria-label="Copier le chemin" onClick={() => { void navigator.clipboard.writeText(r.path); toast.success("Chemin copié"); }}><Copy /></Button>
                  {openable && <Button size="icon" variant="ghost" title="Ouvrir dans le navigateur" aria-label="Ouvrir dans le navigateur" onClick={() => runAction(() => call("open_url", { url: baseUrl.replace(/\/$/, "") + r.path }))}><ExternalLink /></Button>}
                </span>
              </li>
            );
          })}
        </ul>
        {data && !list.length && <Empty icon={<ListTree />} title="Aucune route" description="Aucune route ne correspond à ces filtres." />}
      </Card>
    </div>
  );
}

/** Tuile d'action : un titre, une explication courte, un bouton. */
function ActionTile({ icon, title, description, onClick, loading, danger, label = "Lancer" }: { icon: React.ReactNode; title: string; description: string; onClick: () => void; loading?: boolean; danger?: boolean; label?: string }) {
  return (
    <div className={cn("flex items-start gap-3 rounded-xl border bg-card p-4 shadow-card", danger && "border-danger/25")}>
      <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4", danger && "bg-danger/10 text-danger")}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{title}</span>
        <span className="mt-0.5 block text-[12px] leading-snug text-muted-foreground">{description}</span>
      </span>
      <Button size="sm" variant={danger ? "danger" : "secondary"} loading={loading} onClick={onClick}>{label}</Button>
    </div>
  );
}

function DoctrineTab({ slug }: { slug: string }) {
  const { data: status, error, isFetching, refetch } = useQuery<string>({ queryKey: ["sf", "migrations", slug], queryFn: () => call("symfony_info", { slug, what: "migrations" }) });
  const [out, setOut] = useState<Output | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const pending = Number(/New\s+(\d+)/.exec(status ?? "")?.[1] ?? 0);
  const executed = /Executed\s+(\d+)/.exec(status ?? "")?.[1];
  const run = async (args: string[]) => {
    setBusy(args[0]!);
    const r = await runAction<Output>((y) => call("symfony_console", { slug, args, confirmed: y, taskId: null }), { title: "Opération Doctrine" });
    setBusy(null);
    if (r) setOut(r);
    void refetch();
  };
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
      <div className="min-w-0 space-y-4">
        <Card className="overflow-hidden">
          <CardHeader
            title="Migrations"
            description={status == null ? "Lecture de l'état…" : pending ? `${pending} migration(s) en attente · ${executed ?? "?"} déjà exécutée(s)` : `Base à jour · ${executed ?? "?"} migration(s) exécutée(s)`}
            icon={pending ? <AlertTriangle className="text-warning" /> : <CheckCircle2 className="text-success" />}
            actions={<Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}><RefreshCw /> Rafraîchir</Button>}
          />
          {error ? <div className="p-3"><ErrorBox error={error} /></div> : status == null ? <SkeletonRows /> : <Pre className="max-h-[40vh] rounded-none border-0">{status}</Pre>}
        </Card>
        <OutputView out={out} />
      </div>
      <div className="space-y-3">
        <ActionTile icon={<ShieldCheck />} title="Valider le schéma" description="Compare le mapping des entités à la base." loading={busy === "doctrine:schema:validate"} onClick={() => run(["doctrine:schema:validate"])} />
        <ActionTile icon={<ListTree />} title="Lister les migrations" description="Toutes les versions et leur état." loading={busy === "doctrine:migrations:list"} onClick={() => run(["doctrine:migrations:list"])} />
        <ActionTile icon={<GitCompare />} title="Générer un diff" description="Crée une migration à partir des écarts détectés." loading={busy === "doctrine:migrations:diff"} onClick={() => run(["doctrine:migrations:diff"])} />
        <ActionTile icon={<Play />} title="Exécuter les migrations" description="Modifie la base : confirmation demandée." danger label="Exécuter…" loading={busy === "doctrine:migrations:migrate"} onClick={() => run(["doctrine:migrations:migrate"])} />
      </div>
    </div>
  );
}

const COMPOSER: { sub: string; args?: string[]; icon: React.ReactNode; title: string; description: string }[] = [
  { sub: "install", icon: <Download />, title: "Installer", description: "Installe les dépendances du composer.lock." },
  { sub: "validate", icon: <CheckCircle2 />, title: "Valider", description: "Vérifie composer.json et la cohérence du lock." },
  { sub: "audit", icon: <ShieldCheck />, title: "Audit de sécurité", description: "Recherche les vulnérabilités connues." },
  { sub: "outdated", args: ["--direct"], icon: <FileSearch />, title: "Paquets obsolètes", description: "Dépendances directes ayant une version plus récente." },
  { sub: "show", args: ["--direct"], icon: <Package />, title: "Dépendances directes", description: "Liste les paquets requis et leur version." },
  { sub: "dump-autoload", icon: <Wand2 />, title: "Régénérer l'autoload", description: "Utile après l'ajout de classes ou d'espaces de noms." },
];

function ComposerTab({ slug }: { slug: string }) {
  const [out, setOut] = useState<Output | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (sub: string, args: string[] = []) => {
    setBusy(sub);
    const r = await runAction<Output>((y) => call("composer_run", { slug, sub, args, confirmed: y, taskId: null }));
    setBusy(null);
    if (r) setOut(r);
  };
  return (
    <div className="space-y-4">
      <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
        {COMPOSER.map((c) => <ActionTile key={c.sub} icon={c.icon} title={c.title} description={c.description} loading={busy === c.sub} onClick={() => run(c.sub, c.args)} />)}
        <ActionTile icon={<RefreshCw />} title="Mettre à jour (update)" description="Change les versions du composer.lock : confirmation demandée." danger label="Mettre à jour…" loading={busy === "update"} onClick={() => run("update")} />
      </div>
      <OutputView out={out} />
    </div>
  );
}

function PhpTab({ slug }: { slug: string }) {
  const { data, error, isLoading } = useQuery<{ version?: string; binary?: string; extensions: string[]; ini?: string; missing_extensions: string[] }>({ queryKey: ["php", slug], queryFn: () => call("symfony_info", { slug, what: "php" }) });
  if (error) return <ErrorBox error={error} />;
  if (isLoading || !data) return <Card><SkeletonRows /></Card>;
  const missing = data.missing_extensions;
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_1fr]">
      <Card className="overflow-hidden">
        <div className="flex items-center gap-4 border-b p-5">
          <span className="grid size-12 place-items-center rounded-xl bg-[#777bb3]/15 font-display text-[15px] font-bold text-[#8b8fd0]">php</span>
          <span className="min-w-0">
            <span className="block font-display text-[22px] font-semibold leading-tight tabular-nums">{data.version ?? "?"}</span>
            <span className="block truncate font-mono text-[11.5px] text-muted-foreground">{data.binary}</span>
          </span>
        </div>
        <div className={cn("flex items-start gap-2 border-b px-5 py-3 text-[12.5px]", missing.length ? "bg-danger/[0.06] text-danger" : "text-success")}>
          {missing.length ? <AlertTriangle className="mt-0.5 size-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0" />}
          {missing.length ? <span>Extensions requises par composer.json mais absentes : <b>{missing.join(", ")}</b></span> : "Toutes les extensions requises par composer.json sont chargées."}
        </div>
        <div className="p-5">
          <div className="mb-2 text-[11.5px] font-medium uppercase tracking-[0.08em] text-muted-foreground">{data.extensions.length} extensions chargées</div>
          <div className="flex flex-wrap gap-1.5">
            {missing.map((e) => <Badge key={e} tone="danger">{e}</Badge>)}
            {data.extensions.map((e) => <Badge key={e}>{e}</Badge>)}
          </div>
        </div>
      </Card>
      <Card className="overflow-hidden">
        <CardHeader title="php.ini" description="Valeurs effectives principales." />
        <Pre className="rounded-none border-0">{data.ini ?? "—"}</Pre>
      </Card>
    </div>
  );
}

function QualityTab({ slug, tools }: { slug: string; tools: string[] }) {
  const [res, setRes] = useState<{ tool: string; success: boolean; duration_ms: number; output: string }[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, toolList: string[] | null, tests = false) => {
    setBusy(key);
    const r = await runAction<typeof res>(() => call("quality", { slug, tools: toolList, tests, taskId: null }));
    setBusy(null);
    if (r) setRes(r);
  };
  const failed = res?.filter((r) => !r.success).length ?? 0;
  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center gap-2 p-3">
        <Button loading={busy === "tests"} onClick={() => run("tests", null, true)}><Play /> Lancer les tests</Button>
        <Button variant="secondary" loading={busy === "all"} disabled={!tools.length} onClick={() => run("all", null)}><ShieldCheck /> Tous les outils</Button>
        <span className="mx-1 h-5 w-px bg-border" />
        {tools.map((t) => (
          <Button key={t} variant="outline" size="sm" loading={busy === t} onClick={() => run(t, [t])}>{t}</Button>
        ))}
        {!tools.length && <span className="text-[12px] text-muted-foreground">Aucun outil d'analyse configuré pour ce projet.</span>}
        <span className="ml-auto text-[11.5px] text-muted-foreground">Analyse seule : PHP-CS-Fixer et Rector en --dry-run.</span>
      </Card>
      {res && (
        <div className={cn("flex items-center gap-2 text-[13px]", failed ? "text-danger" : "text-success")}>
          {failed ? <AlertTriangle className="size-4" /> : <CheckCircle2 className="size-4" />}
          {failed ? `${failed} outil(s) en échec sur ${res.length}` : `${res.length} vérification(s) réussie(s)`}
        </div>
      )}
      {res?.map((r) => (
        <Card key={r.tool} className={cn("overflow-hidden", !r.success && "border-danger/30")}>
          <div className="flex items-center gap-2.5 border-b bg-muted/30 px-4 py-2.5">
            <Dot tone={r.success ? "success" : "danger"} />
            <span className="font-medium">{r.tool}</span>
            <span className={cn("text-[12px]", r.success ? "text-success" : "text-danger")}>{r.success ? "réussi" : "en échec"}</span>
            <span className="ml-auto text-[12px] tabular-nums text-muted-foreground">{(r.duration_ms / 1000).toFixed(1).replace(".", ",")} s</span>
          </div>
          <Pre className="max-h-[40vh] rounded-none border-0">{r.output || "(aucune sortie)"}</Pre>
        </Card>
      ))}
    </div>
  );
}
