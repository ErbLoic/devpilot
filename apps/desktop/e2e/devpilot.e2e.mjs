// Tests E2E de la GUI DevPilot via WebDriver (tauri-driver + msedgedriver).
//
// Prérequis : `cargo install tauri-driver --locked` et msedgedriver de la même
// version que WebView2 dans le PATH (ou via MSEDGEDRIVER). Aucune instance de
// DevPilot ne doit tourner (instance unique).
//
//   cd apps/desktop; npm run e2e
//
// Les données sont isolées dans un DEVPILOT_HOME temporaire : aucune
// configuration ni aucun secret de l'utilisateur n'est touché.

import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";

const ROOT = resolve(import.meta.dirname, "../../..");
const EXE = process.env.DEVPILOT_E2E_APP ?? join(ROOT, "target", "debug", "DevPilot.exe");
const CLI = join(ROOT, "target", "debug", "devpilot-cli.exe");
const PORT = 4444;
const BASE = `http://127.0.0.1:${PORT}`;
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

let driver;
let session;
let home;

// ------------------------------------------------------------ client WebDriver

async function wd(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method} ${path} : ${json.value?.message ?? res.status}`);
  return json.value;
}
const s = (path) => `/session/${session}${path}`;

async function waitFor(fn, what, timeout = 15000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`délai dépassé : ${what}${last ? ` (${last.message})` : ""}`);
}

/** Élément visible par XPath (attend son apparition). */
async function $(xpath, timeout) {
  return waitFor(async () => {
    const els = await wd("POST", s("/elements"), { using: "xpath", value: xpath });
    for (const e of els) {
      if (await wd("GET", s(`/element/${e[ELEMENT]}/displayed`))) return e[ELEMENT];
    }
    return null;
  }, xpath, timeout);
}
const click = async (xpath) => wd("POST", s(`/element/${await $(xpath)}/click`), {});
const text = (xpath) => `//*[contains(normalize-space(.), ${JSON.stringify(xpath)}) and not(*[contains(normalize-space(.), ${JSON.stringify(xpath)})])]`;
const button = (label) => `//button[normalize-space(.)=${JSON.stringify(label)} or @aria-label=${JSON.stringify(label)}]`;
const dialog = `//*[@role="dialog"]`;
async function absent(xpath) {
  await waitFor(async () => (await wd("POST", s("/elements"), { using: "xpath", value: xpath })).length === 0, `disparition de ${xpath}`);
}
async function keys(value) {
  const down = [...value].map((k) => ({ type: "keyDown", value: k }));
  const up = [...value].reverse().map((k) => ({ type: "keyUp", value: k }));
  await wd("POST", s("/actions"), { actions: [{ type: "key", id: "kbd", actions: [...down, ...up] }] });
}
const CTRL = "";

// ------------------------------------------------------------------- cycle

before(async () => {
  assert.ok(existsSync(EXE), `application introuvable : ${EXE} (lancez npm run e2e:build)`);
  assert.ok(existsSync(CLI), `CLI introuvable : ${CLI}`);
  home = mkdtempSync(join(tmpdir(), "devpilot-e2e-"));
  const env = { ...process.env, DEVPILOT_HOME: home };

  // Base SQLite de démonstration + connexion inscriptible, via la CLI.
  const dbPath = join(home, "demo e2e.db");
  writeFileSync(dbPath, ""); // fichier vide = base SQLite valide
  execFileSync(CLI, ["db", "add", "--name", "e2e", "--kind", "sqlite", "--path", dbPath, "--writable"], { env });
  execFileSync(CLI, ["db", "query", "e2e", "CREATE TABLE users (id INTEGER PRIMARY KEY, nom TEXT)", "--yes"], { env });
  execFileSync(CLI, ["db", "query", "e2e", "INSERT INTO users (nom) VALUES ('Zoé')", "--yes"], { env });

  const args = process.env.MSEDGEDRIVER ? ["--native-driver", process.env.MSEDGEDRIVER] : [];
  driver = spawn("tauri-driver", ["--port", String(PORT), ...args], { env, stdio: ["ignore", "inherit", "inherit"] });
  await waitFor(() => fetch(`${BASE}/status`).then((r) => r.ok), "démarrage de tauri-driver");
  try {
    const created = await wd("POST", "/session", {
      capabilities: { alwaysMatch: { "tauri:options": { application: EXE } } },
    });
    session = created.sessionId;
  } catch (e) {
    // msedgedriver masque la sortie de l'application : on la relance seule
    // quelques secondes pour savoir si elle plante au démarrage.
    throw new Error(`${e.message}\n--- diagnostic du lancement direct ---\n${await probeApp(env)}`);
  }
});

/** Lance l'application seule ~10 s : code de sortie et stderr si elle s'arrête. */
function probeApp(env) {
  return new Promise((done) => {
    const p = spawn(EXE, [], { env: { ...env, RUST_BACKTRACE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const t = setTimeout(() => {
      p.kill();
      done(`l'application tourne toujours après 10 s (pas de plantage au démarrage) — piste probable : version de msedgedriver ≠ WebView2.\n${out.slice(-4000)}`);
    }, 10000);
    p.on("exit", (code) => {
      clearTimeout(t);
      done(`l'application s'est arrêtée (code ${code}) :\n${out.slice(-4000)}`);
    });
  });
}

after(async () => {
  if (session) await wd("DELETE", s("")).catch(() => {});
  driver?.kill();
  if (home) rmSync(home, { recursive: true, force: true });
});

// ---------------------------------------------------------------- scénarios

describe("DevPilot GUI", () => {
  test("démarre sur la vue d'ensemble", async () => {
    await $(`//h1[normalize-space(.)="Vue d'ensemble"]`, 30000);
    await $(`//nav[@aria-label="Navigation principale"]`);
  });

  test("navigation entre les pages", async () => {
    const h1 = (t) => `//h1[normalize-space(.)=${JSON.stringify(t)}]`;
    const pages = {
      // Sans projet, la page affiche l'état vide (pas de titre).
      Projets: text("Aucun projet"),
      Outils: h1("Outils"),
      "Système": h1("Système"),
      "Vue d'ensemble": h1("Vue d'ensemble"),
    };
    for (const [page, marker] of Object.entries(pages)) {
      await click(`//nav//button[normalize-space(.)=${JSON.stringify(page)}]`);
      await $(marker);
    }
  });

  test("palette de commandes (Ctrl+K)", async () => {
    await keys(`${CTRL}k`);
    await $(`//input[@placeholder="Tapez une commande ou recherchez…"]`);
    await keys(""); // Échap
    await absent(`//input[@placeholder="Tapez une commande ou recherchez…"]`);
  });

  test("explorateur de base SQLite", async () => {
    await click(`//nav//button[normalize-space(.)="Bases de données"]`);
    await $(`//h1[normalize-space(.)="Bases de données"]`);
    await $(text("e2e"));
    await click(`//button[.//span[normalize-space(.)="users"]]`);
    await $(`//td[normalize-space(.)="Zoé"]`);
  });

  test("dump puis restauration avec confirmation obligatoire", async () => {
    await click(button("Dump"));
    await $(text("copie SQLite écrite"));

    await click(button("Restaurer"));
    await $(`${dialog}${text("Restaurer un dump")}`);
    await click(`${dialog}//li//button[normalize-space(.)="Restaurer"]`);

    // Action destructive : la confirmation doit apparaître ; Annuler n'exécute rien.
    await $(`${dialog}//button[normalize-space(.)="Confirmer"]`);
    await click(`${dialog}//button[normalize-space(.)="Annuler"]`);
    await assert.rejects($(text("base SQLite restaurée"), 1500));

    await click(`${dialog}//li//button[normalize-space(.)="Restaurer"]`);
    await click(`${dialog}//button[normalize-space(.)="Confirmer"]`);
    await $(text("base SQLite restaurée"));
  });
});
