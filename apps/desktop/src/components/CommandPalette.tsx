import { useQueryClient } from "@tanstack/react-query";
import { Command } from "cmdk";
import { Boxes, Code2, FileCog, FolderGit2, GitBranch, Globe, Navigation, Play, Square, Stethoscope, Sun, Workflow } from "lucide-react";
import { useEffect, useState } from "react";
import { useProjects } from "./Topbar";
import { runAction } from "@/lib/actions";
import { call } from "@/lib/api";
import { useApp, type Page } from "@/lib/store";
import { useQuery } from "@tanstack/react-query";

const PAGES: [Page, string][] = [
  ["overview", "Vue d'ensemble"],
  ["workflows", "Ma journée et automatisations"],
  ["projects", "Projets"],
  ["git", "Git, GitHub et GitLab"],
  ["docker", "Docker"],
  ["symfony", "Symfony"],
  ["databases", "Bases de données"],
  ["terminal", "Terminal"],
  ["api", "Client API"],
  ["devtools", "Outils"],
  ["logs", "Journaux"],
  ["system", "Système et ports"],
  ["settings", "Paramètres"],
];

const SYMFONY_SHORTCUTS = ["cache:clear", "cache:warmup", "debug:router", "about", "lint:container", "doctrine:schema:validate", "doctrine:migrations:status", "messenger:stop-workers"];

export function CommandPalette() {
  const { paletteOpen, setPaletteOpen, setPage, activeProject, setActiveProject, openProject, setTheme, theme } = useApp();
  const { data: projects } = useProjects();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const { data: workflows } = useQuery<{ workflows: { name: string; file: string }[] }>({ queryKey: ["workflows"], queryFn: () => call("workflows"), enabled: paletteOpen });
  const { data: branches } = useQuery<{ name: string; current: boolean; remote: boolean }[]>({
    queryKey: ["branches", activeProject],
    queryFn: () => call("git_query", { slug: activeProject, what: "branches", arg: null }),
    enabled: paletteOpen && !!activeProject,
  });

  useEffect(() => {
    if (!paletteOpen) setSearch("");
  }, [paletteOpen]);

  if (!paletteOpen) return null;
  const close = () => setPaletteOpen(false);
  const run = (f: () => void | Promise<unknown>) => {
    close();
    void f();
  };
  const current = projects?.find((p) => p.slug === activeProject);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-[12vh]" onMouseDown={close}>
      <Command
        label="Palette de commandes"
        className="w-full max-w-xl overflow-hidden rounded-lg border bg-card shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && close()}
      >
        <Command.Input autoFocus value={search} onValueChange={setSearch} placeholder="Tapez une commande ou recherchez…" className="h-11 w-full border-b bg-transparent px-4 text-[14px] outline-none placeholder:text-muted-foreground" />
        <Command.List className="max-h-[420px] overflow-auto p-1.5 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:text-muted-foreground">
          <Command.Empty className="py-8 text-center text-muted-foreground">Aucun résultat.</Command.Empty>
          {current && (
            <Command.Group heading={`Projet actif · ${current.config.project.name}`}>
              <Item icon={<Play />} onSelect={() => run(() => runAction(() => call("start_project", { slug: current.slug, dryRun: false, build: false, taskId: null }), { success: "Projet démarré" }))}>Démarrer le projet</Item>
              <Item icon={<Square />} onSelect={() => run(() => runAction(() => call("stop_project", { slug: current.slug, dryRun: false, taskId: null }), { success: "Projet arrêté" }))}>Arrêter le projet</Item>
              <Item icon={<Stethoscope />} onSelect={() => run(() => openProject(current.slug))}>Project Doctor</Item>
              <Item icon={<Code2 />} onSelect={() => run(() => runAction(() => call("open_project", { slug: current.slug, target: "ide" })))}>Ouvrir dans l'IDE</Item>
              <Item icon={<FileCog />} onSelect={() => run(() => runAction(() => call("open_project", { slug: current.slug, target: "folder" })))}>Ouvrir le dossier</Item>
              {current.config.project.url && <Item icon={<Globe />} onSelect={() => run(() => runAction(() => call("open_url", { url: current.config.project.url })))}>{current.config.project.url}</Item>}
              {current.config.symfony.enabled &&
                SYMFONY_SHORTCUTS.map((c) => (
                  <Item key={c} icon={<Boxes />} onSelect={() => run(() => runAction((y) => call("symfony_console", { slug: current.slug, args: [c], confirmed: y, taskId: null }), { success: `${c} terminé` }))}>
                    bin/console {c}
                  </Item>
                ))}
            </Command.Group>
          )}
          <Command.Group heading="Projets">
            {projects?.map((p) => (
              <Item
                key={p.slug}
                icon={<FolderGit2 />}
                value={`projet ${p.config.project.name} ${p.slug}`}
                onSelect={() =>
                  run(() => {
                    setActiveProject(p.slug);
                    call("set_setting", { key: "active_project", value: p.slug }).catch(() => {});
                    openProject(p.slug);
                  })
                }
              >
                {p.config.project.name}
                <span className="ml-auto text-[11px] text-muted-foreground">{p.running ? "démarré" : ""}</span>
              </Item>
            ))}
          </Command.Group>
          {!!branches?.length && (
            <Command.Group heading="Branches Git">
              {branches
                .filter((b) => !b.remote)
                .slice(0, 30)
                .map((b) => (
                  <Item
                    key={b.name}
                    icon={<GitBranch />}
                    value={`branche ${b.name}`}
                    onSelect={() =>
                      run(async () => {
                        await runAction(() => call("git_action", { slug: activeProject, action: "switch", arg: b.name, paths: null, confirmed: false }), { success: `Branche ${b.name}` });
                        qc.invalidateQueries();
                      })
                    }
                  >
                    {b.name} {b.current && <span className="ml-auto text-[11px] text-accent">actuelle</span>}
                  </Item>
                ))}
            </Command.Group>
          )}
          <Command.Group heading="Ma journée">
            <Item icon={<Play />} onSelect={() => run(() => runAction(() => call("workday_start", { profile: null, dryRun: false, taskId: null }), { success: "Journée démarrée" }))}>Démarrer la journée</Item>
            <Item icon={<Square />} onSelect={() => run(() => runAction(() => call("workday_stop", { dryRun: false, taskId: null }), { success: "Journée terminée" }))}>Terminer la journée</Item>
            {workflows?.workflows.map((w) => (
              <Item key={w.file} icon={<Workflow />} value={`workflow ${w.name}`} onSelect={() => run(() => runAction(() => call("workflow_run", { name: w.file, dryRun: false, vars: {}, taskId: null }), { success: `Workflow ${w.name} terminé` }))}>
                Lancer l’automatisation « {w.name} »
              </Item>
            ))}
          </Command.Group>
          <Command.Group heading="Navigation">
            {PAGES.map(([id, label]) => (
              <Item key={id} icon={<Navigation />} value={`aller ${label}`} onSelect={() => run(() => setPage(id))}>
                Aller à {label}
              </Item>
            ))}
            <Item icon={<Sun />} onSelect={() => run(() => setTheme(theme === "dark" ? "light" : "dark"))}>Basculer thème clair / sombre</Item>
          </Command.Group>
        </Command.List>
      </Command>
    </div>
  );
}

function Item({ children, icon, onSelect, value }: { children: React.ReactNode; icon: React.ReactNode; onSelect: () => void; value?: string }) {
  return (
    <Command.Item value={value} onSelect={onSelect} className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] data-[selected=true]:bg-muted [&_svg]:size-4 [&_svg]:text-muted-foreground">
      {icon}
      {children}
    </Command.Item>
  );
}
