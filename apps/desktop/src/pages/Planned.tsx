import { Database, Network, SquareTerminal, Wrench } from "lucide-react";
import { Card, Empty, PageHeader } from "@/components/ui";
import type { Page } from "@/lib/store";

const INFO: Partial<Record<Page, { title: string; icon: React.ReactNode; phase: string; scope: string[]; cli?: string }>> = {
  databases: {
    title: "Databases",
    icon: <Database />,
    phase: "Phase 4",
    scope: ["Connexions MySQL, MariaDB, PostgreSQL, SQLite", "Lecture seule par défaut hors local", "Éditeur SQL, export CSV/JSON, dump et restauration", "Mots de passe dans le Gestionnaire d'identifiants Windows"],
  },
  api: {
    title: "API Client",
    icon: <Network />,
    phase: "Phase 4",
    scope: ["Requêtes GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS", "Collections, historique, variables d'environnement", "Import/export cURL, secrets masqués", "Préparation de requêtes depuis le Route Explorer Symfony"],
  },
  terminal: {
    title: "Terminal",
    icon: <SquareTerminal />,
    phase: "Phase 3",
    scope: ["Terminal interactif xterm.js sur ConPTY", "CMD, PowerShell, PowerShell 7, WSL, shell Docker", "Onglets, split, répertoire du projet automatique"],
    cli: "En attendant : bouton « Terminal » d'un projet (Windows Terminal dans le bon dossier et le bon environnement).",
  },
  devtools: {
    title: "Dev Tools",
    icon: <Wrench />,
    phase: "Phase 4",
    scope: ["JSON/YAML/XML/SQL, Base64, URL, JWT (sans vérification de signature)", "UUID, hash, mots de passe, regex, timestamps, diff", "100 % hors ligne : aucune donnée envoyée à un service externe"],
  },
};

/** Section prévue dans la roadmap, affichée honnêtement (aucune donnée simulée). */
export function PlannedPage({ page }: { page: Page }) {
  const i = INFO[page];
  if (!i) return null;
  return (
    <div>
      <PageHeader title={i.title} icon={i.icon} />
      <div className="px-6">
        <Card>
          <Empty
            icon={i.icon}
            title={`${i.title} — prévu en ${i.phase}`}
            description={
              <div className="space-y-3">
                <p>Ce module n'est pas encore disponible dans cette version. Aucune fonctionnalité n'est simulée.</p>
                <ul className="mx-auto max-w-sm list-disc space-y-0.5 pl-5 text-left">
                  {i.scope.map((s) => <li key={s}>{s}</li>)}
                </ul>
                {i.cli && <p>{i.cli}</p>}
              </div>
            }
          />
        </Card>
      </div>
    </div>
  );
}
