// Fonctions pures des Dev Tools. Tout s'exécute localement : aucune donnée
// n'est envoyée à un service externe.
import YAML from "yaml";

export function formatJson(input: string, indent = 2): string {
  return JSON.stringify(JSON.parse(input), null, indent);
}

export function minifyJson(input: string): string {
  return JSON.stringify(JSON.parse(input));
}

/** Valide un JSON et renvoie la position de l'erreur si possible. */
export function validateJson(input: string): { ok: true } | { ok: false; error: string } {
  try {
    JSON.parse(input);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export const jsonToYaml = (input: string) => YAML.stringify(JSON.parse(input));
export const yamlToJson = (input: string) => JSON.stringify(YAML.parse(input), null, 2);
export const formatYaml = (input: string) => YAML.stringify(YAML.parse(input));

export function formatXml(input: string): string {
  const doc = new DOMParser().parseFromString(input, "application/xml");
  const err = doc.querySelector("parsererror");
  if (err) throw new Error(err.textContent ?? "XML invalide");
  const lines: string[] = [];
  const walk = (node: Node, depth: number) => {
    const pad = "  ".repeat(depth);
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.textContent?.trim();
      if (t) lines.push(pad + t);
      return;
    }
    if (node.nodeType === Node.COMMENT_NODE) {
      lines.push(`${pad}<!--${node.textContent}-->`);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const attrs = [...el.attributes].map((a) => ` ${a.name}="${a.value}"`).join("");
    const kids = [...el.childNodes].filter((c) => c.nodeType !== Node.TEXT_NODE || c.textContent?.trim());
    if (!kids.length) lines.push(`${pad}<${el.tagName}${attrs}/>`);
    else if (kids.length === 1 && kids[0]!.nodeType === Node.TEXT_NODE) lines.push(`${pad}<${el.tagName}${attrs}>${kids[0]!.textContent!.trim()}</${el.tagName}>`);
    else {
      lines.push(`${pad}<${el.tagName}${attrs}>`);
      kids.forEach((k) => walk(k, depth + 1));
      lines.push(`${pad}</${el.tagName}>`);
    }
  };
  doc.childNodes.forEach((n) => walk(n, 0));
  return lines.join("\n");
}

const SQL_BREAK = ["SELECT", "FROM", "WHERE", "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET", "INSERT INTO", "VALUES", "UPDATE", "SET", "DELETE FROM", "LEFT JOIN", "RIGHT JOIN", "INNER JOIN", "JOIN", "UNION", "ON"];

/** Mise en forme SQL simple (mots-clés en majuscules et retours à la ligne). */
export function formatSql(input: string): string {
  let s = input.replace(/\s+/g, " ").trim();
  for (const kw of SQL_BREAK) {
    s = s.replace(new RegExp(`\\b${kw.replace(" ", "\\s+")}\\b`, "gi"), `\n${kw}`);
  }
  return s
    .replace(/\b(and|or)\b/gi, (m) => `\n  ${m.toUpperCase()}`)
    .replace(/,\s*/g, ",\n  ")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .join("\n")
    .trim();
}

export function base64Encode(input: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(input)));
}

export function base64Decode(input: string): string {
  const bin = atob(input.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** Décode un JWT. Ne vérifie PAS la signature. */
export function decodeJwt(token: string): { header: unknown; payload: Record<string, unknown>; expires?: string; expired?: boolean } {
  const parts = token.trim().split(".");
  if (parts.length < 2) throw new Error("JWT invalide : trois parties séparées par des points attendues");
  const pad = (p: string) => p + "=".repeat((4 - (p.length % 4)) % 4);
  const header = JSON.parse(base64Decode(pad(parts[0]!)));
  const payload = JSON.parse(base64Decode(pad(parts[1]!))) as Record<string, unknown>;
  const exp = typeof payload.exp === "number" ? payload.exp : undefined;
  return { header, payload, expires: exp ? new Date(exp * 1000).toISOString() : undefined, expired: exp ? exp * 1000 < Date.now() : undefined };
}

export async function hash(algo: "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512", input: string): Promise<string> {
  const buf = await crypto.subtle.digest(algo, new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function generatePassword(length: number, opts: { upper: boolean; lower: boolean; digits: boolean; symbols: boolean }): string {
  const sets = [opts.upper && "ABCDEFGHJKLMNPQRSTUVWXYZ", opts.lower && "abcdefghijkmnopqrstuvwxyz", opts.digits && "23456789", opts.symbols && "!@#$%^&*()-_=+[]{};:,.?"].filter(Boolean) as string[];
  if (!sets.length) throw new Error("Choisissez au moins un jeu de caractères");
  const all = sets.join("");
  const rnd = new Uint32Array(length);
  crypto.getRandomValues(rnd);
  const chars = [...rnd].map((v) => all[v % all.length]!);
  // Garantit au moins un caractère de chaque jeu choisi.
  sets.forEach((set, i) => {
    if (i < length) chars[i] = set[rnd[i]! % set.length]!;
  });
  return chars.join("");
}

export function testRegex(pattern: string, flags: string, text: string): { match: string; index: number; groups: string[] }[] {
  const re = new RegExp(pattern, flags.includes("g") ? flags : flags + "g");
  return [...text.matchAll(re)].slice(0, 500).map((m) => ({ match: m[0], index: m.index ?? 0, groups: m.slice(1).map((g) => g ?? "") }));
}

/** Timestamp Unix (s ou ms) ou date ISO → représentations. */
export function convertTimestamp(input: string): { unix: number; ms: number; iso: string; local: string } {
  const t = input.trim();
  let d: Date;
  if (/^-?\d+$/.test(t)) {
    const n = Number(t);
    d = new Date(t.length > 11 ? n : n * 1000);
  } else d = new Date(t);
  if (Number.isNaN(d.getTime())) throw new Error("Date ou timestamp invalide");
  return { unix: Math.floor(d.getTime() / 1000), ms: d.getTime(), iso: d.toISOString(), local: d.toLocaleString("fr-FR") };
}

export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.trim().replace(/^#/, "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/i.test(h)) throw new Error("Couleur hexadécimale invalide");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function rgbToHex(r: number, g: number, b: number): string {
  return "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, Math.round(l * 100)];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  h *= 60;
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}

/** Permissions Unix : `755` ↔ `rwxr-xr-x`. */
export function octalToSymbolic(octal: string): string {
  if (!/^[0-7]{3,4}$/.test(octal)) throw new Error("Mode octal attendu (ex. 755)");
  return [...octal.slice(-3)].map((d) => {
    const n = Number(d);
    return (n & 4 ? "r" : "-") + (n & 2 ? "w" : "-") + (n & 1 ? "x" : "-");
  }).join("");
}

export function symbolicToOctal(sym: string): string {
  if (!/^[r-][w-][x-][r-][w-][x-][r-][w-][x-]$/.test(sym)) throw new Error("Format attendu : rwxr-xr-x");
  return [0, 3, 6].map((i) => (sym[i] === "r" ? 4 : 0) + (sym[i + 1] === "w" ? 2 : 0) + (sym[i + 2] === "x" ? 1 : 0)).join("");
}

/** Compare deux fichiers .env : clés manquantes de chaque côté et valeurs différentes. */
export function compareEnv(a: string, b: string): { onlyA: string[]; onlyB: string[]; different: string[] } {
  const parse = (t: string) => {
    const m = new Map<string, string>();
    for (const line of t.split(/\r?\n/)) {
      const l = line.trim();
      if (!l || l.startsWith("#")) continue;
      const i = l.indexOf("=");
      if (i > 0) m.set(l.slice(0, i).replace(/^export\s+/, "").trim(), l.slice(i + 1).trim());
    }
    return m;
  };
  const A = parse(a);
  const B = parse(b);
  return {
    onlyA: [...A.keys()].filter((k) => !B.has(k)).sort(),
    onlyB: [...B.keys()].filter((k) => !A.has(k)).sort(),
    different: [...A.keys()].filter((k) => B.has(k) && B.get(k) !== A.get(k)).sort(),
  };
}

/** Diff ligne à ligne (LCS) au format unifié simplifié. */
export function textDiff(a: string, b: string): { op: " " | "-" | "+"; text: string }[] {
  const A = a.split("\n");
  const B = b.split("\n");
  const n = A.length;
  const m = B.length;
  if (n * m > 4_000_000) throw new Error("Textes trop volumineux pour la comparaison");
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = A[i] === B[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: { op: " " | "-" | "+"; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) {
      out.push({ op: " ", text: A[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ op: "-", text: A[i++]! });
    else out.push({ op: "+", text: B[j++]! });
  }
  while (i < n) out.push({ op: "-", text: A[i++]! });
  while (j < m) out.push({ op: "+", text: B[j++]! });
  return out;
}

const CRON_NAMES = ["minute", "heure", "jour du mois", "mois", "jour de la semaine"];
const DOW = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];

/** Description en français d'une expression cron à 5 champs. */
export function describeCron(expr: string): string[] {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) throw new Error("Expression cron à 5 champs attendue (min heure jour mois jour-semaine)");
  return f.map((v, i) => {
    const name = CRON_NAMES[i]!;
    const fmt = (x: string) => (i === 4 && /^\d$/.test(x) ? DOW[Number(x)]! : x);
    if (v === "*") return `chaque ${name}`;
    if (/^\*\/\d+$/.test(v)) return `toutes les ${v.slice(2)} unités de ${name}`;
    if (/^\d+-\d+$/.test(v)) return `${name} de ${v.split("-").map(fmt).join(" à ")}`;
    if (/^[\d,]+$/.test(v)) return `${name} : ${v.split(",").map(fmt).join(", ")}`;
    return `${name} : ${v}`;
  });
}

export function parseCsv(text: string, sep = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const LOREM = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua ut enim ad minim veniam quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat".split(" ");

export function lorem(paragraphs: number): string {
  const out: string[] = [];
  let k = 0;
  for (let p = 0; p < paragraphs; p++) {
    const words: string[] = [];
    for (let w = 0; w < 50; w++) words.push(LOREM[k++ % LOREM.length]!);
    const s = words.join(" ");
    out.push(s[0]!.toUpperCase() + s.slice(1) + ".");
  }
  return out.join("\n\n");
}

export const HTTP_STATUS: [number, string, string][] = [
  [100, "Continue", "Le client peut poursuivre la requête."],
  [101, "Switching Protocols", "Changement de protocole (WebSocket)."],
  [200, "OK", "Succès."],
  [201, "Created", "Ressource créée."],
  [202, "Accepted", "Requête acceptée, traitement différé."],
  [204, "No Content", "Succès sans contenu."],
  [301, "Moved Permanently", "Redirection permanente."],
  [302, "Found", "Redirection temporaire."],
  [304, "Not Modified", "Ressource inchangée (cache)."],
  [307, "Temporary Redirect", "Redirection temporaire, méthode conservée."],
  [308, "Permanent Redirect", "Redirection permanente, méthode conservée."],
  [400, "Bad Request", "Requête mal formée."],
  [401, "Unauthorized", "Authentification requise ou invalide."],
  [403, "Forbidden", "Accès refusé."],
  [404, "Not Found", "Ressource introuvable."],
  [405, "Method Not Allowed", "Méthode HTTP non autorisée."],
  [409, "Conflict", "Conflit avec l'état de la ressource."],
  [410, "Gone", "Ressource supprimée définitivement."],
  [413, "Payload Too Large", "Corps de requête trop volumineux."],
  [415, "Unsupported Media Type", "Content-Type non pris en charge."],
  [422, "Unprocessable Content", "Données invalides (validation)."],
  [429, "Too Many Requests", "Limite de requêtes atteinte."],
  [500, "Internal Server Error", "Erreur serveur."],
  [502, "Bad Gateway", "Réponse invalide d'un serveur amont."],
  [503, "Service Unavailable", "Service indisponible."],
  [504, "Gateway Timeout", "Délai dépassé côté serveur amont."],
];
