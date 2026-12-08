# DevPilot — instructions pour Claude

Gestionnaire d'environnement de dev Windows en Rust : CLI `devpilot` + GUI Tauri 2 / React.

**À lire avant de coder : `docs/architecture.md`** (carte du code, flux GUI → Tauri → moteur, recettes pour ajouter une fonctionnalité, pièges connus).
Avancement : `TASKS.md`. Guide utilisateur : `docs/guide.md`. Spécification d'origine (historique, partiellement dépassée côté interface) : `context.md`.

## Architecture
- `crates/` (workspace Cargo) :
  - `devpilot-core` (types, erreurs `DevPilotError`), `executor` (processus, `spawn_detached`), `config` (TOML), `storage` (SQLite, migrations via `user_version`), `security` (`SecretStore` = Gestionnaire d'identifiants Windows, redaction, niveaux de risque), `docker`, `symfony`, `git` (local + GitLab + GitHub), `monitor`, `workflow`.
  - `devpilot-engine` : façade unique partagée par la CLI et la GUI (lifecycle, db, github, gitlab, ci, notify, report…). Toute logique métier va ici.
  - `devpilot-cli` : sous-commandes clap, fines, qui appellent l'engine.
- `apps/desktop/src-tauri` : commandes Tauri (`commands.rs`, à enregistrer dans `generate_handler!`), tray, terminal ConPTY. **Hors `default-members`** : le vérifier avec `-p devpilot-desktop`.
- `apps/desktop/src` : React 18 + TS strict, Tailwind, zustand, react-query. Pages dans `pages/`, composants communs dans `components/ui`, tests Vitest dans `src/__tests__`.

## Commandes
```powershell
cargo build --workspace
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy -p devpilot-desktop --all-targets -- -D warnings   # crate Tauri, hors default-members
cargo fmt --all
cd apps/desktop; npm test; npm run typecheck
cd apps/desktop; npx tauri dev        # GUI (définir DEVPILOT_HOME vers un dossier de test)
cd apps/desktop; npm run e2e:build; npm run e2e   # E2E GUI (tauri-driver + msedgedriver = version WebView2, DevPilot fermé)
```
Test SQL Server réel (ignoré par défaut) : `$env:DEVPILOT_MSSQL_TEST="host:port:pw"; cargo test -p devpilot-engine mssql_live -- --ignored`.

Avant chaque commit : tests Rust + Vitest verts, typecheck, clippy `-D warnings` (workspace **et** `devpilot-desktop`), `cargo fmt`.

## Règles de sécurité (non négociables)
- Secrets uniquement dans `SecretStore` : jamais en SQLite, TOML, logs ou historique (redaction obligatoire, y compris dans les sorties de commandes renvoyées à la GUI).
- Actions classées Safe/Normal/Sensitive/Destructive ; sensible ou destructif ⇒ confirmation explicite (`require_confirmation`, côté moteur).
- Aucune exécution arbitraire exposée au frontend : actions par liste fermée (ex. `git_action`, `project_quick_fix`). Les commandes de projet ne s'exécutent que si `approved = true`.
- TLS jamais désactivé ; `trust_server_certificate` autorisé seulement pour un hôte local.
- Bases distantes en lecture seule par défaut.
- Apps externes lancées détachées (stdio null) pour ne pas bloquer la console.
- Permissions Tauri minimales (`capabilities/default.json`) : n'ajouter que la permission précise nécessaire.

## Conventions
- Code, messages et libellés d'interface en français ; erreurs typées (`thiserror`), pas de `unwrap` hors tests.
- Interface : simple d'abord. Une action principale visible, le reste dans `MoreMenu` (« ⋯ ») ou en mode avancé ; pas de TOML brut dans les parcours courants (voir `ProjectForm`).
- Les libellés du menu et les titres de page servent aux tests E2E (`e2e/devpilot.e2e.mjs`) : les mettre à jour ensemble.
- Une feature principale = un commit, message type `feat(scope): …` / `fix` / `test` / `docs`.
- Auteur : `erbloic <erbloic@users.noreply.github.com>` (config git locale). **Pas de ligne `Co-Authored-By`.**
- Pousser sur `origin main` après chaque feature validée (demande de l'utilisateur) ; jamais de force-push.
- Édition de fichiers : préférer l'outil Edit. Pas de heredoc Bash complexe ni de `python -` sur stdin (blocages sous Windows) : écrire un script dans le dossier temporaire puis l'exécuter.
- Mettre à jour `TASKS.md`, `docs/guide.md` (utilisateur) et `docs/architecture.md` (agents) quand une fonctionnalité change.
