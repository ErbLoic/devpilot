# DevPilot

DevPilot est un gestionnaire d'environnements de développement pour Windows, pensé pour Symfony, Docker, WSL2 et GitLab. Il est local-first : aucune télémétrie, aucun compte requis, secrets dans le Gestionnaire d'identifiants Windows.

- **DevPilot.exe** : application graphique (Tauri 2 + React).
- **devpilot-cli.exe** : interface en ligne de commande, avec la même logique métier.

## Démarrage rapide

```powershell
# Prérequis de développement : Rust stable, Node.js 20+, WebView2 (inclus dans Windows 11)
cargo test
cd apps/desktop; npm install; npx tauri dev     # application graphique
cargo run -p devpilot-cli -- status             # CLI
```

```powershell
devpilot project add C:\Dev\mon-projet          # détection automatique, validation avant enregistrement
devpilot project start mon-projet --attach
devpilot doctor -p mon-projet
devpilot workday start --dry-run
devpilot gitlab auth login --url https://gitlab.example.com
devpilot gitlab mr list --review
```

## Architecture

| Crate | Rôle |
|---|---|
| `devpilot-core` | Erreurs, codes de sortie, environnements, événements |
| `devpilot-executor` | Exécuteurs Windows/WSL, chemins, processus, détection WSL |
| `devpilot-config` | Schéma TOML des projets, chemins applicatifs, détection |
| `devpilot-storage` | SQLite (WAL, migrations) |
| `devpilot-security` | Secrets, masquage, niveaux de risque |
| `devpilot-docker` | Docker et Compose via la CLI Docker |
| `devpilot-symfony` | bin/console, Composer, PHP, scripts front |
| `devpilot-git` | Git local et client GitLab v4 |
| `devpilot-monitor` | CPU, RAM, disques, ports, processus |
| `devpilot-workflow` | Moteur de workflows déclaratifs |
| `devpilot-engine` | Façade unique utilisée par la CLI **et** la GUI |
| `devpilot-cli` | Binaire `devpilot-cli` |
| `apps/desktop` | Application Tauri 2 |

Plus de détails dans [docs/](docs/) et l'avancement dans [TASKS.md](TASKS.md).

## Distribution

`npx tauri build` (dans `apps/desktop`) produit les installateurs NSIS et MSI. Le script `scripts/package.ps1` copie la CLI à côté de l'application et crée un raccourci `devpilot.cmd` dans `bin\` : la commande `devpilot` est ajoutée au PATH sans conflit avec `DevPilot.exe`.

## Licence

MIT — voir [LICENSE](LICENSE).

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- Committers and reviewers: [erbloic](https://github.com/erbloic)
- Approvers: [erbloic](https://github.com/erbloic)

Only binaries built by the GitHub Actions workflow [`release.yml`](.github/workflows/release.yml) from this repository's source code are signed. Each signing request is manually approved.

### Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. Network access only happens towards services the user explicitly configures (GitLab/GitHub instances, databases, URLs tested in the API client). Credentials are stored in the Windows Credential Manager and never transmitted elsewhere.
