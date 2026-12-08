import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Search, Wrench } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, Input, Label, Pre, Select, Textarea } from "@/components/ui";
import { call, errorMessage } from "@/lib/api";
import * as dt from "@/lib/devtools";
import { cn } from "@/lib/utils";

const TOOLS = [
  ["json", "JSON Formatter / Validator"],
  ["yaml", "JSON ↔ YAML"],
  ["xml", "XML Formatter"],
  ["sql", "SQL Formatter"],
  ["base64", "Base64"],
  ["url", "URL Encoder / Decoder"],
  ["jwt", "JWT Decoder"],
  ["uuid", "UUID Generator"],
  ["hash", "Hash Generator"],
  ["password", "Password Generator"],
  ["regex", "Regex Tester"],
  ["timestamp", "Timestamp Converter"],
  ["diff", "Text Diff"],
  ["color", "Color Converter"],
  ["qr", "QR Code"],
  ["lorem", "Lorem Ipsum"],
  ["csv", "CSV Viewer"],
  ["env", ".env Comparator"],
  ["http", "HTTP Status Codes"],
  ["cron", "Cron Helper"],
  ["chmod", "Unix Permissions"],
  ["snippets", "Snippets"],
] as const;
type Tool = (typeof TOOLS)[number][0];

function copy(t: string) {
  void navigator.clipboard.writeText(t);
  toast.success("Copié");
}

function Output({ value, error }: { value?: string; error?: string | null }) {
  if (error) return <div className="rounded-md border border-danger/30 bg-danger/5 p-2 text-[12px] text-danger">{error}</div>;
  if (!value) return null;
  return (
    <div className="relative">
      <Pre className="max-h-[50vh] pr-10">{value}</Pre>
      <Button size="icon" variant="ghost" className="absolute right-1 top-1" onClick={() => copy(value)} aria-label="Copier"><Copy /></Button>
    </div>
  );
}

/** Outil texte → texte avec plusieurs transformations. */
function Transform({ actions, placeholder, rows = 10 }: { actions: [string, (s: string) => string][]; placeholder?: string; rows?: number }) {
  const [input, setInput] = useState("");
  const [out, setOut] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const run = (f: (s: string) => string) => {
    try {
      setOut(f(input));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
      setOut("");
    }
  };
  return (
    <div className="space-y-3">
      <Textarea rows={rows} placeholder={placeholder} value={input} onChange={(e) => setInput(e.target.value)} />
      <div className="flex flex-wrap gap-2">{actions.map(([l, f]) => <Button key={l} size="sm" variant="secondary" onClick={() => run(f)}>{l}</Button>)}</div>
      <Output value={out} error={err} />
    </div>
  );
}

function ToolPanel({ tool }: { tool: Tool }) {
  switch (tool) {
    case "json":
      return <Transform placeholder='{"exemple": true}' actions={[["Formater", (s) => dt.formatJson(s)], ["Minifier", dt.minifyJson], ["Valider", (s) => { const r = dt.validateJson(s); if (!r.ok) throw new Error(r.error); return "JSON valide ✓"; }]]} />;
    case "yaml":
      return <Transform actions={[["JSON → YAML", dt.jsonToYaml], ["YAML → JSON", dt.yamlToJson], ["Formater YAML", dt.formatYaml]]} />;
    case "xml":
      return <Transform actions={[["Formater", dt.formatXml]]} />;
    case "sql":
      return <Transform actions={[["Formater", dt.formatSql]]} />;
    case "base64":
      return <Transform actions={[["Encoder", dt.base64Encode], ["Décoder", dt.base64Decode]]} />;
    case "url":
      return <Transform rows={5} actions={[["Encoder (composant)", encodeURIComponent], ["Décoder", decodeURIComponent], ["Encoder (URL complète)", encodeURI]]} />;
    case "jwt":
      return <JwtTool />;
    case "uuid":
      return <UuidTool />;
    case "hash":
      return <HashTool />;
    case "password":
      return <PasswordTool />;
    case "regex":
      return <RegexTool />;
    case "timestamp":
      return <TimestampTool />;
    case "diff":
      return <DiffTool />;
    case "color":
      return <ColorTool />;
    case "qr":
      return <QrTool />;
    case "lorem":
      return <LoremTool />;
    case "csv":
      return <CsvTool />;
    case "env":
      return <EnvTool />;
    case "http":
      return <HttpTool />;
    case "cron":
      return <CronTool />;
    case "chmod":
      return <ChmodTool />;
    case "snippets":
      return <SnippetsTool />;
  }
}

function JwtTool() {
  const [t, setT] = useState("");
  const r = useMemo(() => {
    if (!t.trim()) return null;
    try {
      return { ok: dt.decodeJwt(t) };
    } catch (e) {
      return { err: (e as Error).message };
    }
  }, [t]);
  return (
    <div className="space-y-3">
      <div className="rounded-md border border-warning/30 bg-warning/5 p-2 text-[12px] text-warning">Le décodage ne vérifie pas la signature : un JWT décodé n'est pas un JWT valide.</div>
      <Textarea rows={4} placeholder="eyJhbGciOi…" value={t} onChange={(e) => setT(e.target.value)} />
      {r?.err && <Output error={r.err} />}
      {r?.ok && (
        <>
          {r.ok.expires && <div className="text-[12px]">Expiration : {new Date(r.ok.expires).toLocaleString("fr-FR")} {r.ok.expired ? <Badge tone="danger">expiré</Badge> : <Badge tone="success">valide dans le temps</Badge>}</div>}
          <Label>En-tête</Label><Output value={JSON.stringify(r.ok.header, null, 2)} />
          <Label>Payload</Label><Output value={JSON.stringify(r.ok.payload, null, 2)} />
        </>
      )}
    </div>
  );
}

function UuidTool() {
  const [n, setN] = useState(5);
  const [list, setList] = useState<string[]>([]);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2"><Input type="number" className="w-24" min={1} max={500} value={n} onChange={(e) => setN(Number(e.target.value))} /><Button onClick={() => setList(Array.from({ length: Math.min(500, Math.max(1, n)) }, () => crypto.randomUUID()))}>Générer (v4)</Button></div>
      <Output value={list.join("\n")} />
    </div>
  );
}

function HashTool() {
  const [t, setT] = useState("");
  const [res, setRes] = useState<[string, string][]>([]);
  useEffect(() => {
    let alive = true;
    void Promise.all((["SHA-1", "SHA-256", "SHA-384", "SHA-512"] as const).map(async (a) => [a, await dt.hash(a, t)] as [string, string])).then((r) => alive && setRes(r));
    return () => { alive = false; };
  }, [t]);
  return (
    <div className="space-y-3">
      <Textarea rows={5} value={t} onChange={(e) => setT(e.target.value)} placeholder="Texte à hacher" />
      <table className="table-base"><tbody>{res.map(([a, h]) => <tr key={a}><td className="w-24 font-medium">{a}</td><td className="mono break-all">{h}</td><td><Button size="icon" variant="ghost" title="Copier" onClick={() => copy(h)}><Copy /></Button></td></tr>)}</tbody></table>
      <p className="text-[11px] text-muted-foreground">MD5 n'est pas proposé (algorithme cassé, non fourni par WebCrypto).</p>
    </div>
  );
}

function PasswordTool() {
  const [len, setLen] = useState(24);
  const [o, setO] = useState({ upper: true, lower: true, digits: true, symbols: true });
  const [pw, setPw] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const gen = () => { try { setPw(dt.generatePassword(len, o)); setErr(null); } catch (e) { setErr((e as Error).message); } };
  useEffect(gen, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Input type="number" className="w-20" min={8} max={128} value={len} onChange={(e) => setLen(Number(e.target.value))} />
        {(Object.keys(o) as (keyof typeof o)[]).map((k) => <label key={k} className="flex items-center gap-1.5"><input type="checkbox" checked={o[k]} onChange={(e) => setO({ ...o, [k]: e.target.checked })} />{{ upper: "A-Z", lower: "a-z", digits: "0-9", symbols: "!@#" }[k]}</label>)}
        <Button onClick={gen}>Générer</Button>
      </div>
      <Output value={pw} error={err} />
      <p className="text-[11px] text-muted-foreground">Généré localement avec crypto.getRandomValues ; jamais enregistré.</p>
    </div>
  );
}

function RegexTool() {
  const [p, setP] = useState("(\\w+)@(\\w+)\\.fr");
  const [f, setF] = useState("gi");
  const [t, setT] = useState("contact@exemple.fr, support@devpilot.fr");
  const r = useMemo(() => { try { return { m: dt.testRegex(p, f, t) }; } catch (e) { return { err: (e as Error).message }; } }, [p, f, t]);
  return (
    <div className="space-y-3">
      <div className="flex gap-2"><Input className="mono flex-1" value={p} onChange={(e) => setP(e.target.value)} /><Input className="mono w-20" value={f} onChange={(e) => setF(e.target.value)} /></div>
      <Textarea rows={6} value={t} onChange={(e) => setT(e.target.value)} />
      {r.err ? <Output error={r.err} /> : (
        <table className="table-base"><thead><tr><th>#</th><th>Correspondance</th><th>Position</th><th>Groupes</th></tr></thead>
          <tbody>{r.m!.map((m, i) => <tr key={i}><td>{i + 1}</td><td className="mono">{m.match}</td><td>{m.index}</td><td className="mono">{m.groups.join(" · ")}</td></tr>)}</tbody></table>
      )}
    </div>
  );
}

function TimestampTool() {
  const [v, setV] = useState(String(Math.floor(Date.now() / 1000)));
  const r = useMemo(() => { try { return dt.convertTimestamp(v); } catch (e) { return (e as Error).message; } }, [v]);
  return (
    <div className="space-y-3">
      <div className="flex gap-2"><Input value={v} onChange={(e) => setV(e.target.value)} placeholder="1700000000, 1700000000000 ou 2026-12-03T10:00:00Z" /><Button variant="secondary" onClick={() => setV(String(Math.floor(Date.now() / 1000)))}>Maintenant</Button></div>
      {typeof r === "string" ? <Output error={r} /> : (
        <table className="table-base"><tbody>{Object.entries({ "Unix (s)": r.unix, "Unix (ms)": r.ms, ISO: r.iso, Local: r.local }).map(([k, x]) => <tr key={k}><td className="w-28 font-medium">{k}</td><td className="mono">{x}</td><td><Button size="icon" variant="ghost" title="Copier" onClick={() => copy(String(x))}><Copy /></Button></td></tr>)}</tbody></table>
      )}
    </div>
  );
}

function DiffTool() {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const r = useMemo(() => { try { return dt.textDiff(a, b); } catch (e) { return (e as Error).message; } }, [a, b]);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2"><Textarea rows={10} placeholder="Texte original" value={a} onChange={(e) => setA(e.target.value)} /><Textarea rows={10} placeholder="Texte modifié" value={b} onChange={(e) => setB(e.target.value)} /></div>
      {typeof r === "string" ? <Output error={r} /> : (a || b) && (
        <pre className="max-h-[40vh] overflow-auto rounded-md border bg-background p-2 font-mono text-[12px] leading-5">
          {r.map((l, i) => <div key={i} className={l.op === "+" ? "bg-success/10 text-success" : l.op === "-" ? "bg-danger/10 text-danger" : "text-muted-foreground"}>{l.op} {l.text}</div>)}
        </pre>
      )}
    </div>
  );
}

function ColorTool() {
  const [hex, setHex] = useState("#7c83ff");
  const r = useMemo(() => { try { const rgb = dt.hexToRgb(hex); return { rgb, hsl: dt.rgbToHsl(...rgb) }; } catch (e) { return (e as Error).message; } }, [hex]);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2"><input type="color" value={typeof r === "string" ? "#000000" : dt.rgbToHex(...r.rgb)} onChange={(e) => setHex(e.target.value)} className="h-9 w-12 rounded border bg-transparent" /><Input className="mono w-40" value={hex} onChange={(e) => setHex(e.target.value)} /></div>
      {typeof r === "string" ? <Output error={r} /> : (
        <table className="table-base"><tbody>{[["HEX", dt.rgbToHex(...r.rgb)], ["RGB", `rgb(${r.rgb.join(", ")})`], ["HSL", `hsl(${r.hsl[0]}, ${r.hsl[1]}%, ${r.hsl[2]}%)`]].map(([k, x]) => <tr key={k}><td className="w-16 font-medium">{k}</td><td className="mono">{x}</td><td><Button size="icon" variant="ghost" title="Copier" onClick={() => copy(x!)}><Copy /></Button></td></tr>)}</tbody></table>
      )}
    </div>
  );
}

function QrTool() {
  const [t, setT] = useState("http://localhost:8080");
  const [src, setSrc] = useState("");
  useEffect(() => { if (t) void QRCode.toDataURL(t, { margin: 1, width: 240 }).then(setSrc).catch(() => setSrc("")); else setSrc(""); }, [t]);
  return (
    <div className="space-y-3">
      <Input value={t} onChange={(e) => setT(e.target.value)} />
      {src && <img src={src} alt="QR code" className="rounded-md border bg-white p-2" />}
    </div>
  );
}

function LoremTool() {
  const [n, setN] = useState(3);
  return <div className="space-y-3"><Input type="number" className="w-24" min={1} max={50} value={n} onChange={(e) => setN(Number(e.target.value))} /><Output value={dt.lorem(Math.min(50, Math.max(1, n)))} /></div>;
}

function CsvTool() {
  const [t, setT] = useState("");
  const [sep, setSep] = useState(",");
  const rows = useMemo(() => dt.parseCsv(t, sep), [t, sep]);
  return (
    <div className="space-y-3">
      <div className="flex gap-2"><Select value={sep} onChange={(e) => setSep(e.target.value)}><option value=",">virgule</option><option value=";">point-virgule</option><option value={"\t"}>tabulation</option></Select></div>
      <Textarea rows={6} value={t} onChange={(e) => setT(e.target.value)} placeholder="Collez du CSV" />
      {rows.length > 0 && (
        <div className="max-h-[45vh] overflow-auto rounded-md border">
          <table className="table-base"><thead><tr>{rows[0]!.map((h, i) => <th key={i}>{h}</th>)}</tr></thead><tbody>{rows.slice(1, 1001).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table>
        </div>
      )}
    </div>
  );
}

function EnvTool() {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const r = dt.compareEnv(a, b);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2"><Textarea rows={10} placeholder=".env" value={a} onChange={(e) => setA(e.target.value)} /><Textarea rows={10} placeholder=".env.local" value={b} onChange={(e) => setB(e.target.value)} /></div>
      {(a || b) && (
        <div className="grid grid-cols-3 gap-3 text-[12px]">
          <div><Label>Uniquement à gauche</Label>{r.onlyA.map((k) => <div key={k} className="mono text-danger">{k}</div>)}</div>
          <div><Label>Uniquement à droite</Label>{r.onlyB.map((k) => <div key={k} className="mono text-success">{k}</div>)}</div>
          <div><Label>Valeurs différentes</Label>{r.different.map((k) => <div key={k} className="mono text-warning">{k}</div>)}</div>
        </div>
      )}
      <p className="text-[11px] text-muted-foreground">Comparaison locale, aucune valeur n'est affichée ni transmise.</p>
    </div>
  );
}

function HttpTool() {
  const [q, setQ] = useState("");
  const list = dt.HTTP_STATUS.filter(([c, n, d]) => `${c} ${n} ${d}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-3">
      <Input placeholder="404, timeout…" value={q} onChange={(e) => setQ(e.target.value)} />
      <table className="table-base"><tbody>{list.map(([c, n, d]) => <tr key={c}><td className="w-14"><Badge tone={c < 300 ? "success" : c < 400 ? "accent" : c < 500 ? "warning" : "danger"}>{c}</Badge></td><td className="font-medium">{n}</td><td className="text-muted-foreground">{d}</td></tr>)}</tbody></table>
    </div>
  );
}

function CronTool() {
  const [e, setE] = useState("*/15 9-18 * * 1-5");
  const r = useMemo(() => { try { return dt.describeCron(e); } catch (x) { return (x as Error).message; } }, [e]);
  return (
    <div className="space-y-3">
      <Input className="mono" value={e} onChange={(x) => setE(x.target.value)} />
      {typeof r === "string" ? <Output error={r} /> : <ul className="list-disc pl-5">{r.map((l, i) => <li key={i}>{l}</li>)}</ul>}
    </div>
  );
}

function ChmodTool() {
  const [o, setO] = useState("755");
  const [s, setS] = useState("rwxr-xr-x");
  const sym = useMemo(() => { try { return dt.octalToSymbolic(o); } catch (e) { return (e as Error).message; } }, [o]);
  const oct = useMemo(() => { try { return dt.symbolicToOctal(s); } catch (e) { return (e as Error).message; } }, [s]);
  return (
    <div className="grid grid-cols-2 gap-4">
      <div><Label>Octal → symbolique</Label><Input className="mono" value={o} onChange={(e) => setO(e.target.value)} /><div className="mono mt-2">{sym}</div></div>
      <div><Label>Symbolique → octal</Label><Input className="mono" value={s} onChange={(e) => setS(e.target.value)} /><div className="mono mt-2">{oct}</div></div>
    </div>
  );
}

interface Snippet { id: string; title: string; lang: string; body: string }

/** Snippets enregistrés dans SQLite (préférence `snippets`), partagés avec la CLI. */
function SnippetsTool() {
  const qc = useQueryClient();
  const { data } = useQuery<Snippet[]>({ queryKey: ["snippets"], queryFn: async () => (await call<Snippet[] | null>("get_setting", { key: "snippets" })) ?? [] });
  const [edit, setEdit] = useState<Snippet | null>(null);
  const [q, setQ] = useState("");
  const save = async (list: Snippet[]) => {
    try { await call("set_setting", { key: "snippets", value: list }); qc.setQueryData(["snippets"], list); } catch (e) { toast.error(errorMessage(e)); }
  };
  const list = (data ?? []).filter((s) => `${s.title} ${s.lang} ${s.body}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="grid grid-cols-[260px_1fr] gap-4">
      <div className="space-y-2">
        <Input placeholder="Rechercher" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button size="sm" onClick={() => setEdit({ id: crypto.randomUUID(), title: "Nouveau snippet", lang: "bash", body: "" })}>Nouveau</Button>
        {list.map((s) => <button key={s.id} onClick={() => setEdit(s)} className={cn("block w-full rounded-md px-2 py-1.5 text-left hover:bg-muted", edit?.id === s.id && "bg-muted")}><div className="font-medium">{s.title}</div><div className="text-[11px] text-muted-foreground">{s.lang}</div></button>)}
      </div>
      {edit ? (
        <div className="space-y-2">
          <div className="flex gap-2"><Input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /><Input className="w-32" value={edit.lang} onChange={(e) => setEdit({ ...edit, lang: e.target.value })} /></div>
          <Textarea rows={14} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} />
          <div className="flex gap-2">
            <Button onClick={() => save([...(data ?? []).filter((s) => s.id !== edit.id), edit])}>Enregistrer</Button>
            <Button variant="secondary" onClick={() => copy(edit.body)}><Copy /> Copier</Button>
            <Button variant="ghost" onClick={() => { void save((data ?? []).filter((s) => s.id !== edit.id)); setEdit(null); }}>Supprimer</Button>
          </div>
          <p className="text-[11px] text-muted-foreground">N'enregistrez pas de secrets dans les snippets.</p>
        </div>
      ) : <div className="text-muted-foreground">Sélectionnez ou créez un snippet.</div>}
    </div>
  );
}

/** Regroupement des outils dans le panneau latéral. */
const GROUPS: { title: string; tools: Tool[] }[] = [
  { title: "Formats", tools: ["json", "yaml", "xml", "sql", "csv"] },
  { title: "Encodage", tools: ["base64", "url", "jwt", "hash"] },
  { title: "Générateurs", tools: ["uuid", "password", "lorem", "qr"] },
  { title: "Texte et dates", tools: ["regex", "diff", "timestamp", "color"] },
  { title: "Référence", tools: ["http", "cron", "chmod", "env"] },
  { title: "Personnel", tools: ["snippets"] },
];
const labelOf = (id: Tool) => TOOLS.find(([t]) => t === id)?.[1] ?? id;

export function DevToolsPage() {
  const [tool, setTool] = useState<Tool>("json");
  const [q, setQ] = useState("");
  const match = (id: Tool) => labelOf(id).toLowerCase().includes(q.toLowerCase());
  return (
    <div className="flex h-[calc(100vh-3rem)]">
      <aside className="flex w-[250px] shrink-0 flex-col border-r bg-sidebar/40">
        <div className="flex items-center gap-3 px-4 pb-3 pt-4">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-card text-accent shadow-card">
            <Wrench className="size-4" />
          </span>
          <div className="min-w-0">
            <h1 className="font-display text-[15px] font-semibold tracking-tight">Outils</h1>
            <div className="truncate text-[11.5px] text-muted-foreground" title="Utilitaires 100 % hors ligne : aucune donnée n'est transmise à un service externe.">
              100 % hors ligne
            </div>
          </div>
        </div>
        <div className="px-3 pb-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
            <Input className="pl-8" placeholder="Filtrer" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        <nav className="min-h-0 flex-1 overflow-auto px-2 pb-3" aria-label="Outils">
          {GROUPS.map((g) => {
            const items = g.tools.filter(match);
            if (!items.length) return null;
            return (
              <div key={g.title} className="pb-2">
                <div className="px-2.5 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">{g.title}</div>
                {items.map((id) => (
                  <button
                    key={id}
                    onClick={() => setTool(id)}
                    className={cn("block w-full rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors", tool === id ? "bg-muted font-medium text-foreground shadow-[inset_0_0_0_1px_hsl(var(--border))]" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground")}
                  >
                    {labelOf(id)}
                  </button>
                ))}
              </div>
            );
          })}
          {!GROUPS.some((g) => g.tools.some(match)) && <div className="px-2.5 py-4 text-[12px] text-muted-foreground">Aucun outil ne correspond.</div>}
        </nav>
      </aside>
      <div className="app-glow min-w-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-5xl px-6 py-6">
          <div className="mb-4 flex items-baseline gap-3">
            <h2 className="text-[19px] font-semibold tracking-tight">{labelOf(tool)}</h2>
            <span className="text-[12px] text-muted-foreground">{GROUPS.find((g) => g.tools.includes(tool))?.title}</span>
          </div>
          <Card className="p-5">
            <ToolPanel key={tool} tool={tool} />
          </Card>
        </div>
      </div>
    </div>
  );
}
