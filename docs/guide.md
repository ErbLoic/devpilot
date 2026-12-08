# Guide DevPilot

## Installation
1. Lancez l'installateur `DevPilot_x.y.z_x64-setup.exe` (installation utilisateur, sans droits administrateur).
2. Optionnel : ajoutez `%LOCALAPPDATA%\Programs\DevPilot\bin` au PATH pour utiliser `devpilot` dans PowerShell.
3. Mode portable : placez un fichier vide `devpilot.portable` à côté de `DevPilot.exe`. Les données iront alors dans `data\`.

DevPilot détecte Docker, PHP, Node.js et WSL, mais ne les installe jamais.

## Données
- Configuration : `%APPDATA%\DevPilot\config` (workflows TOML).
- Données : `%LOCALAPPDATA%\DevPilot\data` (`devpilot.db`, `logs\`, `backups\`).
- `DEVPILOT_HOME` force un dossier unique (tests, environnements isolés).
- Sauvegarde : `devpilot backup`.

## L'interface en bref
- **Projet actif** : choisissez-le en haut du menu de gauche. La barre du haut affiche alors ses raccourcis (éditeur, terminal, site, Start/Stop) ; Git, Symfony et le terminal s'y rapportent.
- **Vue d'ensemble** : le projet actif et votre journée en tête, puis l'état du poste (conteneurs, processeur, mémoire, disque), ce qui demande votre attention et les dernières commandes lancées.
- **Fiche projet** : une seule action principale (Start, ou Restart/Stop s'il tourne) ; le reste (simulation, export TOML, duplication, archivage, suppression) est dans le menu « ⋯ ».
- **Ctrl+K** ouvre la palette de commandes ; **Ctrl+1…9** change de page ; **Ctrl+,** ouvre les paramètres.
- Le bouton en haut du menu le réduit aux icônes (préférence mémorisée) ; le soleil/la lune en bas bascule le thème clair/sombre.
- **Git** s'ouvre sur les modifications du projet actif : fichiers indexés et non indexés séparés, clic sur un fichier pour son diff, commit avec Ctrl+Entrée. « Tous les dépôts » résume chaque projet ; un clic en fait le projet actif.
- **Bases de données** : connexions à gauche (types repérés par couleur, cadenas = lecture seule, « distant » en orange), puis les tables (filtrables), puis l'éditeur SQL et les données.
- **Client API** : collections et historique à gauche ; en haut méthode + URL + Envoyer, au milieu Params/Headers/Body/Auth, en bas la réponse. Le menu « ⋯ » regroupe import/export et l'import cURL.
- **Outils** : utilitaires classés par catégorie (formats, encodage, générateurs, texte et dates, référence, snippets).
- **Docker** : quatre tuiles résument conteneurs, images, volumes et espace récupérable (un clic ouvre l'onglet). Les conteneurs sont groupés par projet ; « Afficher les arrêtés » montre aussi ceux à l'arrêt. « Libérer de l'espace » : activez ce que vous voulez nettoyer, l'espace gagné est estimé avant confirmation ; les volumes ne sont jamais touchés.
- **Symfony** : la console liste les commandes par espace de noms (double-clic pour exécuter) et propose des raccourcis par thème ; un triangle orange signale celles qui modifient la base. Les routes se filtrent par méthode ; Doctrine indique les migrations en attente.
- **Ma journée** : les étapes du démarrage s'activent par interrupteur, dans l'ordre où elles s'exécutent ; « Simuler » montre ce qui serait fait sans rien lancer.
- **Système** et **Journaux** : jauges avec historique récent ; le journal se filtre par niveau (erreurs, alertes, étapes, sortie) et par source, et se met en pause.
- **Paramètres** : sections accessibles depuis la colonne de gauche (apparence, intégration Windows, comptes Git, notifications, IDE, données).
- **Terminal** : un onglet par session, comme dans Windows Terminal ; choisissez le shell du prochain onglet dans la barre (PowerShell, CMD, WSL, conteneur Docker).

## Windows et WSL
Chaque projet choisit son environnement : `environment = "windows"` ou `"wsl"` avec `distribution = "Ubuntu"`. Les composants peuvent s'exécuter ailleurs : `symfony.execution`/`frontend.execution` = `project`, `windows`, `wsl` ou `docker`.

- Les commandes WSL passent par `wsl.exe --distribution X --cd <dir> --exec` (arguments structurés, aucune concaténation shell).
- Les chemins `C:\…` sont convertis en `/mnt/c/…`, et les chemins Linux en `\\wsl.localhost\<distro>\…`.
- Seule la distribution du projet est sollicitée. `wsl --shutdown` n'est jamais exécuté.
- Les outils (php, git, node…) sont recherchés dans l'environnement réellement sélectionné.

## Démarrage d'un projet, étape par étape
Le démarrage suit cet ordre : Docker Compose, commandes de préparation (`[[commands.start]]` sans `background`), serveur Symfony (`use_symfony_server`), processus longs (workers, front, commandes `background = true`), puis health checks.

- **Une étape en échec arrête les suivantes**, marquées « non lancée ». Pour qu'une commande n'arrête pas le démarrage, ajoutez `continue_on_error = true`.
- Pour chaque étape, DevPilot conserve la durée et la fin de la sortie (secrets masqués). En cas d'échec, il affiche la cause probable et propose des corrections : installer l'outil manquant, relancer, ignorer l'étape, `composer update --lock`, arrêter un serveur Symfony déjà lancé, démarrer Docker Desktop.
- Les corrections exécutables forment une liste fermée : aucune commande libre n'est lancée.
- En CLI, ignorer une étape : `devpilot project start --skip "composer audit"`.
- **Serveur Symfony sur votre PC** (projet Windows) : `symfony server:start` s'ouvre dans sa propre console, titrée « Symfony - <projet> ». Vous y voyez les requêtes et les erreurs, et il continue de tourner même si DevPilot est fermé. S'il tourne déjà, aucune nouvelle console n'est ouverte. Stop ferme cette console. Le projet apparaît « démarré » tant que son serveur tourne, même s'il a été lancé hors de DevPilot (`symfony server:start` dans votre propre terminal) ou si DevPilot a été redémarré entre-temps. Pour revenir au mode discret (`symfony server:start -d`), décochez « L'ouvrir dans sa propre console Windows » dans les réglages du projet (`server_console = false` dans `[symfony]`). En WSL, le serveur reste toujours en mode discret.

```toml
[[commands.start]]
name = "composer install"
program = "composer"
args = ["install"]
approved = true

[[commands.start]]
name = "composer audit"
program = "composer"
args = ["audit"]
approved = true
```

## Docker
DevPilot utilise la CLI `docker` de l'environnement du projet. Il respecte ainsi les contextes, l'authentification aux registres et l'intégration WSL de Docker Desktop.

Garde-fous :
- `down` n'utilise jamais `-v`.
- Le nettoyage est simulé avant toute action et exclut toujours les volumes.
- Supprimer un volume exige de retaper son nom.

## Symfony
Les commandes disponibles sont lues via `bin/console list`. Les commandes destructives (`doctrine:migrations:migrate`, `schema:update --force`, `fixtures:load`, `database:drop`) exigent une confirmation. `composer update` et les scripts Composer aussi.

## GitLab
`devpilot gitlab auth login --url <instance>` : le token est lu sur stdin ou saisi, vérifié, puis stocké dans le Gestionnaire d'identifiants Windows. Scope minimal : `read_api`, ou `api` pour les actions. Les certificats d'entreprise du magasin Windows sont reconnus et la vérification TLS n'est jamais désactivée. Le proxy est lu depuis `HTTPS_PROXY`.

Les fusions, les relances de jobs de déploiement et les jobs manuels exigent une confirmation renforcée. GitLab applique ensuite ses propres règles (approbations, protections de branches).

## GitHub
`devpilot github auth login` (hôte `github.com` par défaut, ou GitHub Enterprise). Le token est lu sur stdin ou saisi, puis stocké dans le Gestionnaire d'identifiants Windows. Préférez un token fine-grained limité à vos dépôts, avec ces permissions : Contents (lecture), Pull requests, Issues, Actions, Metadata.

La forge d'un projet est déduite de son remote `origin` : un dépôt `github.com` utilise GitHub, sinon GitLab.

```powershell
devpilot github pr list --review
devpilot github pr create --draft
devpilot github runs watch
devpilot github issues start 12 --kind fix
```

## Bases de données
`devpilot db add --name hub --kind mysql --port 3306 --database hub --user app --password-stdin`, puis `devpilot db query hub "SELECT …"`. Les connexions non locales sont en lecture seule par défaut, et ce mode est aussi appliqué côté serveur (`SET SESSION TRANSACTION READ ONLY`). `devpilot db suggest` liste les bases MySQL/PostgreSQL lancées dans Docker.

## Client API et terminal
- **Client API** : les variables `{{nom}}` dont le nom contient token, secret, password ou key sont stockées dans le Gestionnaire d'identifiants Windows. L'export (cURL, collections) masque les secrets par défaut.
- **Terminal** : Ctrl+Maj+C et Ctrl+Maj+V pour copier et coller ; Ctrl+C interrompt la commande en cours.

## Ma journée et automatisations
La page **Ma journée** lance d'un clic les étapes cochées (outils, Docker Desktop, état Git, projets, éditeur, sites locaux) et les arrête le soir. Le lien « Voir ce qui sera fait » simule sans rien lancer.

Les automatisations personnalisées (section repliée en bas de la page) sont des fichiers `*.toml` dans le dossier `workflows` de la configuration :

```toml
name = "morning"
[[step]]
id = "docker"
type = "action"            # command | http | tcp | wait | notify | open_url | open_path | action
action = "docker.ensure"
params = { allow_start = "true" }

[[step]]
id = "api"
type = "http"
url = "http://localhost:8000"
retries = 3
parallel = true            # n'attend pas l'étape précédente
continue_on_error = true
if = "step:docker:ok"
```

`devpilot workflow actions` liste les actions métier. Toujours tester avec `--dry-run`.

## CLI : codes de sortie
| Code | Sens |
|---|---|
| 0 | succès |
| 1 | erreur générale / Doctor en erreur |
| 2 | configuration invalide |
| 3 | projet introuvable |
| 4 | outil, Docker ou WSL indisponible |
| 5 | commande en échec |
| 6 | délai dépassé |
| 7 | confirmation requise / action refusée |
| 8 | réseau / GitLab |
| 130 | annulé (Ctrl+C) |

Avec `--json`, stdout ne contient que le résultat ; les journaux vont sur stderr.

Autocomplétion PowerShell :

```powershell
devpilot completions powershell | Out-String | Invoke-Expression
```

## Tests
```powershell
cargo test --workspace           # tests Rust
cd apps/desktop; npm test        # tests frontend (Vitest)
```

## Dépannage
- **« Docker indisponible »** : démarrez Docker Desktop (`devpilot docker start-desktop`).
- **Commande WSL introuvable** : vérifiez qu'elle est installée dans la distribution (`wsl -d Ubuntu -- which php`).
- **401 GitLab** : token expiré, refaites `devpilot gitlab auth login`.
- **Journaux détaillés** : `$env:DEVPILOT_LOG="debug"`.

## Sécurité
- Aucune API d'exécution arbitraire n'est exposée au frontend.
- Seules les commandes personnalisées marquées `approved = true` s'exécutent.
- Les scripts d'un dépôt inconnu ne sont jamais lancés.
- Les secrets ne sont jamais écrits dans SQLite, dans les TOML ou dans les logs.
