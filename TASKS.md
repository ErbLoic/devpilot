# TASKS — DevPilot

Légende : ✅ fait et testé · 🟡 fait, validation manuelle restante · ⏳ à faire

## Phase 1 — Fondations
- ✅ Cargo workspace modulaire (11 crates + app Tauri)
- ✅ `devpilot-core` : erreurs métier avec codes de sortie et pistes, environnements, événements
- ✅ `devpilot-executor` : `CommandExecutor`, `WindowsExecutor` (exe, .bat/.cmd, .ps1 sans contournement de politique), `WslExecutor` (`wsl.exe -d --cd --exec`), timeouts, annulation, kill d'arbre, chemins Unicode/espaces, conversion Windows ↔ WSL
- ✅ `ProcessManager` (processus longs, logs en anneau, arrêt propre puis forcé)
- ✅ Stockage SQLite WAL + migrations versionnées, accès simultané GUI/CLI testé
- ✅ Configuration TOML versionnée (`schema_version = 1`) + validation
- ✅ Secrets via le Gestionnaire d'identifiants Windows, masquage dans historique et logs
- ✅ CLI Clap (options globales `--json --verbose --quiet --dry-run --yes --no-color --timeout --project`, autocomplétion)
- ✅ Application Tauri 2 : navigation, thème sombre/clair/système, accent, palette Ctrl+K, zone de notification
- 🟡 Design system : composants maison style shadcn/ui (pas le générateur shadcn)

## Phase 2 — MVP opérationnel
- ✅ Gestion des projets : ajout avec détection, édition TOML, duplication, archivage, import/export, suppression (sans jamais toucher aux fichiers)
- ✅ Détection : composer.json/lock, symfony.lock, package.json + lockfiles, Compose (services, ports), .env (noms seuls), Makefile, bin/console, outils qualité, .gitlab-ci.yml
- ✅ Docker : statut, contextes, conteneurs (actions, logs, inspect), images, volumes (suppression avec saisie du nom), réseaux, nettoyage simulé puis confirmé (jamais de volumes)
- ✅ Docker Compose : up/down/start/stop/restart/build/pull/ps/config/logs/exec, profils, multi-fichiers, dépendances
- ✅ Start/Stop/Restart projet (Compose, symfony server, workers Messenger, front, commandes approuvées, health checks)
- ✅ Workday (profils, simulation, sessions, résumé)
- ✅ Logs temps réel (liste virtualisée, regex, filtres, pause, export, limite 20 000 lignes)
- ✅ Project Doctor (OK / Warning / Error / N.A., cause, solution, corrections sûres sur demande)
- ✅ Dashboard alimenté par des données réelles
- 🟡 Validation sur un vrai projet Symfony + Docker démarré (Docker était arrêté pendant les tests)
- 🟡 Projet WSL de bout en bout (WSL détecté ; exécution dans une distribution non testée automatiquement)

## Fait en avance (demandé : GitLab tôt)
- ✅ Client GitLab v4 : comptes multi-instances, MR (liste, détail, création, approbation, fusion confirmée, Draft/Ready), pipelines (graphe des stages, logs, relance, annulation, jobs manuels avec confirmation renforcée pour les déploiements), tickets, Start Issue, CI Lint, registry, rapport quotidien
- ✅ Symfony Manager : console (commandes réelles), Route Explorer, Doctrine, Composer, PHP, qualité/tests
- ✅ Moteur de workflows TOML (séquentiel/parallèle, dépendances, conditions, retries, timeouts, simulation) + éditeur avec réordonnancement
- ✅ System : ressources, ports Windows + WSL, processus protégés
- 🟡 Intégration GitLab testée uniquement par tests unitaires (aucun token fourni)

## GitHub (ajouté)
- ✅ Client GitHub REST (github.com + Enterprise) : Pull Requests (revues demandées, les miennes, création, approbation, fusion confirmée), GitHub Actions (exécutions, jobs, étapes, logs, relance, annulation), tickets, Start Issue
- ✅ Détection automatique de la forge du projet (remote `origin`) : la page Git bascule entre GitHub et GitLab
- ✅ CLI `devpilot github …`, comptes dans les paramètres (token dans le Gestionnaire d'identifiants)
- 🟡 Non testé contre l'API réelle : nécessite votre token (`devpilot github auth login`)

## GitHub / GitLab — compléments
- ✅ Notifications en arrière-plan (revues demandées, tickets assignés, pipelines/Actions de la branche courante), dédupliquées, notifications Windows, intervalle ≥ 2 min, réglables
- ✅ Rapport quotidien enrichi avec GitHub (PR ouvertes/fusionnées/relues, tickets fermés) — testé sur le compte réel
- ✅ Détail PR/MR : fichiers, diff unifié ou côte à côte, discussions (résolues/non résolues), approbations, commentaire, fusion confirmée
- ✅ Vue CI en lecture seule : stages, jobs, `needs`, includes, variables référencées (noms), GitLab CI Lint ; workflows GitHub Actions
- ✅ Container Registry GitLab (images, tags, commande `docker pull` à copier) — CLI `devpilot gitlab registry`
- ✅ Kanban des tickets par labels (labels « scoped » GitLab privilégiés), lecture seule
- ✅ CLI `devpilot ci [--lint]`, `devpilot notifications --poll`
- 🟡 Fermeture de ticket GitHub refusée (403) avec le token actuel — à revérifier après régénération du token
- ⏳ Registry GitHub (Packages) : nécessite un token classique `read:packages`, non pris en charge
- ⏳ Déplacement des cartes Kanban (modification des labels) : volontairement non implémenté

## Validation sur un projet réel (hub-perso, Symfony 7.4 + Docker)
- ✅ Détection (service `app`, MySQL, port 8080, transports Messenger lus depuis messenger.yaml, phpunit.dist.xml)
- ✅ Start (Compose up, MySQL healthy, http://localhost:8080 → 200), Doctor 0 erreur, routes, migrations, PHP du conteneur, PHPUnit, Stop
- ✅ Bug corrigé : Docker Desktop lancé par DevPilot bloquait la console (flux hérités)

## Restant
- ⏳ Phase 3 : terminal intégré (xterm.js + ConPTY), diff côte à côte, notifications Windows natives pour les pipelines, Kanban
- ⏳ Phase 4 : Database Manager, API Client, Dev Tools (pages affichées comme « prévues », sans fonction simulée)
- ⏳ Phase 5 : installateur signé, version portable packagée, raccourcis globaux, démarrage auto, tests E2E, accessibilité
- ⏳ Surveillance des fichiers (`notify`) et intégration Bollard : volontairement non utilisés pour l'instant (la CLI Docker couvre les contextes et WSL)

## Limites connues
- Un processus long lancé depuis la CLI meurt avec elle : utilisez `--attach` ou la GUI.
- L'arrêt d'un processus démarré par une autre instance passe par son PID enregistré (risque théorique de réutilisation de PID).
- Les URL d'instance GitLab sont supposées en HTTPS à partir des remotes SSH.
