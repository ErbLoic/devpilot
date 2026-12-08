import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectForm, joinCommandLine, splitCommandLine, startPlan, type FullConfig } from "@/components/ProjectForm";

const base = (): FullConfig =>
  ({
    schema_version: 1,
    project: { name: "Démo", slug: "demo", description: "", path: "C:\\Dev\\demo", environment: "windows", ports: [], tags: [], links: [] },
    docker: { enabled: false, compose_files: ["compose.yaml"], profiles: [], services: [] },
    symfony: { enabled: true, execution: "project", console: "bin/console", use_symfony_server: false },
    frontend: { enabled: false, execution: "project", package_manager: "npm" },
    messenger: { enabled: false, transports: [] },
    health: { urls: [], tcp: [], timeout_seconds: 60 },
    quality: { tools: [] },
    git: { branch_template: "{type}/{iid}-{slug}", default_branch_type: "feature" },
    commands: { start: [], stop: [], custom: [] },
    workday: { include: true, auto_open_ide: false, auto_open_browser: false, auto_start_docker: false, auto_pull: false, auto_migrate: false },
  }) as FullConfig;

describe("lignes de commande", () => {
  it("découpe en respectant les guillemets", () => {
    expect(splitCommandLine('composer require "vendor/a b" --dev')).toEqual(["composer", "require", "vendor/a b", "--dev"]);
    expect(joinCommandLine({ program: "composer", args: ["require", "vendor/a b"] })).toBe('composer require "vendor/a b"');
  });
});

describe("startPlan", () => {
  it("suit l'ordre du moteur : préparation avant le serveur", () => {
    const c = base();
    c.symfony.use_symfony_server = true;
    c.commands.start = [{ name: "composer install", program: "composer", args: ["install"], approved: true }];
    expect(startPlan(c)).toEqual(["composer install", "Serveur Symfony"]);
  });
});

function Harness({ onChange }: { onChange: (c: FullConfig) => void }) {
  const [c, setC] = useState(base());
  return <ProjectForm value={c} onChange={(n) => { setC(n); onChange(n); }} detection={{ project_type: "symfony", markers: ["composer.json"], compose_services: [], package_scripts: [], composer_scripts: [], env_keys: [], notes: [] }} />;
}

afterEach(cleanup);

describe("ProjectForm", () => {
  it("ajoute une étape proposée et active le serveur Symfony sans écrire de TOML", () => {
    let last = base();
    render(<Harness onChange={(c) => (last = c)} />);
    fireEvent.click(screen.getByText("Installer les dépendances PHP"));
    fireEvent.click(screen.getByLabelText("Lancer le serveur Symfony au démarrage (symfony server:start)"));
    expect(last.commands.start).toEqual([{ name: "composer install", program: "composer", args: ["install"], approved: true }]);
    expect(last.symfony.use_symfony_server).toBe(true);
    expect(screen.getAllByText("Serveur Symfony").length).toBeGreaterThan(0);
  });

  it("active Docker avec l’interrupteur", () => {
    let last = base();
    render(<Harness onChange={(c) => (last = c)} />);
    fireEvent.click(screen.getByRole("switch", { name: "Docker" }));
    expect(last.docker.enabled).toBe(true);
  });
});
