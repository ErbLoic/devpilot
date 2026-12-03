# DevPilot — instructions pour Claude

Gestionnaire d'environnement de dev Windows en Rust : CLI `devpilot` + GUI Tauri 2 / React.
Spécification complète : `context.md`. Avancement : `TASKS.md`. Guide utilisateur : `docs/guide.md`.

## Architecture
- `crates/` (workspace Cargo) :
  - `devpilot-core` (types, erreurs `DevPilotError`), `executor` (processus, `spawn_detached`), `config` (TOML), `storage` (SQLite, migrations via `user_version`), `security` (`SecretStore` = Gestionnaire d'identifiants Windows, redaction, niveaux de risque), `docker`, `symfony`, `git` (local + GitLab + GitHub), `monitor`, `workflow`.
  - `devpilot-engine` : façade unique partagée par la CLI et la GUI (db, github, gitlab, ci, notify, report…). Toute logique métier va ici.
  - `devpilot-cli` : sous-commandes clap, fines, qui appellent l'engine.
- `apps/desktop/src-tauri` : commandes Tauri (`commands.rs`), tray, terminal ConPTY.
- `apps/desktop/src` : React 18 + TS strict, Tailwind, zustand, react-query. Pages dans `pages/`, tests Vitest dans `src/__tests__`.

## Commandes
```powershell
cargo build --workspace
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cd apps/desktop; npm test; npm run typecheck
cd apps/desktop; npx tauri dev        # GUI (définir DEVPILOT_HOME vers un dossier de test)
cd apps/desktop; npm run e2e:build; npm run e2e   # E2E GUI (tauri-driver + msedgedriver = version WebView2, DevPilot fermé)
```
Test SQL Server réel (ignoré par défaut) : `$env:DEVPILOT_MSSQL_TEST="host:port:pw"; cargo test -p devpilot-engine mssql_live -- --ignored`.

Avant chaque commit : tests Rust + Vitest verts, clippy `-D warnings` propre.

## Règles de sécurité (non négociables)
- Secrets uniquement dans `SecretStore` : jamais en SQLite, TOML, logs ou historique (redaction obligatoire).
- Actions classées Safe/Normal/Sensitive/Destructive ; destructif ⇒ confirmation explicite (`require_confirmation`).
- Aucune exécution arbitraire exposée au frontend.
- TLS jamais désactivé ; `trust_server_certificate` autorisé seulement pour un hôte local.
- Bases distantes en lecture seule par défaut.
- Apps externes lancées détachées (stdio null) pour ne pas bloquer la console.

## Conventions
- Code et messages utilisateur en français ; erreurs typées (`thiserror`), pas de `unwrap` hors tests.
- Une feature principale = un commit, message type `feat(scope): …` / `fix` / `test` / `docs`.
- Auteur : `erbloic <erbloic@users.noreply.github.com>` (config git locale). **Pas de ligne `Co-Authored-By`.**
- Ne jamais pousser sans demande explicite.
- Édition de fichiers : préférer l'outil Edit ; éviter les heredocs Bash complexes (échecs de parsing sous Windows).
- Mettre à jour `TASKS.md` quand une tâche est terminée.
