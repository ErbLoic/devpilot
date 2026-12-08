import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Check, Code2, KeyRound, Monitor, Palette, RotateCcw, Settings, ShieldCheck, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Avatar, Badge, Button, Card, Empty, ErrorBox, Input, Kbd, Label, PageHeader, Switch } from "@/components/ui";
import { confirmAction, runAction } from "@/lib/actions";
import { call, errorMessage } from "@/lib/api";
import { useApp } from "@/lib/store";
import { cn } from "@/lib/utils";

const ACCENTS: [string, string][] = [
  ["Indigo", "239 84% 67%"],
  ["Bleu", "212 92% 58%"],
  ["Émeraude", "158 64% 42%"],
  ["Ambre", "35 92% 52%"],
  ["Rose", "330 76% 60%"],
  ["Ardoise", "215 16% 55%"],
];

const SECTIONS = [
  { id: "apparence", label: "Apparence", icon: <Palette /> },
  { id: "windows", label: "Intégration Windows", icon: <Monitor /> },
  { id: "comptes", label: "Comptes Git", icon: <KeyRound /> },
  { id: "notifications", label: "Notifications", icon: <Bell /> },
  { id: "ide", label: "IDE", icon: <Code2 /> },
  { id: "donnees", label: "Données et confidentialité", icon: <ShieldCheck /> },
] as const;

export function SettingsPage() {
  const { data: info } = useQuery<{ version: string; config_dir: string; data_dir: string; portable: boolean }>({ queryKey: ["app-info"], queryFn: () => call("app_info") });
  const [current, setCurrent] = useState<string>(SECTIONS[0].id);
  const refs = useRef<Record<string, HTMLElement | null>>({});

  // Section visible → entrée de navigation active.
  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setCurrent(top.target.id);
      },
      { rootMargin: "-10% 0px -70% 0px" },
    );
    Object.values(refs.current).forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);

  const section = (id: (typeof SECTIONS)[number]["id"]) => ({ id, ref: (el: HTMLElement | null) => void (refs.current[id] = el), className: "scroll-mt-6" });

  return (
    <div>
      <PageHeader title="Paramètres" icon={<Settings />} description={info ? `DevPilot ${info.version}${info.portable ? " · mode portable" : ""} · tout reste sur ce poste` : undefined} />
      <div className="grid gap-8 px-6 pb-10 lg:grid-cols-[200px_minmax(0,760px)]">
        <nav aria-label="Sections des paramètres" className="hidden lg:block">
          <ul className="sticky top-4 space-y-0.5">
            {SECTIONS.map((s) => (
              <li key={s.id}>
                <button
                  onClick={() => refs.current[s.id]?.scrollIntoView({ behavior: "smooth", block: "start" })}
                  className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground [&_svg]:size-3.5", current === s.id && "bg-muted font-medium text-foreground")}
                >
                  {s.icon}
                  {s.label}
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <div className="min-w-0 space-y-8">
          <section {...section("apparence")}><Appearance /></section>
          <section {...section("windows")}><DesktopIntegration /></section>
          <section {...section("comptes")} >
            <SectionTitle title="Comptes Git" description="Pour les MR/PR, pipelines et tickets. Les tokens vont dans le Gestionnaire d'identifiants Windows, jamais dans un fichier ni dans les logs." />
            <div className="space-y-4">
              <ForgeAccounts kind="gitlab" />
              <ForgeAccounts kind="github" />
            </div>
          </section>
          <section {...section("notifications")}><ForgeNotifications /></section>
          <section {...section("ide")}><Ides /></section>
          <section {...section("donnees")}><DataPrivacy info={info} /></section>
        </div>
      </div>
    </div>
  );
}

function SectionTitle({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-end gap-3">
      <div className="min-w-0 flex-1">
        <h2 className="font-display text-[15px] font-semibold tracking-tight">{title}</h2>
        {description && <p className="mt-0.5 text-[12.5px] text-muted-foreground">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

/** Ligne de réglage : libellé et explication à gauche, contrôle à droite. */
function Row({ title, description, children, disabled }: { title: React.ReactNode; description?: React.ReactNode; children: React.ReactNode; disabled?: boolean }) {
  return (
    <div className={cn("flex items-center gap-6 px-4 py-3.5", disabled && "opacity-50")}>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{title}</div>
        {description && <div className="mt-0.5 text-[12px] leading-snug text-muted-foreground">{description}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

const persist = (key: string, value: unknown) => call("set_setting", { key, value }).catch((e) => toast.error(errorMessage(e)));

function ThemePreview({ mode }: { mode: "dark" | "light" }) {
  const dark = mode === "dark";
  return (
    <span className={cn("flex h-full w-full gap-1 p-1.5", dark ? "bg-[#0e1016]" : "bg-[#f4f5f8]")}>
      <span className={cn("w-1/4 rounded-sm", dark ? "bg-[#161922]" : "bg-[#e7e9ef]")} />
      <span className="flex flex-1 flex-col gap-1">
        <span className={cn("h-2 w-2/3 rounded-sm", dark ? "bg-[#2a2f3d]" : "bg-[#d5d9e2]")} />
        <span className={cn("flex-1 rounded-sm border", dark ? "border-[#262b38] bg-[#151821]" : "border-[#dde1e8] bg-white")} />
      </span>
    </span>
  );
}

function Appearance() {
  const { theme, setTheme, accent, setAccent } = useApp();
  const qc = useQueryClient();
  const { data: tray } = useQuery<boolean | null>({ queryKey: ["setting", "close_to_tray"], queryFn: () => call("get_setting", { key: "close_to_tray" }) });
  const themes = [
    { id: "dark", label: "Sombre" },
    { id: "light", label: "Clair" },
    { id: "system", label: "Système" },
  ] as const;
  return (
    <>
      <SectionTitle title="Apparence" />
      <Card className="divide-y">
        <div className="px-4 py-4">
          <div className="mb-3 text-[13px] font-medium">Thème</div>
          <div className="grid max-w-md grid-cols-3 gap-3">
            {themes.map((t) => (
              <button key={t.id} onClick={() => { setTheme(t.id); persist("theme", t.id); }} className="group text-left" aria-pressed={theme === t.id}>
                <span className={cn("flex h-16 overflow-hidden rounded-lg border-2 transition-colors", theme === t.id ? "border-accent" : "border-border group-hover:border-input")}>
                  {t.id === "system" ? (
                    <>
                      <span className="w-1/2 overflow-hidden"><span className="flex h-full w-[200%]"><ThemePreview mode="light" /></span></span>
                      <span className="w-1/2 overflow-hidden"><span className="-ml-[100%] flex h-full w-[200%]"><ThemePreview mode="dark" /></span></span>
                    </>
                  ) : (
                    <ThemePreview mode={t.id} />
                  )}
                </span>
                <span className={cn("mt-1.5 flex items-center gap-1 text-[12px]", theme === t.id ? "font-medium text-foreground" : "text-muted-foreground")}>
                  {theme === t.id && <Check className="size-3 text-accent" />}
                  {t.label}
                </span>
              </button>
            ))}
          </div>
        </div>
        <Row title="Couleur d'accent" description="Boutons principaux, sélection et indicateurs.">
          <div className="flex gap-1.5">
            {ACCENTS.map(([n, v]) => (
              <button
                key={n}
                title={n}
                aria-label={n}
                aria-pressed={accent === v}
                onClick={() => { setAccent(v); persist("accent", v); }}
                className={cn("grid size-6 place-items-center rounded-full ring-offset-2 ring-offset-card transition-shadow", accent === v ? "ring-2 ring-foreground/70" : "hover:ring-2 hover:ring-border")}
                style={{ background: `hsl(${v})` }}
              >
                {accent === v && <Check className="size-3 text-white" />}
              </button>
            ))}
          </div>
        </Row>
        <Row title="Réduire dans la zone de notification" description="Fermer la fenêtre garde DevPilot actif près de l'horloge.">
          <Switch checked={tray ?? true} label="Réduire dans la zone de notification à la fermeture" onChange={(v) => { persist("close_to_tray", v); qc.setQueryData(["setting", "close_to_tray"], v); }} />
        </Row>
      </Card>
    </>
  );
}

function DesktopIntegration() {
  const qc = useQueryClient();
  const { data } = useQuery<{ autostart: boolean; shortcut: string; default_shortcut: string }>({ queryKey: ["desktop-settings"], queryFn: () => call("desktop_settings") });
  const [sc, setSc] = useState<string | null>(null);
  const value = sc ?? data?.shortcut ?? "";
  const refresh = () => qc.invalidateQueries({ queryKey: ["desktop-settings"] });

  const saveShortcut = (v: string) =>
    call("set_global_shortcut", { shortcut: v })
      .then(() => { toast.success(v ? `Raccourci ${v} actif` : "Raccourci désactivé"); setSc(null); refresh(); })
      .catch((e) => toast.error(errorMessage(e)));

  return (
    <>
      <SectionTitle title="Intégration Windows" />
      <Card className="divide-y">
        <Row title="Lancer à l'ouverture de session" description="DevPilot démarre discrètement dans la zone de notification.">
          <Switch checked={!!data?.autostart} label="Lancer DevPilot à l'ouverture de session" onChange={(v) => call("set_autostart", { enabled: v }).then(refresh).catch((x) => toast.error(errorMessage(x)))} />
        </Row>
        <div className="px-4 py-3.5">
          <div className="flex items-center gap-6">
            <div className="min-w-0 flex-1">
              <label htmlFor="global-shortcut" className="text-[13px] font-medium">Raccourci global</label>
              <div className="mt-0.5 text-[12px] text-muted-foreground">
                Affiche ou masque DevPilot depuis n'importe quelle application. {data?.shortcut ? <>Actuel : {data.shortcut.split("+").map((k, i) => <Kbd key={i} className="mx-0.5">{k}</Kbd>)}</> : "Désactivé."}
              </div>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Input id="global-shortcut" className="w-48 font-mono" value={value} placeholder="désactivé" onChange={(e) => setSc(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") saveShortcut(value.trim()); }} />
            <Button size="sm" disabled={sc == null || sc.trim() === data?.shortcut} onClick={() => saveShortcut(value.trim())}>Appliquer</Button>
            <Button size="sm" variant="ghost" onClick={() => saveShortcut(data?.default_shortcut ?? "Ctrl+Alt+D")}><RotateCcw /> Par défaut</Button>
            <Button size="sm" variant="ghost" onClick={() => saveShortcut("")}>Désactiver</Button>
          </div>
          <p className="mt-1.5 text-[11.5px] text-muted-foreground">Format : Ctrl+Alt+D, CommandOrControl+Shift+K… Au moins un modificateur.</p>
        </div>
      </Card>
    </>
  );
}

type Account = { url: string; username: string; is_default: boolean; token_stored: boolean; valid?: boolean | null; error?: string; version?: string };

const FORGE = {
  gitlab: {
    title: "GitLab",
    list: "gitlab_accounts",
    hostLabel: "Instance",
    hostHint: undefined as string | undefined,
    hostDefault: "https://gitlab.com",
    hostPlaceholder: "https://gitlab.entreprise.fr",
    tokenLabel: "Personal Access Token",
    tokenHint: "read_api, ou api pour les actions",
    help: "Le token est vérifié auprès de l'instance avant d'être enregistré. La vérification TLS n'est jamais désactivée (les certificats d'entreprise du magasin Windows sont reconnus).",
    color: "#e24329",
  },
  github: {
    title: "GitHub",
    list: "github_accounts",
    hostLabel: "Hôte",
    hostHint: "github.com ou GitHub Enterprise",
    hostDefault: "github.com",
    hostPlaceholder: "github.com",
    tokenLabel: "Token",
    tokenHint: "fine-grained conseillé",
    help: "Permissions conseillées (token fine-grained limité à vos dépôts) : Contents (lecture), Pull requests, Issues, Actions (lecture/écriture), Metadata.",
    color: "#8b949e",
  },
};

function ForgeAccounts({ kind }: { kind: "gitlab" | "github" }) {
  const f = FORGE[kind];
  const qc = useQueryClient();
  const { data, error, isFetching, refetch } = useQuery<Account[]>({ queryKey: [`${kind}-accounts`, "verify"], queryFn: () => call(f.list, { verify: true }) });
  const [host, setHost] = useState(f.hostDefault);
  const [token, setToken] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);

  const add = async () => {
    setBusy(true);
    try {
      if (kind === "gitlab") {
        const u = await call<{ username: string }>("gitlab_login", { url: host.trim(), token: token.trim(), makeDefault: false });
        toast.success(`Connecté à GitLab en tant que ${u.username}`);
      } else {
        const u = await call<{ login: string }>("github_login", { host: host.trim(), token: token.trim(), makeDefault: false });
        toast.success(`Connecté à GitHub en tant que ${u.login}`);
        qc.invalidateQueries({ queryKey: ["forge"] });
      }
      setToken("");
      setAdding(false);
      qc.invalidateQueries({ queryKey: [`${kind}-accounts`] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (a: Account) => {
    if (!(await confirmAction({ title: "Supprimer le compte", message: `Le token ${f.title} de ${a.username} sera effacé du Gestionnaire d'identifiants Windows.` }))) return;
    await runAction(() => (kind === "gitlab" ? call("gitlab_logout", { url: a.url, username: a.username }) : call("github_logout", { host: a.url, username: a.username })), { success: "Compte supprimé" });
    void refetch();
  };

  const showForm = adding || (data && !data.length);
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-2.5 border-b px-4 py-3">
        <span className="size-2.5 rounded-full" style={{ background: f.color }} />
        <span className="font-medium">{f.title}</span>
        <span className="text-[12px] text-muted-foreground">{data ? `${data.length} compte(s)` : ""}</span>
        <span className="ml-auto flex gap-1">
          {!!data?.length && <Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}>Vérifier</Button>}
          {!!data?.length && !adding && <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>Ajouter un compte</Button>}
        </span>
      </div>
      {error && <div className="p-3"><ErrorBox error={error} /></div>}
      {!!data?.length && (
        <ul className="divide-y">
          {data.map((a) => (
            <li key={a.url + a.username} className="group flex items-center gap-3 px-4 py-2.5">
              <Avatar name={a.username} size="sm" className="rounded-full" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 font-medium">{a.username} {a.is_default && <Badge>par défaut</Badge>}</div>
                <div className="truncate text-[11.5px] text-muted-foreground">{a.url}{a.version ? ` · GitLab ${a.version}` : ""}</div>
              </div>
              {a.valid === true && <Badge tone="success">token valide</Badge>}
              {a.valid === false && <Badge tone="danger">{a.error ?? "token invalide"}</Badge>}
              {!a.token_stored && <Badge tone="danger">token absent</Badge>}
              <Button size="icon" variant="ghost" className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" title="Supprimer le compte et le token" aria-label={`Supprimer le compte ${a.username}`} onClick={() => remove(a)}><Trash2 /></Button>
            </li>
          ))}
        </ul>
      )}
      {showForm && (
        <div className={cn("space-y-3 p-4", !!data?.length && "border-t bg-muted/20")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label hint={f.hostHint}>{f.hostLabel}</Label><Input value={host} onChange={(e) => setHost(e.target.value)} placeholder={f.hostPlaceholder} /></div>
            <div><Label hint={f.tokenHint}>{f.tokenLabel}</Label><Input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" onKeyDown={(e) => { if (e.key === "Enter" && token.trim()) void add(); }} /></div>
          </div>
          <div className="flex items-center gap-2">
            <p className="flex-1 text-[11.5px] leading-snug text-muted-foreground">{f.help}</p>
            {adding && <Button variant="ghost" onClick={() => { setAdding(false); setToken(""); }}>Annuler</Button>}
            <Button loading={busy} disabled={!token.trim()} onClick={add}>Connecter</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

interface NotifSettings { enabled: boolean; interval_minutes: number; pipeline_failed: boolean; pipeline_succeeded: boolean; review_requested: boolean; assigned_issue: boolean; windows_toasts: boolean }

function ForgeNotifications() {
  const qc = useQueryClient();
  const { data } = useQuery<NotifSettings>({ queryKey: ["forge-notif"], queryFn: () => call("forge_notif_settings") });
  const [busy, setBusy] = useState(false);
  const save = async (next: NotifSettings) => {
    qc.setQueryData(["forge-notif"], next);
    try { await call("save_forge_notif_settings", { settings: next }); } catch (e) { toast.error(errorMessage(e)); }
  };
  const opts: [keyof NotifSettings, string, string][] = [
    ["review_requested", "Revue demandée", "Une PR ou MR attend votre revue."],
    ["assigned_issue", "Ticket assigné", "Un ticket vous est attribué."],
    ["pipeline_failed", "Pipeline en échec", "Sur la branche courante de vos projets."],
    ["pipeline_succeeded", "Pipeline réussi", "Utile pour les pipelines longs."],
    ["windows_toasts", "Notifications Windows", "En plus de la cloche de DevPilot."],
  ];
  return (
    <>
      <SectionTitle
        title="Notifications GitHub / GitLab"
        description="Seulement si des comptes sont configurés. Chaque événement n'est signalé qu'une fois."
        actions={
          <Button size="sm" variant="secondary" loading={busy} disabled={!data?.enabled} onClick={async () => {
            setBusy(true);
            try { const n = await call<unknown[]>("poll_forges"); toast.success(`${n.length} nouvelle(s) notification(s)`); qc.invalidateQueries({ queryKey: ["notifications"] }); } catch (e) { toast.error(errorMessage(e)); }
            setBusy(false);
          }}>Vérifier maintenant</Button>
        }
      />
      {!data ? null : (
        <Card className="divide-y">
          <Row title="Surveiller GitHub et GitLab" description="Vérification périodique, dans le respect des limites d'API.">
            <Switch checked={data.enabled} label="Activer la vérification GitHub / GitLab" onChange={(v) => save({ ...data, enabled: v })} />
          </Row>
          {opts.map(([k, title, desc]) => (
            <Row key={k} title={title} description={desc} disabled={!data.enabled}>
              <Switch checked={!!data[k]} label={title} disabled={!data.enabled} onChange={(v) => save({ ...data, [k]: v })} />
            </Row>
          ))}
          <Row title="Intervalle" description="Minimum 2 minutes." disabled={!data.enabled}>
            <span className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
              <Input className="w-16 text-right tabular-nums" type="number" min={2} disabled={!data.enabled} value={data.interval_minutes} onChange={(e) => save({ ...data, interval_minutes: Math.max(2, Number(e.target.value) || 5) })} aria-label="Intervalle en minutes" />
              min
            </span>
          </Row>
        </Card>
      )}
    </>
  );
}

function Ides() {
  const { data: ides } = useQuery<{ id: string; name: string; path: string }[]>({ queryKey: ["ides"], queryFn: () => call("detect_ides") });
  return (
    <>
      <SectionTitle title="IDE détectés" description="L'IDE préféré se choisit dans les réglages de chaque projet." />
      <Card>
        {!ides?.length ? (
          <Empty icon={<Code2 />} title="Aucun IDE détecté" description="PhpStorm, IntelliJ IDEA, VS Code et Cursor sont recherchés dans le PATH et les dossiers d'installation." />
        ) : (
          <ul className="divide-y">
            {ides.map((i) => (
              <li key={i.id} className="flex items-center gap-3 px-4 py-2.5">
                <Avatar name={i.name} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{i.name}</span>
                  <span className="block truncate font-mono text-[11px] text-muted-foreground">{i.path}</span>
                </span>
                <Badge tone="success">détecté</Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function DataPrivacy({ info }: { info?: { config_dir: string; data_dir: string } }) {
  const { setTheme, setAccent } = useApp();
  return (
    <>
      <SectionTitle title="Données et confidentialité" />
      <Card className="divide-y">
        <Row title="Configuration" description={<code className="font-mono text-[11.5px]">{info?.config_dir ?? "…"}</code>}><span /></Row>
        <Row title="Données" description={<><code className="font-mono text-[11.5px]">{info?.data_dir ?? "…"}</code> · SQLite et journaux</>}><span /></Row>
        <div className="space-y-1.5 px-4 py-3.5 text-[12.5px]">
          {["Fonctionnement 100 % local : aucune télémétrie, aucun compte requis.", "Tokens et mots de passe : uniquement dans le Gestionnaire d'identifiants Windows.", "Secrets masqués dans l'historique, les journaux et les exports."].map((t) => (
            <div key={t} className="flex items-start gap-2 text-muted-foreground"><ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-success" />{t}</div>
          ))}
        </div>
        <Row title="Réinitialiser les préférences" description="Thème, accent, projet actif et options. Les projets ne sont pas touchés.">
          <Button
            variant="secondary"
            size="sm"
            onClick={async () => {
              if (!(await confirmAction({ title: "Réinitialiser les préférences", message: "Thème, accent, projet actif et options seront réinitialisés. Les projets ne sont pas touchés.", danger: false }))) return;
              await runAction(() => call("reset_settings"), { success: "Préférences réinitialisées" });
              setTheme("dark");
              setAccent(ACCENTS[0]![1]);
            }}
          >
            <RotateCcw /> Réinitialiser
          </Button>
        </Row>
      </Card>
    </>
  );
}
