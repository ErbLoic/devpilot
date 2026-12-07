import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Code2, Globe, Monitor, Play, Search, Square, SquareTerminal } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Dialog, Select, StatusBadge } from "@/components/ui";
import { toast } from "sonner";
import { LifecycleView } from "@/components/Reports";
import { runAction } from "@/lib/actions";
import { call, inTauri } from "@/lib/api";
import { useApp } from "@/lib/store";
import type { LifecycleReport, Notification, ProjectItem } from "@/lib/types";
import { relativeTime } from "@/lib/utils";

export function useProjects() {
  return useQuery<ProjectItem[]>({ queryKey: ["projects"], queryFn: () => call("list_projects", { includeArchived: false }), enabled: inTauri });
}

export function Topbar() {
  const { activeProject, setActiveProject, setPaletteOpen } = useApp();
  const [lastReport, setLastReport] = useState<LifecycleReport | null>(null);
  const qc = useQueryClient();
  const { data: projects } = useProjects();
  const { data: notifs } = useQuery<Notification[]>({ queryKey: ["notifications"], queryFn: () => call("notifications", { unreadOnly: false }), enabled: inTauri, refetchInterval: 60_000 });
  const [showNotifs, setShowNotifs] = useState(false);
  const current = projects?.find((p) => p.slug === activeProject);
  const unread = notifs?.filter((n) => !n.read).length ?? 0;

  const choose = (slug: string) => {
    setActiveProject(slug || null);
    call("set_setting", { key: "active_project", value: slug || null }).catch(() => {});
  };

  const act = async (what: string) => {
    if (!current) return;
    if (what === "start" || what === "stop") {
      const r = await runAction<LifecycleReport>(() => call(what === "start" ? "start_project" : "stop_project", { slug: current.slug, dryRun: false, build: false, taskId: null }));
      const failed = r?.steps.find((s) => s.status === "error");
      if (failed) {
        toast.error(`Échec à l'étape « ${failed.step} »`, {
          description: failed.hint ?? failed.message,
          duration: 15000,
          action: { label: "Voir le détail", onClick: () => setLastReport(r!) },
        });
      } else if (r) {
        toast.success(what === "start" ? "Projet démarré" : "Projet arrêté");
      }
      qc.invalidateQueries({ queryKey: ["projects"] });
      qc.invalidateQueries({ queryKey: ["overview"] });
    } else {
      await runAction(() => call("open_project", { slug: current.slug, target: what }));
    }
  };

  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b px-4">
      <Select value={activeProject ?? ""} onChange={(e) => choose(e.target.value)} className="w-56" aria-label="Projet actif">
        <option value="">— Aucun projet actif —</option>
        {projects?.map((p) => (
          <option key={p.slug} value={p.slug}>
            {p.running ? "● " : ""}
            {p.config.project.name}
          </option>
        ))}
      </Select>
      {current && (
        <Badge tone={current.config.project.environment === "wsl" ? "accent" : "neutral"}>
          <Monitor className="size-3" />
          {current.config.project.environment === "wsl" ? `WSL · ${current.config.project.distribution ?? "défaut"}` : "Windows"}
        </Badge>
      )}
      <button onClick={() => setPaletteOpen(true)} className="flex h-8 flex-1 items-center gap-2 rounded-md border bg-background px-2.5 text-muted-foreground hover:border-accent/50 max-w-md">
        <Search className="size-3.5" />
        <span className="flex-1 text-left">Rechercher un projet, une action, une commande…</span>
        <kbd className="rounded border bg-muted px-1.5 text-[11px]">Ctrl K</kbd>
      </button>
      <div className="ml-auto flex items-center gap-1">
        {current && (
          <>
            {current.running ? (
              <Button size="sm" variant="secondary" onClick={() => act("stop")} title="Arrêter le projet">
                <Square /> Stop
              </Button>
            ) : (
              <Button size="sm" onClick={() => act("start")} title="Démarrer le projet">
                <Play /> Start
              </Button>
            )}
            <Button size="icon" variant="ghost" onClick={() => act("ide")} title="Ouvrir dans l'IDE" aria-label="IDE">
              <Code2 />
            </Button>
            <Button size="icon" variant="ghost" onClick={() => act("terminal")} title="Ouvrir un terminal" aria-label="Terminal">
              <SquareTerminal />
            </Button>
            {current.config.project.url && (
              <Button size="icon" variant="ghost" onClick={() => act("browser")} title={current.config.project.url} aria-label="Navigateur">
                <Globe />
              </Button>
            )}
          </>
        )}
        <Button size="icon" variant="ghost" onClick={() => setShowNotifs(true)} aria-label="Notifications" className="relative">
          <Bell />
          {unread > 0 && <span className="absolute right-1 top-1 size-2 rounded-full bg-danger" />}
        </Button>
      </div>
      <Dialog
        open={showNotifs}
        onClose={() => setShowNotifs(false)}
        title="Notifications"
        description={`${unread} non lue(s)`}
        footer={
          <Button
            variant="secondary"
            onClick={async () => {
              await call("mark_notifications_read", { id: null });
              qc.invalidateQueries({ queryKey: ["notifications"] });
            }}
          >
            Tout marquer comme lu
          </Button>
        }
      >
        {!notifs?.length ? (
          <p className="py-6 text-center text-muted-foreground">Aucune notification.</p>
        ) : (
          <ul className="divide-y">
            {notifs.map((n) => (
              <li key={n.id} className={n.read ? "py-2 opacity-60" : "py-2"}>
                <div className="flex items-center gap-2">
                  <StatusBadge status={n.level === "error" ? "error" : n.level === "warning" ? "warning" : "ok"} />
                  <span className="font-medium">{n.title}</span>
                  <span className="ml-auto text-[11px] text-muted-foreground">{relativeTime(n.at)}</span>
                </div>
                {n.body && <p className="mt-0.5 text-[12px] text-muted-foreground">{n.body}</p>}
              </li>
            ))}
          </ul>
        )}
      </Dialog>
      <Dialog open={!!lastReport} onClose={() => setLastReport(null)} title="Démarrage du projet" wide>
        {lastReport && (
          <LifecycleView
            reports={[lastReport]}
            onRerun={async (skip) => {
              const slug = lastReport.project;
              setLastReport(null);
              const r = await runAction<LifecycleReport>(() => call("start_project", { slug, dryRun: false, build: false, skip, taskId: null }));
              if (r) setLastReport(r);
              qc.invalidateQueries({ queryKey: ["projects"] });
            }}
          />
        )}
      </Dialog>
    </header>
  );
}
