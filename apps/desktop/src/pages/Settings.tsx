import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Settings, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Input, Label, PageHeader } from "@/components/ui";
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

export function SettingsPage() {
  const { theme, setTheme, accent, setAccent } = useApp();
  const qc = useQueryClient();
  const { data: info } = useQuery<{ version: string; config_dir: string; data_dir: string; portable: boolean }>({ queryKey: ["app-info"], queryFn: () => call("app_info") });
  const { data: tray } = useQuery<boolean | null>({ queryKey: ["setting", "close_to_tray"], queryFn: () => call("get_setting", { key: "close_to_tray" }) });
  const { data: ides } = useQuery<{ id: string; name: string; path: string }[]>({ queryKey: ["ides"], queryFn: () => call("detect_ides") });

  const persist = (key: string, value: unknown) => call("set_setting", { key, value }).catch((e) => toast.error(errorMessage(e)));

  return (
    <div>
      <PageHeader title="Paramètres" icon={<Settings />} description={info ? `DevPilot ${info.version}${info.portable ? " · mode portable" : ""}` : undefined} />
      <div className="grid gap-4 px-6 pb-8 xl:grid-cols-2">
        <Card>
          <CardHeader title="Apparence" />
          <div className="space-y-4 p-4">
            <div>
              <Label>Thème</Label>
              <div className="flex gap-2">
                {(["dark", "light", "system"] as const).map((t) => (
                  <Button key={t} variant={theme === t ? "default" : "secondary"} size="sm" onClick={() => { setTheme(t); persist("theme", t); }}>
                    {t === "dark" ? "Sombre" : t === "light" ? "Clair" : "Système"}
                  </Button>
                ))}
              </div>
            </div>
            <div>
              <Label>Couleur d'accent</Label>
              <div className="flex gap-2">
                {ACCENTS.map(([n, v]) => (
                  <button key={n} title={n} aria-label={n} onClick={() => { setAccent(v); persist("accent", v); }} className={cn("size-7 rounded-full border-2", accent === v ? "border-foreground" : "border-transparent")} style={{ background: `hsl(${v})` }} />
                ))}
              </div>
            </div>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={tray ?? true} onChange={(e) => { persist("close_to_tray", e.target.checked); qc.setQueryData(["setting", "close_to_tray"], e.target.checked); }} />
              Réduire dans la zone de notification à la fermeture
            </label>
          </div>
        </Card>

        <DesktopIntegration />

        <GitLabAccounts />
        <GitHubAccounts />
        <ForgeNotifications />

        <Card>
          <CardHeader title="IDE détectés" />
          {!ides?.length ? <Empty title="Aucun IDE détecté" description="PhpStorm, IntelliJ IDEA, VS Code et Cursor sont recherchés dans le PATH et les dossiers d'installation." /> : (
            <ul className="divide-y">{ides.map((i) => <li key={i.id} className="px-4 py-2"><div className="font-medium">{i.name}</div><div className="mono truncate text-[11px] text-muted-foreground">{i.path}</div></li>)}</ul>
          )}
          <p className="border-t px-4 py-2 text-[11px] text-muted-foreground">L'IDE préféré se règle par projet (clé project.ide : phpstorm, idea, vscode, cursor).</p>
        </Card>

        <Card>
          <CardHeader title="Données & confidentialité" />
          <div className="space-y-2 p-4 text-[12px]">
            <div><span className="text-muted-foreground">Configuration : </span><code>{info?.config_dir}</code></div>
            <div><span className="text-muted-foreground">Données (SQLite, journaux) : </span><code>{info?.data_dir}</code></div>
            <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
              <li>Fonctionnement 100 % local, aucune télémétrie, aucun compte requis.</li>
              <li>Tokens et mots de passe : Gestionnaire d'identifiants Windows uniquement.</li>
              <li>Secrets masqués dans l'historique, les logs et les exports.</li>
            </ul>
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
              Réinitialiser les préférences
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}

function GitLabAccounts() {
  const qc = useQueryClient();
  const { data, error, isFetching, refetch } = useQuery<{ url: string; username: string; is_default: boolean; token_stored: boolean; valid?: boolean | null; error?: string; version?: string }[]>({ queryKey: ["gitlab-accounts", "verify"], queryFn: () => call("gitlab_accounts", { verify: true }) });
  const [url, setUrl] = useState("https://gitlab.com");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      const u = await call<{ username: string }>("gitlab_login", { url: url.trim(), token: token.trim(), makeDefault: false });
      toast.success(`Connecté en tant que ${u.username}`);
      setToken("");
      qc.invalidateQueries({ queryKey: ["gitlab-accounts"] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader title="Comptes GitLab" icon={<KeyRound />} actions={<Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}>Vérifier</Button>} />
      {error && <ErrorBox error={error} />}
      <ul className="divide-y">
        {data?.map((a) => (
          <li key={a.url + a.username} className="flex items-center gap-2 px-4 py-2">
            <div className="min-w-0 flex-1">
              <div className="font-medium">{a.username} {a.is_default && <Badge>défaut</Badge>}</div>
              <div className="truncate text-[11px] text-muted-foreground">{a.url}{a.version ? ` · GitLab ${a.version}` : ""}</div>
            </div>
            {a.valid === true && <Badge tone="success">valide</Badge>}
            {a.valid === false && <Badge tone="danger" >{a.error ?? "invalide"}</Badge>}
            {!a.token_stored && <Badge tone="danger">token absent</Badge>}
            <Button size="icon" variant="ghost" title="Supprimer le compte et le token" onClick={async () => {
              if (!(await confirmAction({ title: "Supprimer le compte", message: `Le token de ${a.username} sera effacé du Gestionnaire d'identifiants Windows.` }))) return;
              await runAction(() => call("gitlab_logout", { url: a.url, username: a.username }), { success: "Compte supprimé" });
              refetch();
            }}><Trash2 /></Button>
          </li>
        ))}
      </ul>
      <div className="space-y-2 border-t p-4">
        <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
          <div><Label>Instance</Label><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://gitlab.entreprise.fr" /></div>
          <div><Label hint="read_api, ou api pour les actions">Personal Access Token</Label><Input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" /></div>
          <div className="flex items-end"><Button loading={busy} disabled={!token.trim()} onClick={add}>Ajouter</Button></div>
        </div>
        <p className="text-[11px] text-muted-foreground">Le token est vérifié auprès de l'instance puis stocké dans le Gestionnaire d'identifiants Windows ; il n'est jamais écrit dans un fichier ni dans les logs. La vérification TLS n'est jamais désactivée (les certificats d'entreprise du magasin Windows sont reconnus).</p>
      </div>
    </Card>
  );
}

function GitHubAccounts() {
  const qc = useQueryClient();
  const { data, error, isFetching, refetch } = useQuery<{ url: string; username: string; is_default: boolean; token_stored: boolean; valid?: boolean | null; error?: string }[]>({ queryKey: ["github-accounts", "verify"], queryFn: () => call("github_accounts", { verify: true }) });
  const [host, setHost] = useState("github.com");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      const u = await call<{ login: string }>("github_login", { host: host.trim(), token: token.trim(), makeDefault: false });
      toast.success(`Connecté à GitHub en tant que ${u.login}`);
      setToken("");
      qc.invalidateQueries({ queryKey: ["github-accounts"] });
      qc.invalidateQueries({ queryKey: ["forge"] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader title="Comptes GitHub" icon={<KeyRound />} actions={<Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}>Vérifier</Button>} />
      {error && <ErrorBox error={error} />}
      <ul className="divide-y">
        {data?.map((a) => (
          <li key={a.url + a.username} className="flex items-center gap-2 px-4 py-2">
            <div className="min-w-0 flex-1">
              <div className="font-medium">{a.username} {a.is_default && <Badge>défaut</Badge>}</div>
              <div className="truncate text-[11px] text-muted-foreground">{a.url}</div>
            </div>
            {a.valid === true && <Badge tone="success">valide</Badge>}
            {a.valid === false && <Badge tone="danger">{a.error ?? "invalide"}</Badge>}
            {!a.token_stored && <Badge tone="danger">token absent</Badge>}
            <Button size="icon" variant="ghost" title="Supprimer le compte et le token" onClick={async () => {
              if (!(await confirmAction({ title: "Supprimer le compte", message: `Le token GitHub de ${a.username} sera effacé du Gestionnaire d'identifiants Windows.` }))) return;
              await runAction(() => call("github_logout", { host: a.url, username: a.username }), { success: "Compte supprimé" });
              refetch();
            }}><Trash2 /></Button>
          </li>
        ))}
      </ul>
      <div className="space-y-2 border-t p-4">
        <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
          <div><Label hint="github.com ou GitHub Enterprise">Hôte</Label><Input value={host} onChange={(e) => setHost(e.target.value)} /></div>
          <div><Label hint="fine-grained conseillé">Token</Label><Input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" /></div>
          <div className="flex items-end"><Button loading={busy} disabled={!token.trim()} onClick={add}>Ajouter</Button></div>
        </div>
        <p className="text-[11px] text-muted-foreground">Permissions conseillées (token fine-grained limité à vos dépôts) : Contents (lecture), Pull requests, Issues, Actions (lecture/écriture), Metadata. Le token est stocké dans le Gestionnaire d'identifiants Windows.</p>
      </div>
    </Card>
  );
}

interface NotifSettings { enabled: boolean; interval_minutes: number; pipeline_failed: boolean; pipeline_succeeded: boolean; review_requested: boolean; assigned_issue: boolean; windows_toasts: boolean }

function ForgeNotifications() {
  const qc = useQueryClient();
  const { data } = useQuery<NotifSettings>({ queryKey: ["forge-notif"], queryFn: () => call("forge_notif_settings") });
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const save = async (next: NotifSettings) => {
    qc.setQueryData(["forge-notif"], next);
    try { await call("save_forge_notif_settings", { settings: next }); } catch (e) { toast.error(errorMessage(e)); }
  };
  const opts: [keyof NotifSettings, string][] = [
    ["enabled", "Activer la vérification GitHub / GitLab"],
    ["review_requested", "Revue demandée (PR / MR)"],
    ["assigned_issue", "Ticket assigné"],
    ["pipeline_failed", "Pipeline / Actions en échec (branche courante des projets)"],
    ["pipeline_succeeded", "Pipeline / Actions réussi"],
    ["windows_toasts", "Notifications Windows"],
  ];
  return (
    <Card>
      <CardHeader title="Notifications GitHub / GitLab" actions={
        <Button size="sm" variant="secondary" loading={busy} onClick={async () => {
          setBusy(true);
          try { const n = await call<unknown[]>("poll_forges"); toast.success(`${n.length} nouvelle(s) notification(s)`); qc.invalidateQueries({ queryKey: ["notifications"] }); } catch (e) { toast.error(errorMessage(e)); }
          setBusy(false);
        }}>Vérifier maintenant</Button>
      } />
      <div className="space-y-2 p-4">
        {opts.map(([k, label]) => (
          <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={!!data[k]} disabled={k !== "enabled" && !data.enabled} onChange={(e) => save({ ...data, [k]: e.target.checked })} /> {label}</label>
        ))}
        <div className="flex items-center gap-2 pt-1">
          <span className="text-muted-foreground">Intervalle</span>
          <Input className="w-20" type="number" min={2} value={data.interval_minutes} onChange={(e) => save({ ...data, interval_minutes: Math.max(2, Number(e.target.value) || 5) })} />
          <span className="text-muted-foreground">minutes (minimum 2, limites d'API respectées)</span>
        </div>
        <p className="text-[11px] text-muted-foreground">Uniquement quand des comptes sont configurés. Chaque événement n'est notifié qu'une fois ; l'historique est dans la cloche de la barre supérieure.</p>
      </div>
    </Card>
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
    <Card>
      <CardHeader title="Intégration Windows" />
      <div className="space-y-4 p-4 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={!!data?.autostart}
            onChange={(e) => call("set_autostart", { enabled: e.target.checked }).then(refresh).catch((x) => toast.error(errorMessage(x)))}
          />
          Lancer DevPilot à l'ouverture de session (dans la zone de notification)
        </label>
        <div>
          <label htmlFor="global-shortcut" className="mb-1 block text-muted-foreground">Raccourci global pour afficher / masquer DevPilot</label>
          <div className="flex gap-2">
            <Input id="global-shortcut" className="max-w-56" value={value} placeholder="désactivé" onChange={(e) => setSc(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") saveShortcut(value.trim()); }} />
            <Button size="sm" onClick={() => saveShortcut(value.trim())}>Appliquer</Button>
            <Button size="sm" variant="ghost" onClick={() => saveShortcut(data?.default_shortcut ?? "Ctrl+Alt+D")}>Par défaut</Button>
            <Button size="sm" variant="ghost" onClick={() => saveShortcut("")}>Désactiver</Button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Format : Ctrl+Alt+D, CommandOrControl+Shift+K… Au moins un modificateur.</p>
        </div>
      </div>
    </Card>
  );
}
