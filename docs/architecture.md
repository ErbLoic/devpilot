# DevPilot — architecture (pour les agents IA et les contributeurs)

Carte du code à jour, flux principaux et recettes. Les règles impératives (sécurité, conventions de commit) sont dans `CLAUDE.md` ; ce document explique **où** et **comment**.

## 1. Vue d'ensemble

```
CLI (devpilot-cli, clap) ─┐
                          ├──► devpilot-engine (façade métier) ──► crates spécialisés ──► processus (git, docker, composer…)
GUI React ──invoke──► Tauri (commands.rs) ─┘                         config · storage · security · executor · docker · symfony · git · workflow · monitor
```

- **Une seule logique métier**, dans `devpilot-engine`. La CLI et les commandes Tauri ne font que convertir les arguments et mettre en forme le résultat.
- **État local** : dossier `DEVPILOT_HOME` (base SQLite, configurations de projet, workflows). Les secrets sont dans le Gestionnaire d'identifiants Windows (`SecretStore`), jamais dans ce dossier.
- **Événements** : le moteur émet des `Event` (étapes, sorties) vers un *sink* ; la GUI les reçoit sur le canal Tauri `devpilot://event`.

## 2. Crates

| Crate | Rôle | Points d'entrée utiles |
|---|---|---|
| `devpilot-core` | `DevPilotError` (`thiserror`), `ErrorReport` envoyé à la GUI, événements | `error.rs` |
| `devpilot-executor` | Exécution Windows / WSL / Docker, `CommandSpec`, annulation, processus longs | `executor_for(env)`, `CommandSpec::new(..).args(..).cwd(..)` |
| `devpilot-config` | `ProjectConfig` (TOML ↔ structure), détection d'un dossier | `project.rs`, `detect.rs` |
| `devpilot-storage` | SQLite (migrations par `user_version`), historique, processus suivis | `lib.rs` |
| `devpilot-security` | `SecretStore`, `redact`, `Risk` + `require_confirmation` | `lib.rs` |
| `devpilot-docker` / `-symfony` / `-git` | Clients spécialisés (CLI docker, bin/console, git local, API GitLab/GitHub) | `git/src/local.rs`, `git/src/gitlab.rs`, `git/src/github.rs` |
| `devpilot-workflow` | Workflows TOML, attentes HTTP/TCP | `wait_http`, `check_tcp` |
| `devpilot-engine` | Façade : un module par domaine | voir §3 |
| `devpilot-cli` | Sous-commandes : `main.rs` (définitions clap), `commands.rs` (exécution, affichage) | `print_lifecycle` |
| `apps/desktop/src-tauri` | ~110 commandes Tauri, tray, raccourci global, terminal ConPTY | `commands.rs` (+ liste `generate_handler!` en bas du fichier) |

## 3. Modules du moteur (`crates/devpilot-engine/src`)

- `projects.rs` : ajout, scan, mise à jour, archivage des projets.
- `lifecycle.rs` : **démarrage et arrêt d'un projet**, voir §4.
- `workday.rs` : « Ma journée » (profils, démarrage groupé).
- `doctor.rs` : diagnostic d'un projet.
- `gitlab.rs`, `github.rs`, `ci.rs`, `notify.rs`, `report.rs` : forges, CI, notifications, rapport du jour.
- `db.rs` : bases MySQL/PostgreSQL/SQLite/SQL Server (lecture seule hors local).
- `http.rs` : client API de la GUI. `ide.rs` : ouverture d'éditeur. `status.rs` : vue d'ensemble.

## 4. Démarrage d'un projet (`lifecycle.rs`)

Ordre (`start_project`) :
1. Docker Compose (`[docker]`).
2. Commandes de préparation : `[[commands.start]]` **sans** `background`, dans l'ordre.
3. Serveur Symfony (`[symfony] use_symfony_server`), voir `symfony_server.rs` : sous Windows et avec `server_console` (vrai par défaut), il s'ouvre dans sa propre console via `executor::spawn_in_console` (`CreateProcessW` direct : aucune poignée héritée, hors du job de DevPilot si possible). Sinon `server:start -d`. L'arrêt (`symfony_server_stop`, aussi utilisé par la correction `symfony_server_stop`) tente `server:stop`, qui sous Windows n'arrête pas un serveur au premier plan. Il retrouve donc le PID qui écoute sur le port, remonte ses parents (`monitor::process_chain`) et ferme l'arbre, uniquement si ce sont des processus `symfony*` ou une console `cmd.exe … server:start`. L'état « démarré » (`running_projects`) tient compte de ces serveurs, qui vivent hors de DevPilot : `symfony_server::running_servers` lit les fichiers PID de la Symfony CLI (`%APPDATA%symfony-cliar*.pid`, ou `~.symfony5ar`). Il garde ceux dont le processus vit encore sous un nom `symfony*` et les rapproche du dossier du projet (`same_dir`). Aucune commande n'est lancée.
4. Processus longs : workers Messenger, front, commandes `background = true`.
5. Health checks (avertissements seulement).

Règles :
- Une étape en `error` met `Rep.blocked` à vrai : les suivantes sont poussées en `skipped` (« non lancée : une étape précédente a échoué »). `continue_on_error = true` transforme l'échec en `warning`, non bloquant.
- `StartOptions.skip` ignore des étapes par leur nom (GUI : bouton « Ignorer cette étape » ; CLI : `--skip`).
- Chaque `StepLog` porte `output` (40 dernières lignes, **redactées**), `duration_ms`, `hint` et `fixes`.
- `diagnose(step, program, text, skippable)` (fonction pure, testée) reconnaît les échecs courants et propose des `QuickFix` : `retry`, `skip`, `open_url` (page d'installation), `run` (correction connue).
- `Engine::run_quick_fix` exécute **uniquement** une liste fermée (`symfony_server_stop`, `composer_update_lock` avec confirmation, `docker_start_desktop`). Pour ajouter une correction : un `match` ici, une règle dans `diagnose`, un test.
- Le formulaire de la GUI reproduit cet ordre dans `startPlan()` (`components/ProjectForm.tsx`) : garder les deux alignés.

## 5. Git dans la GUI

- `git_query` (lecture : `graph`, `show`, `operation`…) et `git_action` (écriture) dans `commands.rs`, par **liste fermée** d'actions.
- `merge` / `rebase` / `cherry-pick` passent par `Git::integrate` (confirmation `Sensitive`). En cas de conflit, `operation_in_progress` le détecte et `finish_operation("abort"|"continue")` le termine.
- La page `pages/GitGraph.tsx` calcule le placement (`layoutGraph`, testé) et propose un panneau d'actions au clic sur un commit, ainsi que le glisser-déposer d'une branche.

## 6. Frontend (`apps/desktop/src`)

- `lib/api.ts` : `call<T>(commande, args)` = `invoke` Tauri. Les erreurs arrivent en `ApiError` ; `needsConfirmation` signale une action à confirmer.
- `lib/actions.tsx` : `runAction(fn)` exécute, demande la confirmation si le moteur l'exige puis relance avec `confirmed = true`, et affiche un toast. **Toujours passer par lui pour une action.**
- `lib/store.ts` (zustand) : page courante, projet actif, menu réduit (`sidebarCollapsed`, mémorisé dans `localStorage`). Données serveur via react-query (`queryKey` par domaine : `["projects"]`, `["overview"]`, `["graph", slug, …]`).
- Coquille : `Sidebar` (logo, **sélecteur du projet actif**, navigation, état Docker/WSL, thème, paramètres ; réductible aux icônes), `Topbar` (recherche Ctrl+K, raccourcis et Start/Stop du projet actif, notifications en panneau déroulant), `CommandPalette`.
- Système de design : jetons HSL dans `index.css` (surfaces `background` < `sidebar` < `card` < `elevated`, états `success`/`warning`/`danger`/`info`, accent réglable) et ombres/animations dans `tailwind.config.js`. Ne pas coder de couleur en dur : utiliser ces jetons.
- Composants communs (`components/ui`) : `Button` (variantes `default`, `secondary`, `ghost`, `outline`, `subtle`, `danger`), `Card`/`CardHeader`, `Dialog`, `PageHeader`, `Tabs`, `Empty`, `ErrorBox`, `Badge`/`StatusBadge`/`Dot`, `MoreMenu` (« ⋯ »), `Popover`/`MenuItem`/`useDismiss` (éléments flottants), `Avatar` (pastille de projet), `Meter` (jauge), `Kbd`, `Switch` (interrupteur, à préférer aux cases à cocher ; le libellé visible se place à côté, la prop `label` sert à l'accessibilité), `Segmented` (choix exclusif compact : filtres, vues), `Sparkline` (mini-courbe 0–100). Autres composants : `PathInput` (bouton Parcourir, plugin `dialog`), `ProjectForm` (réglages d'un projet sans TOML), `Reports` (`LifecycleView` façon CI, `WorkflowView`).
- Deux gabarits de page : **page à en-tête** (`PageHeader` + contenu, ex. Vue d'ensemble, Docker) et **page outil pleine hauteur** (`flex h-[calc(100vh-3rem)]` : panneau latéral `bg-sidebar/40` qui porte le `h1`, puis la zone de travail ; ex. Projets, Bases de données, Client API, Outils). Le `h1` reste le titre de la page (repère des tests E2E).
- `tauriRuntime` : vrai seulement dans l'application de bureau (à utiliser pour `listen`, le terminal, le plugin `dialog`). `inTauri` : des données sont disponibles (bureau **ou** mode démo).
- **Mode démo** (travail sur l'interface sans le moteur) : `npm run dev` puis `http://localhost:1420/?demo`. `call()` est alors servi par `lib/demo.ts` (données fictives, commandes non simulées → `ApiError` explicite). Actif uniquement si `import.meta.env.DEV` : absent du build de production. Ajouter une commande dans `handlers` pour qu'une page s'affiche en démo. `demoEvents()` remplit le journal au chargement.

## 7. Recettes

**Ajouter une action utilisable depuis la GUI et la CLI**
1. Moteur : méthode sur `Engine` dans le module du domaine. Confirmation avec `require_confirmation(Risk::…, confirmed, "…")` si l'action modifie quelque chose d'important. Sorties renvoyées passées par `devpilot_security::redact`.
2. Test Rust dans le même fichier (`crate::test_engine()` fournit un moteur isolé dans un dossier temporaire ; les tests Git créent un vrai dépôt temporaire).
3. CLI : variante clap dans `main.rs`, branche dans `commands.rs`.
4. Tauri : `#[tauri::command]` dans `commands.rs`, **puis l'ajouter à `generate_handler!`** en bas du fichier.
5. GUI : `runAction(() => call("ma_commande", { … }))`, type dans `lib/types.ts`, test Vitest si la logique n'est pas triviale.
6. Docs : `docs/guide.md`, `TASKS.md`, et ce fichier si l'architecture change.

**Ajouter un champ de configuration de projet**
`devpilot-config/src/project.rs` (avec `#[serde(default)]` pour rester compatible avec les fichiers existants) → usage dans le moteur → champ dans `ProjectForm.tsx` → type dans `lib/types.ts`. Le test `json_roundtrip_keeps_commands` vérifie le passage JSON ↔ TOML.

## 8. Tests

- Rust : `cargo test --workspace`. Les tests qui lancent `cmd` ne tournent que sous Windows (`if !cfg!(windows) { return; }`).
- Vitest (jsdom, Testing Library) : `npm test` dans `apps/desktop`. Pour les tests qui affichent des composants, ajouter `afterEach(cleanup)`.
- E2E : `npm run e2e:build && npm run e2e` (tauri-driver). Les sélecteurs reposent sur les libellés français du menu et les titres `h1`.

## 9. Pièges connus

- Sous Windows, les heredocs Bash complexes et `python -` sur stdin bloquent ou échouent : écrire un script dans le dossier temporaire puis l'exécuter.
- Le crate Tauri n'est pas dans `default-members` : `cargo clippy --workspace` ne le vérifie pas, utiliser `-p devpilot-desktop`.
- reqwest : le `Display` d'une erreur cache sa cause. Utiliser la chaîne `source()` (voir `error_chain` dans `git/src/gitlab.rs`).
- Un nom d'hôte court (`https://serveur`) doit être joint sans proxy, comme le fait Windows (`is_intranet_host`).
- `npx tauri dev` recompile et relance l'application à chaque modification Rust ; une modification TS est rechargée à chaud.
- `std::process::Command` hérite de toutes les poignées héritables : un processus qui survit à DevPilot (console, serveur) garderait ouvertes ses sorties, et un `devpilot … | tee` ne se terminerait jamais. Pour une console indépendante, utiliser `spawn_in_console`.
- `symfony server:stop` n'arrête pas, sous Windows, un serveur lancé au premier plan. Il affiche pourtant « Stopping ». Passer par `Engine::symfony_server_stop`.
- sysinfo ne lit pas les lignes de commande avec `refresh_processes` : utiliser `refresh_processes_specifics(…, ProcessRefreshKind::nothing().with_cmd(UpdateKind::Always))`.
