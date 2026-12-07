import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FolderPlus, Network, Plus, Save, Send, Star, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, CardHeader, Dialog, Empty, Input, Label, PageHeader, Pre, Select, Tabs, Textarea } from "@/components/ui";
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
    <div>
      <PageHeader
        title="Client API"
        icon={<Network />}
        description="Requêtes envoyées uniquement à votre demande. Secrets dans le Gestionnaire d'identifiants Windows, masqués à l'export."
        actions={
          <>
            <Select value={store?.activeEnv ?? ""} onChange={(e) => store && update({ ...store, activeEnv: e.target.value })}>
              <option value="">Aucun environnement</option>
              {store?.environments.map((e) => <option key={e.name}>{e.name}</option>)}
            </Select>
            <Button variant="secondary" size="sm" onClick={() => setDialog("envs")}>Variables</Button>
            <Button variant="secondary" size="sm" onClick={() => { setText(""); setDialog("curl-in"); }}><Upload /> cURL</Button>
            <Button variant="secondary" size="sm" disabled={!req.url} onClick={() => { try { setText(ac.toCurl(ac.resolve(req, env?.vars ?? []))); setDialog("curl-out"); } catch (e) { toast.error((e as Error).message); } }}><Download /> cURL</Button>
          </>
        }
      />
      <div className="grid grid-cols-[260px_1fr] gap-4 px-6 pb-8">
        <Card className="h-fit max-h-[calc(100vh-9rem)] overflow-auto">
          <CardHeader
            title="Collections"
            actions={
              <>
                <Button size="icon" variant="ghost" title="Nouvelle requête" onClick={() => { setReq(ac.emptyRequest()); setResp(null); }}><Plus /></Button>
                <Button size="icon" variant="ghost" title="Nouvelle collection" onClick={() => { const n = window.prompt("Nom de la collection"); if (n && store) void update({ ...store, collections: [...store.collections, { name: n, requests: [] }] }); }}><FolderPlus /></Button>
                <Button size="icon" variant="ghost" title="Importer" onClick={() => { setText(""); setDialog("import"); }}><Upload /></Button>
                <Button size="icon" variant="ghost" title="Exporter" onClick={() => setDialog("export")}><Download /></Button>
              </>
            }
          />
          {store?.collections.map((c) => (
            <div key={c.name} className="py-1">
              <div className="px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{c.name}</div>
              {[...c.requests].sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite)).map((r) => (
                <div key={r.id} className={cn("group flex items-center gap-2 px-3 py-1 hover:bg-muted/50", r.id === req.id && "bg-muted")}>
                  <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => { setReq(r); setResp(null); }}>
                    <span className="w-12 shrink-0 font-mono text-[10px] font-semibold text-accent">{r.method}</span>
                    <span className="truncate">{r.name}</span>
                  </button>
                  <button title="Favori" onClick={() => update({ ...store, collections: store.collections.map((x) => (x === c ? { ...x, requests: x.requests.map((y) => (y.id === r.id ? { ...y, favorite: !y.favorite } : y)) } : x)) })}><Star className={cn("size-3.5", r.favorite ? "fill-warning text-warning" : "text-muted-foreground opacity-0 group-hover:opacity-100")} /></button>
                  <button title="Supprimer" onClick={() => update({ ...store, collections: store.collections.map((x) => (x === c ? { ...x, requests: x.requests.filter((y) => y.id !== r.id) } : x)) })}><Trash2 className="size-3.5 text-muted-foreground opacity-0 group-hover:opacity-100" /></button>
                </div>
              ))}
              {!c.requests.length && <div className="px-3 py-1 text-[12px] text-muted-foreground">vide</div>}
            </div>
          ))}
          <div className="border-t py-1">
            <div className="px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Historique</div>
            {store?.history.slice(0, 20).map((r) => (
              <button key={r.id} className="flex w-full items-center gap-2 px-3 py-1 text-left hover:bg-muted/50" onClick={() => { setReq({ ...r, id: crypto.randomUUID() }); setResp(null); }}>
                <span className="w-12 shrink-0 font-mono text-[10px] font-semibold text-muted-foreground">{r.method}</span>
                <span className="truncate text-[12px] text-muted-foreground">{r.url}</span>
              </button>
            ))}
          </div>
        </Card>

        <div className="min-w-0 space-y-4">
          <Card className="p-3">
            <div className="flex gap-2">
              <Input className="w-56" value={req.name} onChange={(e) => setReq({ ...req, name: e.target.value })} />
              <Button variant="ghost" size="sm" onClick={saveRequest}><Save /> Enregistrer</Button>
            </div>
            <div className="mt-2 flex gap-2">
              <Select value={req.method} onChange={(e) => setReq({ ...req, method: e.target.value })} className="w-28 font-mono">
                {["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].map((m) => <option key={m}>{m}</option>)}
              </Select>
              <Input className="mono flex-1" placeholder="{{base}}/api/users" value={req.url} onChange={(e) => setReq({ ...req, url: e.target.value })} onKeyDown={(e) => e.key === "Enter" && send()} />
              <Button loading={busy} onClick={send} title="Ctrl+Entrée"><Send /> Envoyer</Button>
            </div>
            {missing.length > 0 && <div className="mt-2 text-[12px] text-warning">Variables non définies : {missing.map((m) => <code key={m} className="mr-1">{`{{${m}}}`}</code>)}</div>}
          </Card>
          <Card>
            <Tabs value={tab} onChange={setTab} tabs={[{ id: "params", label: "Params", count: req.query.length || undefined }, { id: "headers", label: "Headers", count: req.headers.length || undefined }, { id: "body", label: "Body" }, { id: "auth", label: "Auth" }]} />
            <div className="p-3">
              {tab === "params" && <KVEditor rows={req.query} onChange={(query) => setReq({ ...req, query })} placeholder="paramètre" />}
              {tab === "headers" && <KVEditor rows={req.headers} onChange={(headers) => setReq({ ...req, headers })} placeholder="en-tête" secretHint />}
              {tab === "body" && (
                <div className="space-y-2">
                  <Select value={bodyType} onChange={(e) => {
                    const t = e.target.value as ac.Body["type"];
                    setReq({ ...req, body: t === "none" ? { type: "none" } : t === "json" || t === "text" ? { type: t, text: "text" in req.body ? req.body.text : "" } : { type: t, fields: "fields" in req.body ? req.body.fields : [] } });
                  }}>
                    <option value="none">Aucun</option><option value="json">JSON</option><option value="text">Texte</option><option value="form">Form (urlencoded)</option><option value="multipart">Multipart</option>
                  </Select>
                  {(req.body.type === "json" || req.body.type === "text") && (
                    <>
                      <Textarea rows={10} value={req.body.text} onChange={(e) => setReq({ ...req, body: { ...(req.body as { type: "json"; text: string }), text: e.target.value } })} />
                      {req.body.type === "json" && <Button size="sm" variant="ghost" onClick={() => { try { setReq({ ...req, body: { type: "json", text: JSON.stringify(JSON.parse((req.body as { text: string }).text), null, 2) } }); } catch (e) { toast.error((e as Error).message); } }}>Formater</Button>}
                    </>
                  )}
                  {(req.body.type === "form" || req.body.type === "multipart") && <KVEditor rows={req.body.fields} onChange={(fields) => setReq({ ...req, body: { type: req.body.type as "form", fields } })} placeholder="champ" />}
                </div>
              )}
              {tab === "auth" && (
                <div className="space-y-2">
                  <Select value={req.auth.type} onChange={(e) => {
                    const t = e.target.value;
                    setReq({ ...req, auth: t === "bearer" ? { type: "bearer", token: "{{token}}" } : t === "basic" ? { type: "basic", username: "", password: "{{password}}" } : t === "api_key" ? { type: "api_key", name: "X-API-Key", value: "{{api_key}}", in_query: false } : { type: "none" } });
                  }}>
                    <option value="none">Aucune</option><option value="bearer">Bearer</option><option value="basic">Basic</option><option value="api_key">API Key</option>
                  </Select>
                  {req.auth.type === "bearer" && <Input className="mono" type="password" value={req.auth.token} onChange={(e) => setReq({ ...req, auth: { type: "bearer", token: e.target.value } })} />}
                  {req.auth.type === "basic" && (
                    <div className="flex gap-2"><Input placeholder="utilisateur" value={req.auth.username} onChange={(e) => setReq({ ...req, auth: { ...(req.auth as { type: "basic"; username: string; password: string }), username: e.target.value } })} /><Input type="password" placeholder="mot de passe" value={req.auth.password} onChange={(e) => setReq({ ...req, auth: { ...(req.auth as { type: "basic"; username: string; password: string }), password: e.target.value } })} /></div>
                  )}
                  {req.auth.type === "api_key" && (
                    <div className="flex gap-2">
                      <Input placeholder="nom" value={req.auth.name} onChange={(e) => setReq({ ...req, auth: { ...(req.auth as Extract<ac.Auth, { type: "api_key" }>), name: e.target.value } })} />
                      <Input type="password" placeholder="valeur" value={req.auth.value} onChange={(e) => setReq({ ...req, auth: { ...(req.auth as Extract<ac.Auth, { type: "api_key" }>), value: e.target.value } })} />
                      <label className="flex items-center gap-1.5 whitespace-nowrap"><input type="checkbox" checked={req.auth.in_query} onChange={(e) => setReq({ ...req, auth: { ...(req.auth as Extract<ac.Auth, { type: "api_key" }>), in_query: e.target.checked } })} /> en query</label>
                    </div>
                  )}
                  <p className="text-[11px] text-muted-foreground">Conseil : utilisez une variable (ex. <code>{"{{token}}"}</code>) ; sa valeur est stockée dans le Gestionnaire d'identifiants Windows.</p>
                </div>
              )}
            </div>
          </Card>
          {err && <Card className="border-danger/30 bg-danger/5 p-3 text-danger">{err}</Card>}
          {resp && (
            <Card>
              <div className="flex items-center gap-3 border-b px-4 py-2">
                <Badge tone={resp.status < 300 ? "success" : resp.status < 400 ? "accent" : resp.status < 500 ? "warning" : "danger"}>{resp.status} {resp.status_text}</Badge>
                <span className="text-[12px] text-muted-foreground">{resp.duration_ms} ms · {formatBytes(resp.size)}{resp.truncated ? " (tronqué à 5 Mo)" : ""}</span>
                <span className="ml-auto" />
                <Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard.writeText(resp.body); toast.success("Corps copié"); }}>Copier</Button>
              </div>
              <Tabs value={respTab} onChange={setRespTab} tabs={[{ id: "body", label: "Corps" }, { id: "headers", label: "En-têtes", count: resp.headers.length }]} />
              <div className="p-3">
                {respTab === "body" ? <Pre className="max-h-[50vh]">{prettyBody(resp) || "(vide)"}</Pre> : (
                  <table className="table-base"><tbody>{resp.headers.map(([k, v], i) => <tr key={i}><td className="mono w-56 font-medium">{k}</td><td className="mono break-all">{ac.isSecretHeader(k) ? "***" : v}</td></tr>)}</tbody></table>
                )}
              </div>
            </Card>
          )}
          {!resp && !err && <Card><Empty icon={<Network />} title="Aucune réponse" description="Composez une requête puis « Envoyer » (Ctrl+Entrée). Variables : {{nom}}." /></Card>}
        </div>
      </div>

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
