// Logique pure de l'API Client (variables, cURL, export sans secrets).

export interface KV { key: string; value: string; enabled: boolean }
export type Body =
  | { type: "none" }
  | { type: "json"; text: string }
  | { type: "text"; text: string; content_type?: string }
  | { type: "form"; fields: KV[] }
  | { type: "multipart"; fields: KV[] };
export type Auth =
  | { type: "none" }
  | { type: "bearer"; token: string }
  | { type: "basic"; username: string; password: string }
  | { type: "api_key"; name: string; value: string; in_query: boolean };

export interface ApiRequest {
  id: string;
  name: string;
  method: string;
  url: string;
  headers: KV[];
  query: KV[];
  body: Body;
  auth: Auth;
  favorite?: boolean;
}

export interface Environment { name: string; vars: KV[] }
export interface Collection { name: string; requests: ApiRequest[] }
export interface ApiStore { collections: Collection[]; environments: Environment[]; activeEnv?: string; history: ApiRequest[] }

export const emptyRequest = (): ApiRequest => ({ id: crypto.randomUUID(), name: "Nouvelle requête", method: "GET", url: "", headers: [], query: [], body: { type: "none" }, auth: { type: "none" } });

/** Remplace `{{variable}}` par les valeurs de l'environnement actif. */
export function substitute(text: string, vars: KV[]): string {
  const map = new Map(vars.filter((v) => v.enabled).map((v) => [v.key, v.value]));
  return text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (m, k: string) => map.get(k) ?? m);
}

export function resolve(req: ApiRequest, vars: KV[]): ApiRequest {
  const s = (t: string) => substitute(t, vars);
  const kv = (l: KV[]) => l.map((x) => ({ ...x, key: s(x.key), value: s(x.value) }));
  const body: Body = req.body.type === "json" || req.body.type === "text" ? { ...req.body, text: s(req.body.text) } : req.body.type === "form" || req.body.type === "multipart" ? { ...req.body, fields: kv(req.body.fields) } : req.body;
  const a = req.auth;
  const auth: Auth = a.type === "bearer" ? { ...a, token: s(a.token) } : a.type === "basic" ? { ...a, username: s(a.username), password: s(a.password) } : a.type === "api_key" ? { ...a, name: s(a.name), value: s(a.value) } : a;
  return { ...req, url: s(req.url), headers: kv(req.headers), query: kv(req.query), body, auth };
}

/** Variables `{{x}}` utilisées mais non définies dans l'environnement. */
export function missingVars(req: ApiRequest, vars: KV[]): string[] {
  const text = JSON.stringify(req);
  const defined = new Set(vars.filter((v) => v.enabled).map((v) => v.key));
  return [...new Set([...text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map((m) => m[1]!))].filter((k) => !defined.has(k));
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function toCurl(req: ApiRequest, includeSecrets = false): string {
  const parts = ["curl"];
  if (req.method !== "GET") parts.push("-X", req.method);
  const url = new URL(req.url);
  req.query.filter((k) => k.enabled && k.key).forEach((k) => url.searchParams.append(k.key, k.value));
  parts.push(q(url.toString()));
  for (const h of req.headers.filter((h) => h.enabled && h.key)) parts.push("-H", q(`${h.key}: ${includeSecrets || !isSecretHeader(h.key) ? h.value : "***"}`));
  const a = req.auth;
  const secret = (v: string) => (includeSecrets ? v : "***");
  if (a.type === "bearer") parts.push("-H", q(`Authorization: Bearer ${secret(a.token)}`));
  if (a.type === "basic") parts.push("-u", q(`${a.username}:${secret(a.password)}`));
  if (a.type === "api_key" && !a.in_query) parts.push("-H", q(`${a.name}: ${secret(a.value)}`));
  if (req.body.type === "json") parts.push("-H", q("Content-Type: application/json"), "--data-raw", q(req.body.text));
  if (req.body.type === "text") parts.push("--data-raw", q(req.body.text));
  if (req.body.type === "form") req.body.fields.filter((f) => f.enabled).forEach((f) => parts.push("--data-urlencode", q(`${f.key}=${f.value}`)));
  if (req.body.type === "multipart") req.body.fields.filter((f) => f.enabled).forEach((f) => parts.push("-F", q(`${f.key}=${f.value}`)));
  return parts.join(" ");
}

/** Découpe une ligne de commande façon shell (guillemets simples/doubles, `\` de continuation). */
function tokenize(cmd: string): string[] {
  const s = cmd.replace(/\\\r?\n/g, " ").replace(/\^\r?\n/g, " ");
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let has = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < s.length) cur += s[++i];
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = "";
      has = false;
    } else if (ch === "\\" && i + 1 < s.length) cur += s[++i];
    else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

export function fromCurl(cmd: string): ApiRequest {
  const t = tokenize(cmd.trim());
  if (t[0] !== "curl") throw new Error("La commande doit commencer par curl");
  const req = emptyRequest();
  req.name = "Import cURL";
  let data: string | null = null;
  const form: KV[] = [];
  const urlencoded: KV[] = [];
  for (let i = 1; i < t.length; i++) {
    const a = t[i]!;
    const next = () => t[++i] ?? "";
    if (a === "-X" || a === "--request") req.method = next().toUpperCase();
    else if (a === "-H" || a === "--header") {
      const h = next();
      const idx = h.indexOf(":");
      if (idx > 0) req.headers.push({ key: h.slice(0, idx).trim(), value: h.slice(idx + 1).trim(), enabled: true });
    } else if (["-d", "--data", "--data-raw", "--data-binary", "--data-ascii"].includes(a)) data = (data ? data + "&" : "") + next();
    else if (a === "--data-urlencode") {
      const v = next();
      const idx = v.indexOf("=");
      urlencoded.push({ key: v.slice(0, idx), value: v.slice(idx + 1), enabled: true });
    } else if (a === "-F" || a === "--form") {
      const v = next();
      const idx = v.indexOf("=");
      form.push({ key: v.slice(0, idx), value: v.slice(idx + 1), enabled: true });
    } else if (a === "-u" || a === "--user") {
      const [u, ...p] = next().split(":");
      req.auth = { type: "basic", username: u ?? "", password: p.join(":") };
    } else if (a === "--url") req.url = next();
    else if (!a.startsWith("-") && !req.url) req.url = a;
  }
  // Paramètres de requête → onglet Params.
  try {
    const u = new URL(req.url);
    u.searchParams.forEach((v, k) => req.query.push({ key: k, value: v, enabled: true }));
    u.search = "";
    req.url = u.toString();
  } catch {
    /* URL avec variables : laissée telle quelle */
  }
  const auth = req.headers.find((h) => h.key.toLowerCase() === "authorization" && /^bearer /i.test(h.value));
  if (auth) {
    req.auth = { type: "bearer", token: auth.value.replace(/^bearer /i, "") };
    req.headers = req.headers.filter((h) => h !== auth);
  }
  const ct = req.headers.find((h) => h.key.toLowerCase() === "content-type")?.value ?? "";
  if (form.length) req.body = { type: "multipart", fields: form };
  else if (urlencoded.length) req.body = { type: "form", fields: urlencoded };
  else if (data != null) {
    let isJson = ct.includes("json");
    if (!ct) {
      try {
        JSON.parse(data);
        isJson = true;
      } catch {
        isJson = false;
      }
    }
    req.body = isJson ? { type: "json", text: data } : { type: "text", text: data, content_type: ct || undefined };
    req.headers = req.headers.filter((h) => !(isJson && h.key.toLowerCase() === "content-type"));
    if (req.method === "GET") req.method = "POST";
  }
  return req;
}

const SECRET_HEADERS = ["authorization", "cookie", "set-cookie", "x-api-key", "api-key", "private-token", "x-auth-token", "proxy-authorization"];
export const isSecretHeader = (k: string) => SECRET_HEADERS.includes(k.toLowerCase()) || /token|secret|password|apikey|api-key/i.test(k);

/** Copie exportable : secrets masqués par défaut (auth, en-têtes sensibles, variables secrètes). */
export function sanitize<T extends ApiRequest>(req: T): T {
  const a = req.auth;
  const auth: Auth = a.type === "bearer" ? { ...a, token: "***" } : a.type === "basic" ? { ...a, password: "***" } : a.type === "api_key" ? { ...a, value: "***" } : a;
  return { ...req, auth, headers: req.headers.map((h) => (isSecretHeader(h.key) ? { ...h, value: "***" } : h)) };
}

export function exportCollection(c: Collection, envs: Environment[], includeSecrets = false): string {
  const data = {
    format: "devpilot-collection/1",
    collection: includeSecrets ? c : { ...c, requests: c.requests.map(sanitize) },
    environments: envs.map((e) => ({ ...e, vars: e.vars.map((v) => (!includeSecrets && /token|secret|password|key/i.test(v.key) ? { ...v, value: "***" } : v)) })),
  };
  return JSON.stringify(data, null, 2);
}

/** Import : format DevPilot ou collection Postman v2.x (requêtes simples). */
export function importCollection(json: string): { collection: Collection; environments: Environment[] } {
  const d = JSON.parse(json);
  if (d.format === "devpilot-collection/1") return { collection: d.collection, environments: d.environments ?? [] };
  if (d.info && Array.isArray(d.item)) {
    const reqs: ApiRequest[] = [];
    const walk = (items: any[]) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const it of items) {
        if (it.item) walk(it.item);
        else if (it.request) {
          const r = emptyRequest();
          r.name = it.name ?? "Requête";
          r.method = (it.request.method ?? "GET").toUpperCase();
          r.url = typeof it.request.url === "string" ? it.request.url : it.request.url?.raw ?? "";
          r.headers = (it.request.header ?? []).map((h: any) => ({ key: h.key, value: h.value, enabled: !h.disabled })); // eslint-disable-line @typescript-eslint/no-explicit-any
          if (it.request.body?.mode === "raw") r.body = { type: "json", text: it.request.body.raw ?? "" };
          reqs.push(r);
        }
      }
    };
    walk(d.item);
    return { collection: { name: d.info.name ?? "Import Postman", requests: reqs }, environments: [] };
  }
  throw new Error("Format de collection non reconnu (DevPilot ou Postman v2)");
}
