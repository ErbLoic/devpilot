import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Database, Download, History, Lock, Pencil, Play, Plus, Save, Search, Table2, Trash2, Unlock } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, CardHeader, Dialog, Empty, ErrorBox, Input, Kbd, Label, Select, SkeletonRows, Tabs, Textarea } from "@/components/ui";
import { PathInput } from "@/components/PathInput";
import { confirmAction, runAction } from "@/lib/actions";
import { call, errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";

type Kind = "mysql" | "postgres" | "sqlite" | "mssql";
interface Conn { name: string; kind: Kind; host: string; port: number; database: string; user: string; path?: string | null; read_only: boolean; environment: string; project?: string | null; windows_auth?: boolean; trust_server_certificate?: boolean }
interface ConnRow { connection: Conn; local: boolean }
interface Result { columns: string[]; rows: unknown[][]; affected?: number | null; truncated: boolean; duration_ms: number }
interface Suggestion { name: string; kind: Kind; host: string; port: number; container: string }

const DEFAULT_PORT: Record<Kind, number> = { mysql: 3306, postgres: 5432, sqlite: 0, mssql: 1433 };

function cellText(v: unknown) {
  if (v === null || v === undefined) return "NULL";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

function download(name: string, content: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
}

function toCsv(r: Result) {
  const esc = (s: string) => (/[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return [r.columns.map(esc).join(","), ...r.rows.map((row) => row.map((c) => esc(c === null ? "" : cellText(c))).join(","))].join("\n");
}

function ResultTable({ r }: { r: Result }) {
  if (r.affected != null) return <div className="p-4 text-success">{r.affected} ligne(s) affectée(s) en {r.duration_ms} ms.</div>;
  return (
    <div>
      <div className="flex items-center gap-2 border-b bg-card/40 px-4 py-1.5 text-[12px] text-muted-foreground">
        {r.rows.length} ligne(s){r.truncated && " (limite de 5 000 atteinte)"} · {r.duration_ms} ms
        <span className="ml-auto" />
        <Button size="sm" variant="ghost" onClick={() => download("resultat.csv", toCsv(r), "text/csv")}><Download /> CSV</Button>
        <Button size="sm" variant="ghost" onClick={() => download("resultat.json", JSON.stringify(r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i]]))), null, 2), "application/json")}><Download /> JSON</Button>
      </div>
      <div className="max-h-[50vh] overflow-auto">
        <table className="table-base">
          <thead><tr>{r.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{r.rows.map((row, i) => <tr key={i}>{row.map((c, j) => <td key={j} className={cn("mono max-w-[320px] truncate", c === null && "text-muted-foreground")} title={cellText(c)}>{cellText(c)}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

function ConnectionDialog({ initial, onClose }: { initial: Partial<Conn>; onClose: () => void }) {
  const qc = useQueryClient();
  const [c, setC] = useState<Conn>({ name: "", kind: "mysql", host: "127.0.0.1", port: 3306, database: "", user: "", path: null, read_only: true, environment: "local", project: null, ...initial });
  const [pw, setPw] = useState("");
  const local = c.kind === "sqlite" || ["localhost", "127.0.0.1", "::1"].includes(c.host);
  const save = async () => {
    try {
      await call("db_save", { connection: c, password: c.kind === "sqlite" ? null : pw || null });
      qc.invalidateQueries({ queryKey: ["db-conns"] });
      toast.success("Connexion enregistrée (mot de passe dans le Gestionnaire d'identifiants)");
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <Dialog open onClose={onClose} title="Connexion" footer={<Button onClick={save} disabled={!c.name}><Save /> Enregistrer</Button>}>
      <div className="grid grid-cols-2 gap-3">
        <div><Label>Nom</Label><Input value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} /></div>
        <div><Label>Type</Label><Select className="w-full" value={c.kind} onChange={(e) => { const k = e.target.value as Kind; setC({ ...c, kind: k, port: DEFAULT_PORT[k] }); }}><option value="mysql">MySQL / MariaDB</option><option value="postgres">PostgreSQL</option><option value="sqlite">SQLite</option><option value="mssql">SQL Server</option></Select></div>
        {c.kind === "sqlite" ? (
          <div className="col-span-2"><Label>Fichier</Label><PathInput directory={false} title="Choisir le fichier SQLite" filters={[{ name: "Base SQLite", extensions: ["db", "sqlite", "sqlite3", "db3"] }, { name: "Tous les fichiers", extensions: ["*"] }]} value={c.path ?? ""} onChange={(v) => setC({ ...c, path: v })} placeholder="C:\\Dev\\projet\\var\\data.db" /></div>
        ) : (
          <>
            <div><Label>Hôte</Label><Input value={c.host} onChange={(e) => setC({ ...c, host: e.target.value, read_only: ["localhost", "127.0.0.1", "::1"].includes(e.target.value) ? c.read_only : true })} /></div>
            <div><Label>Port</Label><Input type="number" value={c.port} onChange={(e) => setC({ ...c, port: Number(e.target.value) })} /></div>
            <div><Label>Base</Label><Input value={c.database} onChange={(e) => setC({ ...c, database: e.target.value })} /></div>
            <div><Label>Utilisateur</Label><Input value={c.user} onChange={(e) => setC({ ...c, user: e.target.value })} /></div>
            {c.kind === "mssql" && (
              <div className="col-span-2 flex flex-wrap gap-4">
                <label className="flex items-center gap-2"><input type="checkbox" checked={!!c.windows_auth} onChange={(e) => setC({ ...c, windows_auth: e.target.checked })} /> Authentification Windows intégrée</label>
                <label className={cn("flex items-center gap-2", !local && "opacity-50")} title={local ? undefined : "Interdit pour une base distante"}>
                  <input type="checkbox" disabled={!local} checked={!!c.trust_server_certificate && local} onChange={(e) => setC({ ...c, trust_server_certificate: e.target.checked })} /> Faire confiance au certificat (local / Docker uniquement)
                </label>
              </div>
            )}
            {!(c.kind === "mssql" && c.windows_auth) && (
            <div className="col-span-2"><Label hint="Gestionnaire d'identifiants Windows">Mot de passe</Label><Input type="password" autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} placeholder={initial.name ? "(inchangé si vide)" : ""} /></div>
            )}
          </>
        )}
        <div><Label>Environnement</Label><Input value={c.environment} onChange={(e) => setC({ ...c, environment: e.target.value })} placeholder="local, docker, recette…" /></div>
        <label className="flex items-end gap-2 pb-2">
          <input type="checkbox" checked={c.read_only} onChange={async (e) => {
            if (!e.target.checked && !local && !(await confirmAction({ title: "Autoriser l'écriture", message: `« ${c.host} » n'est pas une base locale. Autoriser les requêtes d'écriture ?`, danger: true }))) return;
            setC({ ...c, read_only: e.target.checked });
          }} /> Lecture seule
        </label>
      </div>
      {!local && <p className="mt-3 text-[12px] text-warning">Base non locale : lecture seule activée par défaut.</p>}
    </Dialog>
  );
}

const KIND_LABEL: Record<Kind, { short: string; name: string; color: string }> = {
  postgres: { short: "Pg", name: "PostgreSQL", color: "#336791" },
  mysql: { short: "My", name: "MySQL / MariaDB", color: "#c26b0a" },
  sqlite: { short: "Sq", name: "SQLite", color: "#0f80cc" },
  mssql: { short: "MS", name: "SQL Server", color: "#b8323a" },
};

function KindIcon({ kind }: { kind: Kind }) {
  const k = KIND_LABEL[kind] ?? KIND_LABEL.sqlite;
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-md font-mono text-[10.5px] font-bold text-white shadow-raised" style={{ background: k.color }} title={k.name}>
      {k.short}
    </span>
  );
}

export function DatabasesPage() {
  const qc = useQueryClient();
  const { data: conns, error } = useQuery<ConnRow[]>({ queryKey: ["db-conns"], queryFn: () => call("db_connections") });
  const { data: sugg } = useQuery<Suggestion[]>({ queryKey: ["db-sugg"], queryFn: () => call("db_suggestions") });
  const [sel, setSel] = useState<string | null>(null);
  const [edit, setEdit] = useState<Partial<Conn> | null>(null);
  const current = conns?.find((c) => c.connection.name === sel) ?? conns?.[0];
  const detected = sugg?.filter((s) => !conns?.some((c) => c.connection.port === s.port && c.connection.host === s.host)) ?? [];
  useEffect(() => {
    if (!sel && conns?.[0]) setSel(conns[0].connection.name);
  }, [conns, sel]);

  return (
    <div className="flex h-[calc(100vh-3rem)]">
      <aside className="flex w-[260px] shrink-0 flex-col border-r bg-sidebar/40">
        <div className="flex items-center justify-between gap-2 px-4 pb-3 pt-4">
          <div className="min-w-0">
            <h1 className="font-display text-[15px] font-semibold tracking-tight">Bases de données</h1>
            <div className="truncate text-[11.5px] text-muted-foreground" title="MySQL / MariaDB, PostgreSQL, SQLite, SQL Server · mots de passe dans le Gestionnaire d'identifiants Windows">
              Mots de passe : coffre Windows
            </div>
          </div>
          <Button size="icon" className="h-8 w-8" onClick={() => setEdit({})} aria-label="Nouvelle connexion" title="Nouvelle connexion">
            <Plus />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-2 pb-3">
          {error && <ErrorBox error={error} />}
          {conns && !conns.length && <div className="px-3 py-4 text-[12px] text-muted-foreground">Aucune connexion.</div>}
          <div className="space-y-px">
            {conns?.map(({ connection: c, local }) => {
              const active = current?.connection.name === c.name;
              return (
                <div key={c.name} className={cn("group flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors", active ? "bg-muted shadow-[inset_0_0_0_1px_hsl(var(--border))]" : "hover:bg-muted/50")}>
                  <button className="flex min-w-0 flex-1 items-center gap-2.5 text-left" onClick={() => setSel(c.name)}>
                    <KindIcon kind={c.kind} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 font-medium">
                        <span className="truncate">{c.name}</span>
                        {c.read_only ? <Lock className="size-3 shrink-0 text-warning" aria-label="lecture seule" /> : null}
                      </span>
                      <span className="block truncate text-[11.5px] text-muted-foreground">
                        {c.kind === "sqlite" ? c.path : `${c.host}:${c.port}`}
                      </span>
                    </span>
                    {!local && <Badge tone="warning">distant</Badge>}
                  </button>
                  <span className="flex opacity-0 transition-opacity group-hover:opacity-100">
                    <button className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground" title="Modifier" aria-label={`Modifier ${c.name}`} onClick={() => setEdit(c)}>
                      <Pencil className="size-3.5" />
                    </button>
                    <button
                      className="rounded p-1 text-muted-foreground hover:bg-background hover:text-danger"
                      title="Supprimer"
                      aria-label={`Supprimer ${c.name}`}
                      onClick={async () => {
                        if (await confirmAction({ title: "Supprimer la connexion", message: `« ${c.name} » et son mot de passe seront supprimés de DevPilot (la base n'est pas touchée).` })) {
                          await runAction(() => call("db_remove", { name: c.name }), { success: "Connexion supprimée" });
                          qc.invalidateQueries({ queryKey: ["db-conns"] });
                        }
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
          {!!detected.length && (
            <>
              <div className="px-2 pb-1.5 pt-5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">Détectées dans Docker</div>
              {detected.map((s) => (
                <button
                  key={s.container}
                  className="flex w-full items-center gap-2.5 rounded-lg border border-dashed px-2 py-2 text-left transition-colors hover:border-input hover:bg-muted/40"
                  onClick={() => setEdit({ name: s.name, kind: s.kind, host: s.host, port: s.port, environment: "docker", read_only: false })}
                >
                  <KindIcon kind={s.kind} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{s.name}</span>
                    <span className="block truncate text-[11.5px] text-muted-foreground">
                      {s.host}:{s.port} · {s.container}
                    </span>
                  </span>
                  <Plus className="size-3.5 text-muted-foreground" />
                </button>
              ))}
            </>
          )}
        </div>
      </aside>
      <div className="min-w-0 flex-1">
        {current ? (
          <Explorer key={current.connection.name} conn={current.connection} local={current.local} />
        ) : (
          <div className="p-6">
            <Card>
              <Empty icon={<Database />} title="Aucune connexion" description="Ajoutez une connexion ou choisissez une base détectée dans Docker." action={<Button onClick={() => setEdit({})}><Plus /> Nouvelle connexion</Button>} />
            </Card>
          </div>
        )}
      </div>
      {edit && <ConnectionDialog initial={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function Explorer({ conn, local }: { conn: Conn; local: boolean }) {
  const name = conn.name;
  const [db, setDb] = useState(conn.database);
  const [table, setTable] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [tab, setTab] = useState<"data" | "columns" | "sql" | "history">("sql");
  const [page, setPage] = useState(0);
  const [sql, setSql] = useState("SELECT 1");
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const act = (action: string, extra: Record<string, unknown> = {}) => call<unknown>("db_action", { name, action, database: db || null, table: null, sql: null, limit: null, offset: null, confirmed: false, ...extra });
  const { data: version, error: connErr } = useQuery({ queryKey: ["db-test", name], queryFn: () => act("test") as Promise<string> });
  const { data: dbs } = useQuery({ queryKey: ["db-dbs", name], queryFn: () => act("databases") as Promise<string[]>, enabled: !!version });
  const { data: tables, isLoading: tLoading } = useQuery({ queryKey: ["db-tables", name, db], queryFn: () => act("tables") as Promise<string[]>, enabled: !!version });
  const { data: columns } = useQuery({ queryKey: ["db-cols", name, db, table], queryFn: () => act("columns", { table }) as Promise<{ name: string; data_type: string; nullable: boolean; key: string; default?: string }[]>, enabled: !!table && tab === "columns" });
  const { data: rows, error: rowsErr, isFetching } = useQuery({ queryKey: ["db-browse", name, db, table, page], queryFn: () => act("browse", { table, limit: 100, offset: page * 100 }) as Promise<Result>, enabled: !!table && tab === "data" });
  const { data: history } = useQuery({ queryKey: ["db-hist", name, result], queryFn: () => act("history") as Promise<{ connection: string; sql: string; at: string; ms: number }[]>, enabled: tab === "history" });
  const shown = tables?.filter((t) => t.toLowerCase().includes(filter.toLowerCase()));

  const run = async () => {
    setBusy(true);
    const r = await runAction<Result>((y) => call("db_action", { name, action: "query", database: db || null, table: null, sql, limit: null, offset: null, confirmed: y }), { title: `Requête sur « ${name} » (${conn.environment || "local"})` });
    setBusy(false);
    if (r) setResult(r);
  };

  const restore = async (file: string) => {
    const r = await runAction((y) => call<string>("db_action", { name, action: "restore", database: db || null, table: null, sql: file, limit: null, offset: null, confirmed: y }), { title: `Restaurer « ${name} » (${conn.environment || "local"})`, success: (m) => String(m) });
    if (r !== undefined) setRestoreOpen(false);
  };

  if (connErr)
    return (
      <div className="p-6">
        <Card>
          <CardHeader title={name} icon={<Database />} />
          <ErrorBox error={connErr} />
        </Card>
      </div>
    );
  return (
    <div className="flex h-full min-h-0">
      {restoreOpen && <RestoreDialog name={name} onPick={restore} onClose={() => setRestoreOpen(false)} />}
      <div className="flex w-[230px] shrink-0 flex-col border-r">
        <div className="space-y-2 border-b p-3">
          <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
            <span className={cn("size-1.5 shrink-0 rounded-full", version ? "bg-success" : "animate-pulse bg-muted-foreground/50")} />
            <span className="truncate" title={version ? String(version) : undefined}>
              {version ? `Connecté · ${String(version).slice(0, 40)}` : "Connexion…"}
            </span>
          </div>
          {conn.kind !== "sqlite" && (
            <Select
              className="w-full"
              value={db}
              onChange={(e) => {
                setDb(e.target.value);
                setTable(null);
              }}
            >
              {(dbs ?? [db]).map((d) => (
                <option key={d}>{d}</option>
              ))}
            </Select>
          )}
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
            <Input className="h-8 pl-8" placeholder="Filtrer les tables…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-1.5">
          {tLoading && <SkeletonRows />}
          {shown?.map((t) => (
            <button
              key={t}
              className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors", table === t ? "bg-accent/15 text-foreground" : "hover:bg-muted/60")}
              onClick={() => {
                setTable(t);
                setTab("data");
                setPage(0);
              }}
            >
              <Table2 className={cn("size-3.5 shrink-0", table === t ? "text-accent" : "text-muted-foreground")} />
              <span className="truncate">{t}</span>
            </button>
          ))}
          {shown && !shown.length && <div className="px-2.5 py-3 text-[12px] text-muted-foreground">Aucune table.</div>}
        </div>
        {tables && <div className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">{tables.length} table(s)</div>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className={cn("flex items-center gap-2 border-b px-4 py-2.5", conn.read_only ? "bg-warning/[0.06]" : local ? "" : "bg-danger/[0.06]")}>
          <KindIcon kind={conn.kind} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate font-semibold">{name}</span>
              <Badge tone={local ? "neutral" : "danger"}>{conn.environment || (local ? "local" : "distant")}</Badge>
            </div>
            <div className="flex items-center gap-1 text-[11.5px] text-muted-foreground">
              {conn.read_only ? <Lock className="size-3 text-warning" /> : <Unlock className="size-3 text-success" />}
              {conn.read_only ? "lecture seule" : "écriture autorisée"}
            </div>
          </div>
          <div className="ml-auto flex items-center gap-1">
            <Button size="sm" variant="ghost" onClick={() => runAction(() => act("dump") as Promise<string>, { success: (m) => String(m) })}>
              <Download /> Dump
            </Button>
            <Button size="sm" variant="ghost" disabled={conn.read_only} title={conn.read_only ? "Connexion en lecture seule" : undefined} onClick={() => setRestoreOpen(true)}>
              <History /> Restaurer
            </Button>
          </div>
        </div>
        <Tabs value={tab} onChange={setTab} tabs={[{ id: "sql", label: "Éditeur SQL" }, { id: "data", label: table ? `Données · ${table}` : "Données" }, { id: "columns", label: "Colonnes" }, { id: "history", label: "Historique" }]} />
        <div className="min-h-0 flex-1 overflow-auto">
          {tab === "sql" && (
            <div>
              <div className="border-b bg-card/40 p-4">
                <Textarea
                  rows={8}
                  value={sql}
                  onChange={(e) => setSql(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.ctrlKey && e.key === "Enter") {
                      e.preventDefault();
                      void run();
                    }
                  }}
                />
                <div className="mt-2.5 flex items-center gap-3">
                  <Button loading={busy} onClick={run}>
                    {!busy && <Play />} Exécuter
                  </Button>
                  <span className="text-[11.5px] text-muted-foreground">
                    <Kbd>Ctrl</Kbd> <Kbd>Entrée</Kbd> · une instruction à la fois · DROP, TRUNCATE, DELETE ou UPDATE sans WHERE : confirmation renforcée
                  </span>
                </div>
              </div>
              {result ? <ResultTable r={result} /> : <div className="px-4 py-10 text-center text-[12.5px] text-muted-foreground">Le résultat de la requête s'affichera ici.</div>}
            </div>
          )}
          {tab === "data" &&
            (!table ? (
              <Empty icon={<Table2 />} title="Choisissez une table" description="Cliquez sur une table à gauche pour parcourir ses données." />
            ) : rowsErr ? (
              <ErrorBox error={rowsErr} />
            ) : !rows ? (
              <SkeletonRows />
            ) : (
              <div>
                <ResultTable r={rows} />
                <div className="flex items-center justify-end gap-2 border-t px-4 py-2">
                  <Button size="sm" variant="secondary" disabled={page === 0 || isFetching} onClick={() => setPage(page - 1)}>
                    Précédent
                  </Button>
                  <span className="text-[12px] tabular-nums text-muted-foreground">page {page + 1}</span>
                  <Button size="sm" variant="secondary" disabled={rows.rows.length < 100 || isFetching} onClick={() => setPage(page + 1)}>
                    Suivant
                  </Button>
                </div>
              </div>
            ))}
          {tab === "columns" &&
            (!table ? (
              <Empty icon={<Table2 />} title="Choisissez une table" />
            ) : (
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Colonne</th>
                    <th>Type</th>
                    <th>Null</th>
                    <th>Clé</th>
                    <th>Défaut</th>
                  </tr>
                </thead>
                <tbody>
                  {columns?.map((c) => (
                    <tr key={c.name}>
                      <td className="mono font-medium">{c.name}</td>
                      <td className="mono text-muted-foreground">{c.data_type}</td>
                      <td>{c.nullable ? "oui" : "non"}</td>
                      <td>{c.key && <Badge tone="accent">{c.key}</Badge>}</td>
                      <td className="mono text-muted-foreground">{c.default ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
          {tab === "history" && (
            <ul className="divide-y">
              {history
                ?.filter((h) => h.connection === name)
                .map((h, i) => (
                  <li key={i} className="flex items-center gap-3 px-4 py-2">
                    <code className="min-w-0 flex-1 truncate">{h.sql}</code>
                    <span className="text-[11px] tabular-nums text-muted-foreground">{h.ms} ms</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSql(h.sql);
                        setTab("sql");
                      }}
                    >
                      Reprendre
                    </Button>
                  </li>
                ))}
              {!history?.some((h) => h.connection === name) && <li className="p-6 text-center text-muted-foreground">Aucune requête.</li>}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}


interface Backup { file: string; size: number; modified: string }

function RestoreDialog({ name, onPick, onClose }: { name: string; onPick: (file: string) => void; onClose: () => void }) {
  const { data, isLoading, error } = useQuery({ queryKey: ["db-backups", name], queryFn: () => call<Backup[]>("db_action", { name, action: "backups", database: null, table: null, sql: null, limit: null, offset: null, confirmed: false }) });
  return (
    <Dialog open onClose={onClose} title={`Restaurer un dump · ${name}`}>
      <p className="mb-2 text-[12px] text-muted-foreground">Dumps créés par DevPilot (SQL Server : sauvegardes connues du serveur, chemins côté serveur). La restauration peut écraser les données existantes.</p>
      {isLoading ? <SkeletonRows /> : error ? <ErrorBox error={error} /> : !data?.length ? <Empty title="Aucun dump" description="Créez d'abord un dump avec le bouton Dump." /> : (
        <ul className="divide-y rounded border">
          {data.map((b) => (
            <li key={b.file} className="flex items-center gap-3 px-3 py-2">
              <code className="min-w-0 flex-1 truncate">{b.file}</code>
              <span className="text-[11px] text-muted-foreground">{(b.size / 1024).toFixed(1)} Ko</span>
              <Button size="sm" variant="danger" onClick={() => onPick(b.file)}>Restaurer</Button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
