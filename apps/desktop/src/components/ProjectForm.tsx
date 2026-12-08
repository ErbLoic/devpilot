import { Boxes, ChevronDown, ChevronRight, Code2, Container, Globe, ListChecks, Plus, Sun, Trash2, Workflow, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge, Button, Input, Select, Textarea } from "@/components/ui";
import { call, errorMessage } from "@/lib/api";
import type { ProjectConfig } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface Command {
  name: string;
  program: string;
  args: string[];
  cwd?: string;
  execution?: string;
  background?: boolean;
  approved?: boolean;
  continue_on_error?: boolean;
}

/** Configuration complète telle que renvoyée par le moteur (champs non édités conservés). */
export type FullConfig = ProjectConfig & {
  commands: { start: Command[]; stop: Command[]; custom: Command[] };
  workday: { include: boolean; auto_open_ide: boolean; auto_open_browser: boolean; auto_start_docker: boolean; auto_pull: boolean; auto_migrate: boolean };
  [k: string]: unknown;
};

export interface Detection {
  project_type: string;
  markers: string[];
  compose_services: string[];
  package_scripts: string[];
  composer_scripts: string[];
  env_keys: string[];
  notes: string[];
}

/** « composer require "a b" » → ["composer", "require", "a b"]. */
export function splitCommandLine(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}

export function joinCommandLine(c: Pick<Command, "program" | "args">): string {
  return [c.program, ...c.args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");
}

/** Ordre réel du démarrage (même logique que le moteur). */
export function startPlan(c: FullConfig): string[] {
  const steps: string[] = [];
  if (c.docker.enabled) steps.push(c.docker.services.length ? `Docker : ${c.docker.services.join(", ")}` : "Docker : tous les services");
  for (const s of c.commands.start.filter((s) => !s.background)) steps.push(s.approved ? s.name : `${s.name} (non approuvée, ignorée)`);
  if (c.symfony.enabled && c.symfony.use_symfony_server) steps.push("Serveur Symfony");
  if (c.messenger.enabled && c.messenger.transports.length) steps.push(`Workers Messenger (${c.messenger.transports.join(", ")})`);
  if (c.frontend.enabled && c.frontend.script) steps.push(`Front : ${c.frontend.package_manager} run ${c.frontend.script}`);
  for (const s of c.commands.start.filter((s) => s.background)) steps.push(`${s.name} (en continu)`);
  return steps;
}

const SUGGESTIONS: { when: (d?: Detection) => boolean; name: string; line: string }[] = [
  { when: (d) => !d || d.markers.includes("composer.json"), name: "Installer les dépendances PHP", line: "composer install" },
  { when: (d) => !d || d.markers.includes("composer.json"), name: "Vérifier les failles (composer audit)", line: "composer audit" },
  { when: (d) => !d || d.markers.includes("package.json"), name: "Installer les dépendances JS", line: "npm install" },
];

export function ProjectForm({ value, onChange, detection }: { value: FullConfig; onChange: (c: FullConfig) => void; detection?: Detection }) {
  const [advanced, setAdvanced] = useState(false);
  const c = value;
  const set = <K extends keyof FullConfig>(k: K, v: Partial<FullConfig[K]>) => onChange({ ...c, [k]: { ...(c[k] as object), ...v } });
  const prep = c.commands.start.filter((s) => !s.background);
  const background = c.commands.start.filter((s) => s.background);
  const setPrep = (list: Command[]) => set("commands", { start: [...list, ...background] });
  const services = [...new Set([...(detection?.compose_services ?? []), ...c.docker.services])];
  const scripts = [...new Set([...(detection?.package_scripts ?? []), ...(c.frontend.script ? [c.frontend.script] : [])])];

  if (advanced) return <AdvancedToml value={c} onChange={onChange} onClose={() => setAdvanced(false)} />;

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_260px]">
      <div className="space-y-3">
        <Section icon={<Globe />} title="Général">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Nom du projet"><Input value={c.project.name} onChange={(e) => set("project", { name: e.target.value })} /></Field>
            <Field label="Adresse du site en local" hint="ouverte par « Ouvrir le site »"><Input value={c.project.url ?? ""} placeholder="http://localhost:8000" onChange={(e) => set("project", { url: e.target.value || undefined })} /></Field>
            <Field label="Éditeur">
              <Select className="w-full" value={c.project.ide ?? ""} onChange={(e) => set("project", { ide: e.target.value || undefined })}>
                <option value="">Par défaut (réglages)</option>
                <option value="code">Visual Studio Code</option>
                <option value="phpstorm">PhpStorm</option>
                <option value="cursor">Cursor</option>
              </Select>
            </Field>
          </div>
        </Section>

        <Section icon={<Container />} title="Docker" hint="Lancer les conteneurs du projet (docker compose up)" enabled={c.docker.enabled} onToggle={(v) => set("docker", { enabled: v })}>
          {services.length ? (
            <Field label="Services à démarrer" hint="aucun coché = tous">
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {services.map((s) => (
                  <Check key={s} label={s} checked={c.docker.services.includes(s)} onChange={(v) => set("docker", { services: v ? [...c.docker.services, s] : c.docker.services.filter((x) => x !== s) })} />
                ))}
              </div>
            </Field>
          ) : (
            <p className="text-[12px] text-muted-foreground">Tous les services de {c.docker.compose_files.join(", ") || "compose.yaml"} seront démarrés.</p>
          )}
        </Section>

        <Section icon={<Boxes />} title="Symfony" hint="Console bin/console, routes, migrations" enabled={c.symfony.enabled} onToggle={(v) => set("symfony", { enabled: v })}>
          <Check label="Lancer le serveur Symfony au démarrage (symfony server:start)" checked={c.symfony.use_symfony_server} onChange={(v) => set("symfony", { use_symfony_server: v })} />
          {c.symfony.use_symfony_server && c.project.environment !== "wsl" && (
            <div className="pl-6">
              <Check label="L'ouvrir dans sa propre console Windows (il continue même DevPilot fermé)" checked={c.symfony.server_console ?? true} onChange={(v) => set("symfony", { server_console: v })} />
            </div>
          )}
          <Field label="PHP s'exécute">
            <Select className="w-64" value={c.symfony.execution} onChange={(e) => set("symfony", { execution: e.target.value })}>
              <option value="project">sur le poste</option>
              <option value="docker">dans un conteneur Docker</option>
            </Select>
          </Field>
          {c.symfony.execution === "docker" && (
            <Field label="Conteneur PHP">
              <Select className="w-64" value={c.symfony.service ?? ""} onChange={(e) => set("symfony", { service: e.target.value || undefined })}>
                <option value="">— choisir —</option>
                {services.map((s) => <option key={s}>{s}</option>)}
              </Select>
            </Field>
          )}
          <div className="border-t pt-3">
            <Check label="Workers Messenger (traitement des messages en arrière-plan)" checked={c.messenger.enabled} onChange={(v) => set("messenger", { enabled: v })} />
            {c.messenger.enabled && (
              <Field label="Transports" hint="séparés par des virgules">
                <Input className="w-64" value={c.messenger.transports.join(", ")} placeholder="async" onChange={(e) => set("messenger", { transports: e.target.value.split(",").map((t) => t.trim()).filter(Boolean) })} />
              </Field>
            )}
          </div>
        </Section>

        <Section icon={<Code2 />} title="Front (JavaScript)" hint="Serveur de développement front lancé en continu" enabled={c.frontend.enabled} onToggle={(v) => set("frontend", { enabled: v })}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Gestionnaire">
              <Select className="w-full" value={c.frontend.package_manager} onChange={(e) => set("frontend", { package_manager: e.target.value })}>
                <option value="npm">npm</option>
                <option value="yarn">yarn</option>
                <option value="pnpm">pnpm</option>
              </Select>
            </Field>
            <Field label="Script à lancer">
              <Select className="w-full" value={c.frontend.script ?? ""} onChange={(e) => set("frontend", { script: e.target.value || undefined })}>
                <option value="">— aucun —</option>
                {scripts.map((s) => <option key={s}>{s}</option>)}
              </Select>
            </Field>
          </div>
        </Section>

        <Section icon={<ListChecks />} title="Étapes de préparation" hint="Exécutées dans l'ordre avant les serveurs ; un échec arrête le démarrage">
          <ol className="space-y-2">
            {prep.map((s, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
                <span className="w-5 text-right text-[12px] text-muted-foreground">{i + 1}</span>
                <Input className="w-56" value={s.name} placeholder="Nom de l'étape" onChange={(e) => setPrep(prep.map((p, j) => (j === i ? { ...p, name: e.target.value } : p)))} />
                <Input
                  key={`${i}:${joinCommandLine(s)}`}
                  className="min-w-[180px] flex-1 font-mono text-[12px]"
                  defaultValue={joinCommandLine(s)}
                  placeholder="composer install"
                  onBlur={(e) => {
                    const [program = "", ...args] = splitCommandLine(e.target.value);
                    setPrep(prep.map((p, j) => (j === i ? { ...p, program, args } : p)));
                  }}
                />
                <Check label="continuer si erreur" checked={!!s.continue_on_error} onChange={(v) => setPrep(prep.map((p, j) => (j === i ? { ...p, continue_on_error: v } : p)))} />
                {!s.approved && (
                  <Button size="sm" variant="secondary" title="Commande détectée dans le dépôt : elle ne sera exécutée qu'après votre accord" onClick={() => setPrep(prep.map((p, j) => (j === i ? { ...p, approved: true } : p)))}>Autoriser</Button>
                )}
                <Button size="icon" variant="ghost" aria-label="Retirer l'étape" onClick={() => setPrep(prep.filter((_, j) => j !== i))}><Trash2 /></Button>
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            {SUGGESTIONS.filter((s) => s.when(detection) && !prep.some((p) => joinCommandLine(p) === s.line)).map((s) => (
              <Button key={s.line} size="sm" variant="secondary" onClick={() => { const [program = "", ...args] = splitCommandLine(s.line); setPrep([...prep, { name: s.line, program, args, approved: true }]); }}>
                <Plus /> {s.name}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => setPrep([...prep, { name: "Nouvelle étape", program: "", args: [], approved: true }])}><Plus /> Autre commande</Button>
          </div>
        </Section>

        <Section icon={<Sun />} title="Ma journée" hint="Démarrer ce projet avec « Démarrer la journée »" enabled={c.workday.include} onToggle={(v) => set("workday", { include: v })}>
          <div className="flex flex-wrap gap-x-5 gap-y-1">
            <Check label="Ouvrir l'éditeur" checked={c.workday.auto_open_ide} onChange={(v) => set("workday", { auto_open_ide: v })} />
            <Check label="Ouvrir le site" checked={c.workday.auto_open_browser} onChange={(v) => set("workday", { auto_open_browser: v })} />
            <Check label="Démarrer Docker Desktop si besoin" checked={c.workday.auto_start_docker} onChange={(v) => set("workday", { auto_start_docker: v })} />
          </div>
        </Section>

        <button className="flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground" onClick={() => setAdvanced(true)}>
          <ChevronRight className="size-3.5" /> Mode avancé : modifier le fichier de configuration (TOML)
        </button>
      </div>

      <aside className="space-y-3">
        <div className="rounded-md border p-3 lg:sticky lg:top-0">
          <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium"><Workflow className="size-3.5 text-accent" /> Au démarrage, dans l'ordre</div>
          {startPlan(c).length ? (
            <ol className="space-y-1.5">
              {startPlan(c).map((s, i) => (
                <li key={i} className="flex gap-2 text-[12px]"><span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-accent/15 text-[10px] font-semibold text-accent">{i + 1}</span>{s}</li>
              ))}
            </ol>
          ) : (
            <p className="text-[12px] text-muted-foreground">Rien n'est lancé : activez Docker, le serveur Symfony, le front ou ajoutez une étape.</p>
          )}
        </div>
        {detection && (
          <div className="space-y-2 rounded-md border p-3 text-[12px]">
            <div className="font-medium">Détecté dans le dossier</div>
            <Badge tone="accent">{detection.project_type}</Badge>
            <div className="flex flex-wrap gap-1">{detection.markers.map((m) => <Badge key={m}>{m}</Badge>)}</div>
            {detection.notes.map((n, i) => <p key={i} className="rounded border border-warning/30 bg-warning/5 p-1.5">{n}</p>)}
          </div>
        )}
      </aside>
    </div>
  );
}

function AdvancedToml({ value, onChange, onClose }: { value: FullConfig; onChange: (c: FullConfig) => void; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    call<string>("project_config_toml", { config: value }).then(setText, (e) => setErr(errorMessage(e)));
    // Chargé une seule fois à l'ouverture du mode avancé.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const back = async () => {
    try {
      onChange(await call<FullConfig>("validate_project_toml", { toml: text ?? "" }));
      onClose();
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <button className="flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground" onClick={() => void back()}>
          <ChevronDown className="size-3.5" /> Revenir au formulaire
        </button>
        <span className="text-[11px] text-muted-foreground">Le fichier est vérifié au retour au formulaire.</span>
        <Button size="icon" variant="ghost" className="ml-auto" aria-label="Fermer sans appliquer" onClick={onClose}><X /></Button>
      </div>
      {err && <div className="rounded-md border border-danger/30 bg-danger/5 p-2 text-[12px] text-danger">{err}</div>}
      <Textarea rows={24} className="font-mono text-[12px]" value={text ?? "Chargement…"} onChange={(e) => setText(e.target.value)} />
    </div>
  );
}

function Section({ icon, title, hint, enabled, onToggle, children }: { icon: React.ReactNode; title: string; hint?: string; enabled?: boolean; onToggle?: (v: boolean) => void; children: React.ReactNode }) {
  const on = enabled ?? true;
  return (
    <section className={cn("rounded-md border", !on && "bg-muted/20")}>
      <div className="flex items-center gap-3 px-3 py-2.5">
        <span className={cn("[&_svg]:size-4", on ? "text-accent" : "text-muted-foreground")}>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{title}</span>
          {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
        </span>
        {onToggle && <Switch checked={on} onChange={onToggle} label={title} />}
      </div>
      {on && <div className="space-y-3 border-t px-3 py-3">{children}</div>}
    </section>
  );
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} className={cn("relative h-5 w-9 shrink-0 rounded-full transition-colors", checked ? "bg-accent" : "bg-muted-foreground/30")}>
      <span className={cn("absolute top-0.5 size-4 rounded-full bg-white shadow transition-all", checked ? "left-[18px]" : "left-0.5")} />
    </button>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-[13px]">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[12px] text-muted-foreground">
        {label}
        {hint && <span className="ml-1 text-muted-foreground/70">· {hint}</span>}
      </div>
      {children}
    </div>
  );
}
