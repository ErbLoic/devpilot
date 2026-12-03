import { useQuery } from "@tanstack/react-query";
import { Boxes, Copy, ExternalLink, Play, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useProjects } from "@/components/Topbar";
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Input, PageHeader, Pre, SkeletonRows, StatusBadge, Tabs } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call } from "@/lib/api";
import { useApp } from "@/lib/store";

type Tab = "console" | "routes" | "doctrine" | "composer" | "php" | "quality";
const SHORTCUTS = ["cache:clear", "cache:warmup", "debug:router", "debug:container", "debug:config", "debug:autowiring", "debug:event-dispatcher", "debug:messenger", "about", "lint:yaml", "lint:twig", "lint:container", "doctrine:schema:validate", "doctrine:migrations:status", "doctrine:migrations:migrate", "doctrine:migrations:diff", "messenger:stop-workers", "messenger:failed:show", "messenger:failed:retry"];

interface Output { code?: number | null; stdout: string; stderr: string; duration_ms: number; command: string }

export function SymfonyPage() {
  const { activeProject, setPage } = useApp();
  const { data: projects } = useProjects();
  const p = projects?.find((x) => x.slug === activeProject);
  const [tab, setTab] = useState<Tab>("console");
  if (!p) return <div><PageHeader title="Symfony" icon={<Boxes />} /><Card className="mx-6"><Empty icon={<Boxes />} title="Aucun projet actif" description="Sélectionnez un projet Symfony dans la barre supérieure." action={<Button onClick={() => setPage("projects")}>Voir les projets</Button>} /></Card></div>;
  if (!p.config.symfony.enabled) return <div><PageHeader title="Symfony" icon={<Boxes />} /><Card className="mx-6"><Empty title="Symfony n'est pas activé pour ce projet" description="Activez la section [symfony] dans la configuration du projet." /></Card></div>;
  const slug = p.slug;
  return (
    <div>
      <PageHeader title="Symfony" icon={<Boxes />} description={`${p.config.project.name} · exécution ${p.config.symfony.execution}${p.config.symfony.service ? ` (${p.config.symfony.service})` : ""}`} />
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

function OutputView({ out }: { out: Output | null }) {
  if (!out) return null;
  return (
    <div className="mt-3">
      <div className="mb-1 flex items-center gap-2 text-[12px] text-muted-foreground">
        <StatusBadge status={out.code === 0 ? "ok" : "failed"} /> code {out.code ?? "?"} · {out.duration_ms} ms · <code>{out.command}</code>
      </div>
      <Pre className="max-h-[55vh]">{(out.stdout + (out.stderr ? `\n${out.stderr}` : "")).trim() || "(aucune sortie)"}</Pre>
    </div>
  );
}

function ConsoleTab({ slug }: { slug: string }) {
  const { data: commands, error, isLoading } = useQuery<{ name: string; description: string }[]>({ queryKey: ["sf-commands", slug], queryFn: () => call("symfony_info", { slug, what: "commands" }), staleTime: 300_000 });
  const [q, setQ] = useState("");
  const [args, setArgs] = useState("");
  const [out, setOut] = useState<Output | null>(null);
  const [busy, setBusy] = useState(false);
  const available = new Set(commands?.map((c) => c.name));
  const exec = async (line: string) => {
    const parts = line.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return;
    setBusy(true);
    const r = await runAction<Output>((y) => call("symfony_console", { slug, args: parts, confirmed: y, taskId: null }));
    setBusy(false);
    if (r) setOut(r);
  };
  const filtered = commands?.filter((c) => `${c.name} ${c.description}`.toLowerCase().includes(q.toLowerCase())) ?? [];
  return (
    <div className="grid gap-4 xl:grid-cols-[360px_1fr]">
      <Card className="flex max-h-[70vh] flex-col">
        <CardHeader title="Commandes disponibles" description={commands ? `${commands.length} détectées via bin/console list` : undefined} />
        <div className="p-2"><Input placeholder="Rechercher…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        {isLoading && <SkeletonRows />}
        {error && <ErrorBox error={error} />}
        <ul className="min-h-0 flex-1 overflow-auto">
          {filtered.map((c) => (
            <li key={c.name}>
              <button className="w-full px-3 py-1.5 text-left hover:bg-muted/60" onClick={() => setArgs(c.name)}>
                <div className="mono">{c.name}</div>
                <div className="truncate text-[11px] text-muted-foreground">{c.description}</div>
              </button>
            </li>
          ))}
        </ul>
      </Card>
      <div>
        <Card className="p-3">
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void exec(args); }}>
            <div className="flex flex-1 items-center rounded-md border bg-background pl-2.5"><span className="mono text-muted-foreground">bin/console</span><Input className="border-0" value={args} onChange={(e) => setArgs(e.target.value)} placeholder="debug:router --show-controllers" /></div>
            <Button loading={busy} type="submit"><Play /> Exécuter</Button>
          </form>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {SHORTCUTS.filter((s) => !commands || available.has(s)).map((s) => (
              <Button key={s} size="sm" variant="secondary" onClick={() => exec(s)} className={s.includes("migrate") ? "border-warning/40" : ""}>{s}</Button>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">Les commandes destructives (migrations, schema:update --force, fixtures…) demandent une confirmation explicite.</p>
        </Card>
        <OutputView out={out} />
      </div>
    </div>
  );
}

function RoutesTab({ slug, baseUrl }: { slug: string; baseUrl?: string }) {
  const { data, error, isLoading, refetch } = useQuery<{ name: string; path: string; methods: string[]; controller?: string; requirements: Record<string, string> | unknown[] }[]>({ queryKey: ["routes", slug], queryFn: () => call("symfony_info", { slug, what: "routes" }) });
  const [q, setQ] = useState("");
  const list = useMemo(() => (data ?? []).filter((r) => `${r.name} ${r.path} ${r.controller ?? ""}`.toLowerCase().includes(q.toLowerCase())), [data, q]);
  if (error) return <ErrorBox error={error} onRetry={() => refetch()} />;
  return (
    <Card>
      <CardHeader title="Route Explorer" description={data ? `${data.length} routes` : undefined} actions={<div className="relative w-72"><Search className="absolute left-2 top-2 size-4 text-muted-foreground" /><Input className="pl-7" placeholder="Nom, chemin, contrôleur…" value={q} onChange={(e) => setQ(e.target.value)} /></div>} />
      {isLoading && <SkeletonRows rows={8} />}
      <table className="table-base">
        <thead><tr><th>Nom</th><th>Méthodes</th><th>Chemin</th><th>Contrôleur</th><th>Contraintes</th><th /></tr></thead>
        <tbody>
          {list.map((r) => (
            <tr key={r.name}>
              <td className="mono">{r.name}</td>
              <td>{r.methods.map((m) => <Badge key={m} tone={m === "GET" ? "success" : m === "ANY" ? "neutral" : "accent"} className="mr-1">{m}</Badge>)}</td>
              <td className="mono">{r.path}</td>
              <td className="mono max-w-[320px] truncate text-muted-foreground" title={r.controller}>{r.controller}</td>
              <td className="mono text-[11px] text-muted-foreground">{!Array.isArray(r.requirements) ? Object.entries(r.requirements).map(([k, v]) => `${k}: ${v}`).join(", ") : ""}</td>
              <td className="whitespace-nowrap text-right">
                <Button size="icon" variant="ghost" title="Copier le chemin" onClick={() => { void navigator.clipboard.writeText(r.path); toast.success("Chemin copié"); }}><Copy /></Button>
                {baseUrl && !r.path.includes("{") && (r.methods.includes("GET") || r.methods.includes("ANY")) && (
                  <Button size="icon" variant="ghost" title="Ouvrir" onClick={() => runAction(() => call("open_url", { url: baseUrl.replace(/\/$/, "") + r.path }))}><ExternalLink /></Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function TextInfo({ slug, what, title }: { slug: string; what: string; title: string }) {
  const { data, error, isFetching, refetch } = useQuery<string>({ queryKey: ["sf", what, slug], queryFn: () => call("symfony_info", { slug, what }) });
  return (
    <Card>
      <CardHeader title={title} actions={<Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}>Rafraîchir</Button>} />
      {error ? <ErrorBox error={error} /> : <div className="p-3">{data == null ? <SkeletonRows /> : <Pre className="max-h-[50vh]">{data}</Pre>}</div>}
    </Card>
  );
}

function DoctrineTab({ slug }: { slug: string }) {
  const [out, setOut] = useState<Output | null>(null);
  const run = async (args: string[]) => {
    const r = await runAction<Output>((y) => call("symfony_console", { slug, args, confirmed: y, taskId: null }), { title: "Opération Doctrine" });
    if (r) setOut(r);
  };
  return (
    <div className="space-y-4">
      <TextInfo slug={slug} what="migrations" title="État des migrations" />
      <Card className="flex flex-wrap gap-2 p-3">
        <Button variant="secondary" onClick={() => run(["doctrine:schema:validate"])}>Valider le schéma</Button>
        <Button variant="secondary" onClick={() => run(["doctrine:migrations:list"])}>Lister les migrations</Button>
        <Button variant="secondary" onClick={() => run(["doctrine:migrations:diff"])}>Générer un diff</Button>
        <Button variant="danger" onClick={() => run(["doctrine:migrations:migrate"])}>Exécuter les migrations…</Button>
      </Card>
      <OutputView out={out} />
    </div>
  );
}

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
    <div>
      <Card className="flex flex-wrap gap-2 p-3">
        {[["install"], ["validate"], ["audit"], ["outdated", "--direct"], ["show", "--direct"], ["dump-autoload"]].map(([s, a]) => (
          <Button key={s} variant="secondary" loading={busy === s} onClick={() => run(s!, a ? [a] : [])}>{s}</Button>
        ))}
        <Button variant="danger" loading={busy === "update"} onClick={() => run("update")}>update…</Button>
      </Card>
      <OutputView out={out} />
    </div>
  );
}

function PhpTab({ slug }: { slug: string }) {
  const { data, error, isLoading } = useQuery<{ version?: string; binary?: string; extensions: string[]; ini?: string; missing_extensions: string[] }>({ queryKey: ["php", slug], queryFn: () => call("symfony_info", { slug, what: "php" }) });
  if (error) return <ErrorBox error={error} />;
  if (isLoading || !data) return <SkeletonRows />;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader title={`PHP ${data.version ?? ""}`} description={data.binary} />
        <div className="p-4">
          {data.missing_extensions.length ? <div className="mb-3 text-danger">Extensions manquantes : {data.missing_extensions.join(", ")}</div> : <div className="mb-3 text-success">Toutes les extensions requises par composer.json sont chargées.</div>}
          <div className="flex flex-wrap gap-1">{data.extensions.map((e) => <Badge key={e}>{e}</Badge>)}</div>
        </div>
      </Card>
      <Card><CardHeader title="Configuration php.ini" /><div className="p-3"><Pre>{data.ini ?? "—"}</Pre></div></Card>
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
  return (
    <div>
      <Card className="p-3">
        <div className="flex flex-wrap gap-2">
          <Button loading={busy === "tests"} onClick={() => run("tests", null, true)}><Play /> Lancer les tests</Button>
          <Button variant="secondary" loading={busy === "all"} disabled={!tools.length} onClick={() => run("all", null)}>Tous les outils</Button>
          {tools.map((t) => <Button key={t} variant="secondary" size="sm" loading={busy === t} onClick={() => run(t, [t])}>{t}</Button>)}
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">Analyse uniquement : PHP-CS-Fixer et Rector sont lancés en --dry-run, aucun fichier n'est modifié.</p>
      </Card>
      {res?.map((r) => (
        <Card key={r.tool} className="mt-3">
          <CardHeader title={r.tool} description={`${(r.duration_ms / 1000).toFixed(1)} s`} actions={<StatusBadge status={r.success ? "success" : "failed"} />} />
          <div className="p-3"><Pre className="max-h-[40vh]">{r.output || "(aucune sortie)"}</Pre></div>
        </Card>
      ))}
    </div>
  );
}
