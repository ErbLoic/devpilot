import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle, Bell, BellOff, Code2, Globe, Info, Play, Search, Square, SquareTerminal } from "lucide-react";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { LifecycleView } from "@/components/Reports";
import { Avatar, Button, Dialog, Dot, Kbd, Popover, useDismiss } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call, inTauri } from "@/lib/api";
import { useApp } from "@/lib/store";
import type { LifecycleReport, Notification, ProjectItem } from "@/lib/types";
import { cn, relativeTime } from "@/lib/utils";

export function useProjects() {
  return useQuery<ProjectItem[]>({ queryKey: ["projects"], queryFn: () => call("list_projects", { includeArchived: false }), enabled: inTauri });
}

export function Topbar() {
  const { activeProject, setPaletteOpen, openProject } = useApp();
  const [lastReport, setLastReport] = useState<LifecycleReport | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const { data: projects } = useProjects();
  const current = projects?.find((p) => p.slug === activeProject);

  const act = async (what: string) => {
    if (!current) return;
    if (what === "start" || what === "stop") {
      setBusy(true);
      const r = await runAction<LifecycleReport>(() => call(what === "start" ? "start_project" : "stop_project", { slug: current.slug, dryRun: false, build: false, taskId: null }));
      setBusy(false);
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
    <header className="relative z-20 flex h-12 shrink-0 items-center gap-3 border-b bg-background/80 px-4 backdrop-blur">
      <button
        onClick={() => setPaletteOpen(true)}
        className="group flex h-8 w-full max-w-md items-center gap-2 rounded-lg border bg-card/60 px-2.5 text-muted-foreground shadow-sm transition-colors hover:border-input hover:text-foreground"
      >
        <Search className="size-3.5" />
        <span className="flex-1 truncate text-left">Rechercher un projet, une action, une commande…</span>
        <span className="flex gap-0.5">
          <Kbd>Ctrl</Kbd>
          <Kbd>K</Kbd>
        </span>
      </button>

      <div className="ml-auto flex items-center gap-2">
        {current && (
          <div className="flex items-center gap-1 rounded-lg border bg-card/60 py-0.5 pl-1 pr-0.5 shadow-sm">
            <button onClick={() => openProject(current.slug)} className="flex items-center gap-2 rounded-md py-0.5 pl-1 pr-2 hover:bg-muted" title="Ouvrir la fiche du projet">
              <Avatar name={current.config.project.name} color={current.config.project.color} size="sm" />
              <span className="max-w-[160px] truncate font-medium">{current.config.project.name}</span>
              <Dot tone={current.running ? "success" : "neutral"} pulse={current.running} />
            </button>
            <span className="h-4 w-px bg-border" />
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
            {current.running ? (
              <Button size="sm" variant="secondary" loading={busy} onClick={() => act("stop")} title="Arrêter le projet" className="ml-0.5">
                {!busy && <Square />} Stop
              </Button>
            ) : (
              <Button size="sm" loading={busy} onClick={() => act("start")} title="Démarrer le projet" className="ml-0.5">
                {!busy && <Play />} Start
              </Button>
            )}
          </div>
        )}
        <Notifications />
      </div>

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

const levelIcon = (level: string) =>
  level === "error" ? <AlertCircle className="size-4 text-danger" /> : level === "warning" ? <AlertTriangle className="size-4 text-warning" /> : <Info className="size-4 text-info" />;

function Notifications() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const { data: notifs } = useQuery<Notification[]>({ queryKey: ["notifications"], queryFn: () => call("notifications", { unreadOnly: false }), enabled: inTauri, refetchInterval: 60_000 });
  const unread = notifs?.filter((n) => !n.read).length ?? 0;

  return (
    <div ref={ref} className="relative">
      <Button size="icon" variant="ghost" onClick={() => setOpen(!open)} aria-label="Notifications" aria-expanded={open} className="relative h-8 w-8">
        <Bell />
        {unread > 0 && <span className="absolute right-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-semibold leading-none text-white ring-2 ring-background">{unread > 9 ? "9+" : unread}</span>}
      </Button>
      {open && (
        <Popover className="right-0 top-full mt-2 w-[380px] p-0">
          <div className="flex items-center justify-between border-b px-4 py-2.5">
            <div>
              <div className="font-semibold">Notifications</div>
              <div className="text-[11.5px] text-muted-foreground">{unread} non lue(s)</div>
            </div>
            {unread > 0 && (
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  await call("mark_notifications_read", { id: null });
                  qc.invalidateQueries({ queryKey: ["notifications"] });
                  qc.invalidateQueries({ queryKey: ["overview"] });
                }}
              >
                Tout marquer comme lu
              </Button>
            )}
          </div>
          {!notifs?.length ? (
            <div className="flex flex-col items-center gap-2 py-10 text-muted-foreground">
              <BellOff className="size-5" />
              Aucune notification.
            </div>
          ) : (
            <ul className="max-h-[420px] divide-y overflow-y-auto">
              {notifs.map((n) => (
                <li key={n.id} className={cn("flex gap-3 px-4 py-3", n.read && "opacity-55")}>
                  <span className="mt-px">{levelIcon(n.level)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="truncate font-medium">{n.title}</span>
                      <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{relativeTime(n.at)}</span>
                    </div>
                    {n.body && <p className="mt-0.5 text-[12px] text-muted-foreground">{n.body}</p>}
                  </div>
                  {!n.read && <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent" aria-label="non lue" />}
                </li>
              ))}
            </ul>
          )}
        </Popover>
      )}
    </div>
  );
}
