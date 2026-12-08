import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Download, Folder, FolderPlus, History, Network, Plus, Save, Send, SlidersHorizontal, Star, Terminal, Trash2, Upload, XCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Dialog, Empty, Input, Kbd, Label, MoreMenu, Pre, Select, Tabs, Textarea } from "@/components/ui";
import { call, errorMessage } from "@/lib/api";
import * as ac from "@/lib/apiclient";
import type { ApiRequest, ApiStore, Environment, KV } from "@/lib/apiclient";
import { cn, formatBytes } from "@/lib/utils";

interface HttpResponse { status: number; status_text: string; headers: [string, string][]; body: string; size: number; truncated: boolean; duration_ms: number; content_type?: string }

const EMPTY: ApiStore = { collections: [{ name: "Mes requêtes", requests: [] }], environments: [{ name: "local", vars: [{ key: "base", value: "http://localhost:8000", enabled: true }] }], activeEnv: "local", history: [] };
const isSecretVar = (k: string) => /token|secret|password|passwd|key/i.test(k);

/** Charge le stockage : variables secrètes lues dans le Gestionnaire d'identifiants. */
async function loadStore(): Promise<ApiStore> {
  const raw = (await call<ApiStore | null>("get_setting", { key: "api_collections" })) ?? EMPTY;
  for (const env of raw.environments) {
    for (const v of env.vars) if (isSecretVar(v.key)) v.value = (await call<string | null>("api_secret_get", { name: `${env.name}:${v.key}` })) ?? "";
  }
  return raw;
}

/** Sauvegarde : secrets dans le coffre Windows, jamais en clair dans SQLite. */
async function saveStore(store: ApiStore) {
  const copy: ApiStore = JSON.parse(JSON.stringify(store));
  for (const env of copy.environments) {
    for (const v of env.vars) {
      if (isSecretVar(v.key)) {
        await call("api_secret_set", { name: `${env.name}:${v.key}`, value: v.value || null });
        v.value = "";
      }
    }
  }
  copy.collections = copy.collections.map((c) => ({ ...c, requests: c.requests.map(keepVarsOnly) }));
  copy.history = copy.history.slice(0, 50).map(keepVarsOnly);
  await call("set_setting", { key: "api_collections", value: copy });
}

/** Les valeurs secrètes littérales ne sont pas persistées (seules les références {{var}} le sont). */
function keepVarsOnly(r: ApiRequest): ApiRequest {
  const lit = (v: string) => (/^\s*\{\{[\w.-]+\}\}\s*$/.test(v) ? v : "");
  const a = r.auth;
  const auth: ac.Auth = a.type === "bearer" ? { ...a, token: lit(a.token) } : a.type === "basic" ? { ...a, password: lit(a.password) } : a.type === "api_key" ? { ...a, value: lit(a.value) } : a;
  return { ...r, auth, headers: r.headers.map((h) => (ac.isSecretHeader(h.key) ? { ...h, value: lit(h.value) } : h)) };
}

function KVEditor({ rows, onChange, placeholder = "clé", secretHint }: { rows: KV[]; onChange: (r: KV[]) => void; placeholder?: string; secretHint?: boolean }) {
  const set = (i: number, p: Partial<KV>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div className="space-y-1.5">
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-2">
          <input type="checkbox" checked={r.enabled} onChange={(e) => set(i, { enabled: e.target.checked })} />
          <Input className="mono" placeholder={placeholder} value={r.key} onChange={(e) => set(i, { key: e.target.value })} />
          <Input className="mono" type={secretHint && (isSecretVar(r.key) || ac.isSecretHeader(r.key)) ? "password" : "text"} placeholder="valeur" value={r.value} onChange={(e) => set(i, { value: e.target.value })} />
          <Button size="icon" variant="ghost" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label="Supprimer"><Trash2 /></Button>
        </div>
      ))}
      <Button size="sm" variant="ghost" onClick={() => onChange([...rows, { key: "", value: "", enabled: true }])}><Plus /> Ajouter</Button>
    </div>
  );
}

function prettyBody(r: HttpResponse) {
  if (r.content_type?.includes("json") || /^\s*[[{]/.test(r.body)) {
    try {
      return JSON.stringify(JSON.parse(r.body), null, 2);
    } catch {
      return r.body;
    }
  }
  return r.body;
}

export function ApiClientPage() {
  const qc = useQueryClient();
  const { data: store } = useQuery<ApiStore>({ queryKey: ["api-store"], queryFn: loadStore, staleTime: Infinity });
  const [req, setReq] = useState<ApiRequest>(ac.emptyRequest());
  const [tab, setTab] = useState<"params" | "headers" | "body" | "auth">("params");
  const [resp, setResp] = useState<HttpResponse | null>(null);
  const [respTab, setRespTab] = useState<"body" | "headers">("body");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<null | "curl-in" | "curl-out" | "envs" | "import" | "export">(null);
  const [text, setText] = useState("");

  const env: Environment | undefined = store?.environments.find((e) => e.name === store.activeEnv);
  const missing = useMemo(() => ac.missingVars(req, env?.vars ?? []), [req, env]);

  const update = async (next: ApiStore) => {
    qc.setQueryData(["api-store"], next);
    try {
      await saveStore(next);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        void send();
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  const send = async () => {
    if (!req.url.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const resolved = ac.resolve(req, env?.vars ?? []);
      const r = await call<HttpResponse>("http_send", { request: { ...resolved, timeout_secs: 60, follow_redirects: true } });
      setResp(r);
      if (store) void update({ ...store, history: [{ ...req, id: crypto.randomUUID() }, ...store.history].slice(0, 50) });
    } catch (e) {
      setErr(errorMessage(e));
      setResp(null);
    } finally {
      setBusy(false);
    }
  };

  const saveRequest = () => {
    if (!store) return;
    const cols = store.collections.length ? store.collections : EMPTY.collections;
    const target = cols.find((c) => c.requests.some((r) => r.id === req.id)) ?? cols[0]!;
    const next = { ...store, collections: cols.map((c) => (c === target ? { ...c, requests: c.requests.some((r) => r.id === req.id) ? c.requests.map((r) => (r.id === req.id ? req : r)) : [...c.requests, req] } : c)) };
    void update(next);
    toast.success("Requête enregistrée (secrets littéraux non conservés : utilisez des variables)");
  };

  const bodyType = req.body.type;
  return (
    <div className="flex h-[calc(100vh-3rem)]">
      <aside className="flex w-[272px] shrink-0 flex-col border-r bg-sidebar/40">
        <div className="flex items-center justify-between gap-2 px-4 pb-3 pt-4">
          <div className="min-w-0">
            <h1 className="font-display text-[15px] font-semibold tracking-tight">Client API</h1>
            <div className="truncate text-[11.5px] text-muted-foreground">Collections et historique</div>
          </div>
          <div className="flex items-center gap-0.5">
            <Button size="icon" className="h-8 w-8" title="Nouvelle requête" aria-label="Nouvelle requête" onClick={() => { setReq(ac.emptyRequest()); setResp(null); setErr(null); }}>
              <Plus />
            </Button>
            <MoreMenu
              items={[
                { label: "Nouvelle collection", icon: <FolderPlus />, onClick: () => { const n = window.prompt("Nom de la collection"); if (n && store) void update({ ...store, collections: [...store.collections, { name: n, requests: [] }] }); } },
                { label: "Importer une collection", icon: <Upload />, onClick: () => { setText(""); setDialog("import"); } },
                { label: "Exporter les collections", icon: <Download />, onClick: () => setDialog("export") },
                { label: "Importer une commande cURL", icon: <Terminal />, onClick: () => { setText(""); setDialog("curl-in"); } },
              ]}
            />
          </div>
        </div>
        <div className="flex gap-1.5 px-3 pb-3">
          <Select className="min-w-0 flex-1" value={store?.activeEnv ?? ""} onChange={(e) => store && update({ ...store, activeEnv: e.target.value })} aria-label="Environnement">
            <option value="">Aucun environnement</option>
            {store?.environments.map((e) => (
              <option key={e.name}>{e.name}</option>
            ))}
          </Select>
          <Button variant="secondary" size="icon" className="h-8 w-8 shrink-0" title="Environnements et variables" aria-label="Variables" onClick={() => setDialog("envs")}>
            <SlidersHorizontal />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-2 pb-3">
          {store?.collections.map((c) => (
            <div key={c.name} className="pb-2">
              <div className="flex items-center gap-1.5 px-2 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">
                <Folder className="size-3" /> {c.name}
                <span className="ml-auto font-normal normal-case tracking-normal">{c.requests.length || ""}</span>
              </div>
              {[...c.requests]
                .sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite))
                .map((r) => (
                  <div key={r.id} className={cn("group flex items-center gap-2 rounded-md px-2 py-1.5 transition-colors", r.id === req.id ? "bg-muted shadow-[inset_0_0_0_1px_hsl(var(--border))]" : "hover:bg-muted/50")}>
                    <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => { setReq(r); setResp(null); setErr(null); }}>
                      <MethodTag method={r.method} />
                      <span className="truncate">{r.name}</span>
                    </button>
                    <button title="Favori" aria-label="Favori" onClick={() => update({ ...store, collections: store.collections.map((x) => (x === c ? { ...x, requests: x.requests.map((y) => (y.id === r.id ? { ...y, favorite: !y.favorite } : y)) } : x)) })}>
                      <Star className={cn("size-3.5", r.favorite ? "fill-warning text-warning" : "text-muted-foreground opacity-0 group-hover:opacity-100")} />
                    </button>
                    <button title="Supprimer" aria-label="Supprimer la requête" onClick={() => update({ ...store, collections: store.collections.map((x) => (x === c ? { ...x, requests: x.requests.filter((y) => y.id !== r.id) } : x)) })}>
                      <Trash2 className="size-3.5 text-muted-foreground opacity-0 hover:text-danger group-hover:opacity-100" />
                    </button>
                  </div>
                ))}
              {!c.requests.length && <div className="px-2 py-1 text-[12px] text-muted-foreground/70">Aucune requête enregistrée</div>}
            </div>
          ))}
          {!!store?.history.length && (
            <div className="border-t pt-2">
              <div className="flex items-center gap-1.5 px-2 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">
                <History className="size-3" /> Historique
              </div>
              {store.history.slice(0, 20).map((r) => (
                <button key={r.id} className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-muted/50" onClick={() => { setReq({ ...r, id: crypto.randomUUID() }); setResp(null); setErr(null); }}>
                  <MethodTag method={r.method} />
                  <span className="truncate font-mono text-[11.5px] text-muted-foreground">{r.url}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <div className="space-y-2.5 border-b px-5 pb-3.5 pt-4">
          <div className="flex items-center gap-2">
            <input
              className="min-w-0 flex-1 rounded-md bg-transparent px-1 py-0.5 font-display text-[16px] font-semibold tracking-tight outline-none ring-accent/30 transition-shadow hover:bg-muted/40 focus:ring-2"
              value={req.name}
              onChange={(e) => setReq({ ...req, name: e.target.value })}
              aria-label="Nom de la requête"
            />
            <Button variant="ghost" size="sm" onClick={saveRequest}>
              <Save /> Enregistrer
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!req.url}
              title="Copier la requête en commande cURL (secrets masqués)"
              onClick={() => {
                try {
                  setText(ac.toCurl(ac.resolve(req, env?.vars ?? [])));
                  setDialog("curl-out");
                } catch (e) {
                  toast.error((e as Error).message);
                }
              }}
            >
              <Terminal /> cURL
            </Button>
          </div>
          <div className="flex items-stretch overflow-hidden rounded-lg border border-input bg-background/60 shadow-sm focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20">
            <select
              value={req.method}
              onChange={(e) => setReq({ ...req, method: e.target.value })}
              className={cn("w-28 cursor-pointer border-r border-input bg-transparent px-3 font-mono text-[12.5px] font-semibold outline-none", methodColor(req.method))}
              aria-label="Méthode"
            >
              {["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].map((m) => (
                <option key={m} className="text-foreground">
                  {m}
                </option>
              ))}
            </select>
            <input className="min-w-0 flex-1 bg-transparent px-3 py-2 font-mono text-[12.5px] outline-none placeholder:text-muted-foreground/70" placeholder="{{base}}/api/users" value={req.url} onChange={(e) => setReq({ ...req, url: e.target.value })} onKeyDown={(e) => e.key === "Enter" && send()} aria-label="URL" />
            <Button loading={busy} onClick={send} title="Ctrl+Entrée" className="m-1 h-auto">
              {!busy && <Send />} Envoyer
            </Button>
          </div>
          {missing.length > 0 && (
            <div className="text-[12px] text-warning">
              Variables non définies :{" "}
              {missing.map((m) => (
                <code key={m} className="mr-1">{`{{${m}}}`}</code>
              ))}
            </div>
          )}
        </div>

        <div className="max-h-[45%] shrink-0 overflow-auto border-b">
          <Tabs value={tab} onChange={setTab} className="sticky top-0 z-10 bg-background/90 backdrop-blur" tabs={[{ id: "params", label: "Params", count: req.query.length || undefined }, { id: "headers", label: "Headers", count: req.headers.length || undefined }, { id: "body", label: "Body" }, { id: "auth", label: "Auth" }]} />
          <div className="px-5 py-3">
            {tab === "params" && <KVEditor rows={req.query} onChange={(query) => setReq({ ...req, query })} placeholder="paramètre" />}
            {tab === "headers" && <KVEditor rows={req.headers} onChange={(headers) => setReq({ ...req, headers })} placeholder="en-tête" secretHint />}
            {tab === "body" && (
              <div className="space-y-2">
                <Select
                  value={bodyType}
                  onChange={(e) => {
                    const t = e.target.value as ac.Body["type"];
                    setReq({ ...req, body: t === "none" ? { type: "none" } : t === "json" || t === "text" ? { type: t, text: "text" in req.body ? req.body.text : "" } : { type: t, fields: "fields" in req.body ? req.body.fields : [] } });
                  }}
                >
                  <option value="none">Aucun</option>
                  <option value="json">JSON</option>
                  <option value="text">Texte</option>
                  <option value="form">Form (urlencoded)</option>
                  <option value="multipart">Multipart</option>
                </Select>
                {(req.body.type === "json" || req.body.type === "text") && (
                  <>
                    <Textarea rows={8} value={req.body.text} onChange={(e) => setReq({ ...req, body: { ...(req.body as { type: "json"; text: string }), text: e.target.value } })} />
                    {req.body.type === "json" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          try {
                            setReq({ ...req, body: { type: "json", text: JSON.stringify(JSON.parse((req.body as { text: string }).text), null, 2) } });
                          } catch (e) {
                            toast.error((e as Error).message);
                          }
                        }}
                      >
                        Formater
                      </Button>
                    )}
                  </>
                )}
                {(req.body.type === "form" || req.body.type === "multipart") && <KVEditor rows={req.body.fields} onChange={(fields) => setReq({ ...req, body: { type: req.body.type as "form", fields } })} placeholder="champ" />}
              </div>
            )}
            {tab === "auth" && (
              <div className="space-y-2">
                <Select
                  value={req.auth.type}
                  onChange={(e) => {
                    const t = e.target.value;
                    setReq({ ...req, auth: t === "bearer" ? { type: "bearer", token: "{{token}}" } : t === "basic" ? { type: "basic", username: "", password: "{{password}}" } : t === "api_key" ? { type: "api_key", name: "X-API-Key", value: "{{api_key}}", in_query: false } : { type: "none" } });
                  }}
                >
                  <option value="none">Aucune</option>
                  <option value="bearer">Bearer</option>
                  <option value="basic">Basic</option>
                  <option value="api_key">API Key</option>
                </Select>
                {req.auth.type === "bearer" && <Input className="mono" type="password" value={req.auth.token} onChange={(e) => setReq({ ...req, auth: { type: "bearer", token: e.target.value } })} />}
                {req.auth.type === "basic" && (
                  <div className="flex gap-2">
                    <Input placeholder="utilisateur" value={req.auth.username} onChange={(e) => setReq({ ...req, auth: { ...(req.auth as { type: "basic"; username: string; password: string }), username: e.target.value } })} />
                    <Input type="password" placeholder="mot de passe" value={req.auth.password} onChange={(e) => setReq({ ...req, auth: { ...(req.auth as { type: "basic"; username: string; password: string }), password: e.target.value } })} />
                  </div>
                )}
                {req.auth.type === "api_key" && (
                  <div className="flex gap-2">
                    <Input placeholder="nom" value={req.auth.name} onChange={(e) => setReq({ ...req, auth: { ...(req.auth as Extract<ac.Auth, { type: "api_key" }>), name: e.target.value } })} />
                    <Input type="password" placeholder="valeur" value={req.auth.value} onChange={(e) => setReq({ ...req, auth: { ...(req.auth as Extract<ac.Auth, { type: "api_key" }>), value: e.target.value } })} />
                    <label className="flex items-center gap-1.5 whitespace-nowrap">
                      <input type="checkbox" checked={req.auth.in_query} onChange={(e) => setReq({ ...req, auth: { ...(req.auth as Extract<ac.Auth, { type: "api_key" }>), in_query: e.target.checked } })} /> en query
                    </label>
                  </div>
                )}
                <p className="text-[11px] text-muted-foreground">
                  Conseil : utilisez une variable (ex. <code>{"{{token}}"}</code>) ; sa valeur est stockée dans le Gestionnaire d'identifiants Windows.
                </p>
              </div>
            )}
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          {err && (
            <div className="m-5 flex gap-2.5 rounded-lg border border-danger/25 bg-danger/[0.06] p-3 text-[12.5px] text-danger">
              <XCircle className="mt-px size-4 shrink-0" /> {err}
            </div>
          )}
          {resp && (
            <>
              <div className="flex items-center gap-3 border-b px-5 py-2">
                <span className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Réponse</span>
                <Badge tone={resp.status < 300 ? "success" : resp.status < 400 ? "accent" : resp.status < 500 ? "warning" : "danger"}>
                  {resp.status} {resp.status_text}
                </Badge>
                <span className="text-[12px] tabular-nums text-muted-foreground">
                  {resp.duration_ms} ms · {formatBytes(resp.size)}
                  {resp.truncated ? " (tronqué à 5 Mo)" : ""}
                </span>
                <div className="ml-auto flex items-center gap-1">
                  <div className="flex rounded-md border p-0.5" role="tablist">
                    {(["body", "headers"] as const).map((t) => (
                      <button key={t} role="tab" aria-selected={respTab === t} onClick={() => setRespTab(t)} className={cn("rounded px-2 py-0.5 text-[12px] transition-colors", respTab === t ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>
                        {t === "body" ? "Corps" : `En-têtes (${resp.headers.length})`}
                      </button>
                    ))}
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard.writeText(resp.body); toast.success("Corps copié"); }}>
                    <Copy /> Copier
                  </Button>
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-auto p-4">
                {respTab === "body" ? (
                  <Pre className="min-h-full">{prettyBody(resp) || "(vide)"}</Pre>
                ) : (
                  <table className="table-base">
                    <tbody>
                      {resp.headers.map(([k, v], i) => (
                        <tr key={i}>
                          <td className="mono w-56 font-medium">{k}</td>
                          <td className="mono break-all">{ac.isSecretHeader(k) ? "***" : v}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
          {!resp && !err && (
            <div className="flex flex-1 items-center justify-center">
              <Empty
                icon={<Network />}
                title="Aucune réponse"
                description={
                  <>
                    Composez une requête puis « Envoyer » (<Kbd>Ctrl</Kbd> <Kbd>Entrée</Kbd>). Variables : <code>{"{{nom}}"}</code>. Les requêtes partent uniquement à votre demande ; les secrets restent dans le Gestionnaire d'identifiants Windows et sont masqués à l'export.
                  </>
                }
              />
            </div>
          )}
        </div>
      </section>

      <Dialog open={dialog === "curl-in"} onClose={() => setDialog(null)} title="Importer une commande cURL" footer={<Button onClick={() => { try { setReq(ac.fromCurl(text)); setDialog(null); setResp(null); } catch (e) { toast.error((e as Error).message); } }}>Importer</Button>}>
        <Textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder="curl -X POST 'https://…' -H 'Content-Type: application/json' -d '{…}'" />
      </Dialog>
      <Dialog open={dialog === "curl-out"} onClose={() => setDialog(null)} title="Commande cURL" description="Secrets masqués (***)" footer={<Button onClick={() => { void navigator.clipboard.writeText(text); toast.success("Copié"); }}>Copier</Button>}>
        <Pre>{text}</Pre>
      </Dialog>
      <Dialog open={dialog === "import"} onClose={() => setDialog(null)} title="Importer une collection" description="Format DevPilot ou Postman v2" footer={<Button onClick={() => { try { const r = ac.importCollection(text); if (store) void update({ ...store, collections: [...store.collections, r.collection], environments: [...store.environments, ...r.environments.filter((e) => !store.environments.some((x) => x.name === e.name))] }); setDialog(null); toast.success(`${r.collection.requests.length} requête(s) importée(s)`); } catch (e) { toast.error((e as Error).message); } }}>Importer</Button>}>
        <Textarea rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder="Collez le JSON de la collection" />
      </Dialog>
      <Dialog open={dialog === "export"} onClose={() => setDialog(null)} title="Exporter les collections" description="Secrets masqués par défaut" wide>
        {store?.collections.map((c) => (
          <div key={c.name} className="mb-2 flex items-center justify-between rounded-md border px-3 py-2">
            <span>{c.name} <span className="text-muted-foreground">({c.requests.length})</span></span>
            <Button size="sm" variant="secondary" onClick={() => { void navigator.clipboard.writeText(ac.exportCollection(c, store.environments)); toast.success("Collection copiée (sans secrets)"); }}>Copier le JSON</Button>
          </div>
        ))}
      </Dialog>
      <Dialog open={dialog === "envs"} onClose={() => setDialog(null)} title="Environnements et variables" description="Les variables dont le nom contient token, secret, password ou key sont stockées dans le Gestionnaire d'identifiants Windows." wide>
        {store && (
          <div className="space-y-4">
            {store.environments.map((env, i) => (
              <div key={i} className="rounded-md border p-3">
                <div className="mb-2 flex items-center gap-2"><Label>Nom</Label><Input className="w-48" value={env.name} onChange={(e) => update({ ...store, environments: store.environments.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} /></div>
                <KVEditor rows={env.vars} secretHint onChange={(vars) => update({ ...store, environments: store.environments.map((x, j) => (j === i ? { ...x, vars } : x)) })} placeholder="variable" />
              </div>
            ))}
            <Button variant="secondary" onClick={() => update({ ...store, environments: [...store.environments, { name: `env${store.environments.length + 1}`, vars: [] }] })}><Plus /> Environnement</Button>
          </div>
        )}
      </Dialog>
    </div>
  );
}

/** Couleur conventionnelle d'une méthode HTTP. */
export function methodColor(m: string) {
  switch (m.toUpperCase()) {
    case "GET":
      return "text-success";
    case "POST":
      return "text-warning";
    case "PUT":
    case "PATCH":
      return "text-info";
    case "DELETE":
      return "text-danger";
    default:
      return "text-muted-foreground";
  }
}

function MethodTag({ method }: { method: string }) {
  return <span className={cn("w-11 shrink-0 font-mono text-[10px] font-bold", methodColor(method))}>{method.toUpperCase() === "DELETE" ? "DEL" : method.toUpperCase().slice(0, 5)}</span>;
}
