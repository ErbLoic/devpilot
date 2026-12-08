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

## Validation sur un projet réel (Symfony 7.4 + Docker)
- ✅ Détection (service `app`, MySQL, port 8080, transports Messenger lus depuis messenger.yaml, phpunit.dist.xml)
- ✅ Start (Compose up, MySQL healthy, http://localhost:8080 → 200), Doctor 0 erreur, routes, migrations, PHP du conteneur, PHPUnit, Stop
- ✅ Bug corrigé : Docker Desktop lancé par DevPilot bloquait la console (flux hérités)

## Phases 3 et 4 (ajoutées)
- ✅ Terminal intégré : ConPTY (portable-pty) + xterm.js ; CMD, PowerShell, PowerShell 7, WSL (distribution), shell Docker ; onglets, split, redimensionnement, copier-coller, dossier du projet, ouverture dans Windows Terminal ; sessions conservées en changeant de page — test ConPTY réel
- ✅ API Client : 7 méthodes, params, headers, body JSON/texte/form/multipart, Bearer/Basic/API Key, environnements et variables `{{x}}`, collections, favoris, historique, import/export cURL et Postman, secrets dans le coffre Windows et masqués à l'export — testé sur serveur local
- ✅ Dev Tools hors ligne : 22 outils (JSON/YAML/XML/SQL, Base64, URL, JWT sans vérification de signature, UUID, hash SHA, mots de passe, regex, timestamps, diff texte, couleurs, QR, lorem, CSV, .env, codes HTTP, cron, chmod, snippets)
- ✅ Database Manager : MySQL/MariaDB et PostgreSQL (sqlx), SQLite (rusqlite) ; mots de passe dans le coffre Windows ; détection des bases Docker ; bases, tables, colonnes, données paginées, éditeur SQL (une instruction, confirmation pour DROP/TRUNCATE/ALTER et DELETE/UPDATE sans WHERE), lecture seule par défaut hors local (appliquée aussi côté serveur), historique, export CSV/JSON, dump (mysqldump/pg_dump/SQLite) — testé sur SQLite et sur une MySQL Docker réelle
- ✅ Tests frontend Vitest (23) + tests Rust (82) en CI

## Restant
- ✅ SQL Server (tiberius) : authentification SQL ou Windows intégrée, TLS via le magasin Windows, certificat auto-signé accepté uniquement en local, lecture seule par transaction annulée
- ✅ Database : restauration de dump (SQLite copie ou script, MySQL `mysql`, PostgreSQL `psql` en une transaction), confirmation obligatoire, refus en lecture seule, GUI limitée au dossier de sauvegardes, CLI `devpilot db backups|restore`
- ✅ SQL Server : sauvegarde `BACKUP DATABASE … COPY_ONLY, CHECKSUM` côté serveur, liste depuis l’historique msdb, restauration `RESTORE … WITH REPLACE` (utilisateur unique le temps de l’opération), confirmation obligatoire — validé par `mssql_live` sur SQL Server 2022 (Docker)
- ✅ Phase 5 : installeurs NSIS + MSI et archive portable (`scripts/package.ps1 -Portable`), raccourci global configurable (Ctrl+Alt+D par défaut), démarrage automatique discret, instance unique, tests E2E du binaire CLI, noms accessibles des boutons icône
- ✅ Tests E2E de la GUI (tauri-driver + msedgedriver, `npm run e2e:build && npm run e2e`) : démarrage, navigation, palette Ctrl+K, explorateur SQLite, dump/restauration avec confirmation — données isolées, job CI dédié
- ✅ GitLab interne : nom d'hôte court joint sans proxy, suffixe `/api/v4` toléré dans l'URL, causes réseau et motif du 401 affichés — validé sur une instance locale
- ✅ Graphe Git : clic sur un commit (checkout, rebase sur…, merge dans…, cherry-pick), glisser-déposer d'une branche, bandeau de conflit (continuer / annuler), Fetch/Pull/Push — 🟡 à valider dans la GUI
- ✅ Démarrage étape par étape : arrêt au premier échec (`continue_on_error`), sortie et durée par étape, cause probable et corrections proposées (liste fermée), relance en ignorant une étape (GUI et `--skip`)
- ✅ Interface allégée : « Ma journée », menu en français, vue d'ensemble, Docker, bouton Parcourir
- ✅ Refonte visuelle (branche `ui/refonte`) : thème graphite clair/sombre, nouveaux composants communs, menu réductible avec sélecteur du projet actif, barre du haut contextuelle, vue d'ensemble « cockpit » (jauges, activité récente), fiche projet à action principale unique, palette Ctrl+K revue, mode démo navigateur (`?demo`) — 🟡 à valider dans la GUI Tauri et en E2E
- ✅ Refonte des pages outils : Git (onglet Modifications par défaut, fichiers indexés / non indexés, dépôts en liste cliquable), Bases de données (client SQL pleine hauteur, filtre des tables), Client API (disposition requête / réponse), Outils (catégories) — 🟡 à valider dans la GUI Tauri et en E2E
- ✅ Refonte des pages restantes : Ma journée (frise d'étapes à interrupteurs), Système (jauges CPU/RAM avec historique), Journaux (filtres par niveau et source), Docker (tuiles de synthèse, nettoyage en cartes), Symfony (commandes groupées, routes filtrables, actions Doctrine/Composer), Paramètres (sections, interrupteurs, aperçu des thèmes), Terminal (onglets façon Windows Terminal) — 🟡 à valider dans la GUI Tauri et en E2E
- ✅ Serveur Symfony dans sa propre console Windows (continue après la fermeture de DevPilot, fermé par Stop), réglage `symfony.server_console`
- ⏳ Signature de code des installeurs (en attente de SignPath Foundation)
- ⏳ Registry GitHub (Packages), déplacement des cartes Kanban
- ⏳ Surveillance des fichiers (`notify`) et Bollard : non utilisés (CLI Docker suffisante)

## Limites connues
- Un processus long lancé depuis la CLI meurt avec elle : utilisez `--attach` ou la GUI.
- L'arrêt d'un processus démarré par une autre instance passe par son PID enregistré (risque théorique de réutilisation de PID).
- Les URL d'instance GitLab sont supposées en HTTPS à partir des remotes SSH.
