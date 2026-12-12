# Cadrage — serveur MCP pour les agents

Étape 11 de la feuille de route (`NOTES.md`). Cadrage écrit le 12/12/2026, **à valider** (cf.
« Questions à trancher » en fin de document). Il décrit ce que l'utilisateur voit et fait ;
les choix techniques sont à la fin.

## Le besoin

Un agent (Claude Code, Cursor, Codex…) qui travaille dans un dépôt appelle `git` lui-même. Il
le fait **sans les réglages de GitGR** :

- il commite avec la config git globale, pas avec le **profil** du dépôt (identité, signature) ;
- il pousse sans la **clé SSH** du profil ni le **compte** GitHub / GitLab rangé dans le
  trousseau — ou il échoue sur une phrase de passe qu'il ne peut pas saisir ;
- il ignore la **stratégie de pull**, l'**auto-stash** au changement de branche, le push après
  commit ;
- ce qu'il fait n'apparaît nulle part : pas de trace, pas d'« Annuler » dans GitGR.

Le serveur MCP donne à l'agent des outils Git qui **passent par GitGR** : mêmes préférences,
mêmes secrets (jamais montrés à l'agent), mêmes confirmations, et chaque action visible et
annulable dans l'app.

Hors champ (v1) : piloter l'interface de GitGR (ouvrir un onglet, montrer un diff à
l'utilisateur), créer une PR / MR, lire les exécutions de CI, résoudre un conflit à la place de
l'utilisateur (l'agent édite les fichiers lui-même, puis « marquer résolu »). Utile, mais
après ; cf. « Plus tard ».

## Comment ça marche, côté utilisateur

1. **Réglages › Agents** (nouvelle section) : case « Autoriser les agents (serveur MCP) »,
   **désactivée par défaut**. Dessous, la commande à donner à l'agent, avec « Copier » :

   ```
   claude mcp add gitgr -- "C:\Program Files\GitGR\GitGR.exe" mcp
   ```

   et le bloc JSON équivalent pour les autres clients (`"command": "…GitGR.exe", "args": ["mcp"]`).
2. L'agent lance `GitGR.exe mcp` (aucune fenêtre) : cette copie relaie les appels à **GitGR
   ouvert**, par le canal local. GitGR fermé : l'outil répond « GitGR n'est pas ouvert » (cf.
   question 1).
3. Premier appel sur un dépôt : GitGR demande **« Autoriser Claude Code sur GitGR ? »**
   (Autoriser / Refuser ; « Toujours pour ce dépôt » coché par défaut). Un dépôt jamais ouvert
   dans GitGR est accepté de la même façon : il entre dans les dépôts récents, sans onglet.
4. Chaque action de l'agent passe par la **file d'opérations** du dépôt, comme un clic : la
   pastille d'opération dit « Claude Code : push », l'onglet se rafraîchit, une notification
   discrète résume (« Claude Code a poussé main sur origin »), avec « Annuler » quand l'action
   s'annule.

## Niveaux d'accès

Réglé dans Réglages › Agents, par défaut **« Actions courantes »** ; modifiable par dépôt
(menu de l'onglet › Agents) :

| Niveau | Lecture | Actions courantes | Actions destructives |
|---|---|---|---|
| Lecture seule | oui | refusées | refusées |
| Actions courantes | oui | oui | confirmation dans GitGR |
| Tout | oui | oui | oui, sans confirmation |

- **Actions courantes** : stage / unstage, commit, fetch, pull, push (sans force), checkout /
  switch, créer une branche, stash / pop, merge, cherry-pick, tag léger ou annoté.
- **Actions destructives** : `reset --hard`, abandonner des modifications, supprimer une
  branche (locale ou distante), push forcé (`--force-with-lease` seulement, jamais `--force`),
  supprimer un stash, rebase, amend d'un commit déjà poussé.
- **Confirmation** : boîte de GitGR au premier plan (la fenêtre clignote dans la barre des
  tâches si elle n'a pas le focus) : « Claude Code veut supprimer la branche sujet-80 (non
  fusionnée, 3 commits). » [Refuser] [Autoriser]. L'agent attend la réponse ; sans réponse en
  2 min, refusé. Refus : l'outil renvoie `refused_by_user`, que l'agent peut lire.

## Outils

Noms en anglais (ceux que l'agent lit), descriptions en anglais. Chaque outil prend `repo` :
un chemin dans le dépôt (la racine est retrouvée, worktree compris).

### Lecture

| Outil | Ce qu'il renvoie |
|---|---|
| `status` | branche, suivi (↑ / ↓), opération en cours (merge, rebase…), fichiers indexés / non indexés / en conflit, stash le plus récent |
| `log` | commits (SHA, auteur, date, sujet, refs), filtres : branche, chemin, auteur, plage, nombre (100 par défaut, 500 au plus) |
| `show_commit` | détails d'un commit : message entier, parents, signature, fichiers, diff (tronqué au-delà d'une taille, avec le nombre de lignes coupées) |
| `diff` | modifications en cours (`unstaged` / `staged`) ou entre deux révisions, par fichier ou en entier |
| `branches` | locales et distantes, suivi, dernier commit, fusionnée ou non dans la branche courante |
| `stashes`, `tags`, `remotes` | listes |
| `blame` | lignes d'un fichier à une révision |
| `profile` | profil actif du dépôt : nom, e-mail, signature oui / non — jamais la clé, le token ni la phrase de passe |

### Écriture

| Outil | Ce que fait GitGR |
|---|---|
| `stage`, `unstage` | fichiers entiers (pas de lignes en v1) |
| `commit` | message, `amend` ; identité et signature du profil, hooks comme dans l'app ; `push: true` pousse ensuite (par défaut : le réglage « Push après le commit » du dépôt) |
| `fetch`, `pull`, `push` | clé SSH et compte du profil ; pull avec la stratégie du dépôt ; push avec `set_upstream` si la branche n'a pas de suivi |
| `checkout` | branche locale, distante (locale créée et suivie) ou commit ; auto-stash selon le réglage |
| `create_branch`, `create_tag` | depuis une révision |
| `stash`, `stash_pop` | message, fichiers inclus |
| `merge`, `cherry_pick` | s'arrête en conflit : l'outil renvoie la liste des fichiers en conflit |
| `mark_resolved` | stage de fichiers en conflit, une fois les marqueurs retirés par l'agent |
| `continue_operation`, `abort_operation` | merge, rebase, cherry-pick en cours |
| `undo` | annule la dernière action **de l'agent** sur ce dépôt (pile d'annulation de GitGR) |

### Destructives (selon le niveau)

`reset`, `discard`, `delete_branch`, `push` avec `force_with_lease`, `drop_stash`, `rebase`.

Chaque réponse d'écriture dit ce qui a été fait, avec la marque de l'app (« auto-stash
réappliqué », « signé avec la clé de Perso ») ; une erreur reprend le code de GitGR traduit en
anglais (`sign_failed`, `auth_failed`, `conflicts`, `detached_head`…) et une phrase.

## Ce que l'utilisateur voit

- **Pastille d'opération** : « Claude Code : pull » avec la marque de l'agent (icône robot),
  arrêtable comme les autres (« Annuler » d'une opération réseau).
- **Notification** après chaque écriture (pas pour la lecture), regroupée par lot : « Claude
  Code : 3 commits, push vers origin ». Réglable (Réglages › Notifications › Agents).
- **Journal de l'agent** : Réglages › Agents › « Activité », et palette « Activité des
  agents » : date, client (`clientInfo` de MCP), dépôt, outil, résumé, résultat (fait / refusé /
  erreur). 500 dernières entrées, gardées entre deux lancements. Une ligne d'écriture
  « Révéler » le commit ou la branche dans le graphe.
- **Annuler** (Ctrl+Z, modifiable ; bouton de la barre d'outils) annule aussi une action de
  l'agent ; son libellé dit « Annuler : commit de Claude Code ».
- **Bandeau** dans l'onglet tant qu'un agent agit sur ce dépôt : « Claude Code travaille dans ce
  dépôt » [Activité] [Couper l'accès] — couper retire l'autorisation du dépôt et arrête
  l'opération en cours.

## Cas limites

- **Plusieurs agents** sur un même dépôt : une seule file par dépôt, leurs actions s'enchaînent ;
  chacun a son nom dans le journal.
- **Agent et utilisateur en même temps** : même file ; un clic pendant une action de l'agent
  attend son tour (pastille « en attente »), comme deux opérations de l'utilisateur.
- **Worktree** : `repo` dans un worktree vise ce worktree (sa branche, ses modifications).
- **Submodule** : `repo` dans un submodule vise le submodule (un dépôt à part entière).
- **Phrase de passe absente de la mémoire** : GitGR la demande à l'utilisateur, comme pour un
  fetch lancé dans l'app ; l'outil attend (2 min, puis `passphrase_needed`).
- **Identité qui ne correspond pas au remote** (règle de profil) : la confirmation habituelle de
  GitGR s'affiche ; l'agent attend.
- **Sortie très longue** (diff, log) : tronquée avec un indicateur et le moyen d'avoir la suite
  (`offset`), pour ne pas saturer le contexte de l'agent.
- **Dépôt sur un disque réseau lent, opération longue** : réponses de progression MCP
  (`notifications/progress`) pour les opérations réseau.
- **GitGR fermé pendant un appel** : l'outil renvoie `app_closed` ; l'action en cours suit le
  sort qu'elle aurait eu pour l'utilisateur (git va au bout ou s'arrête comme à la fermeture).

## Clavier

- Boîte de confirmation : le focus est sur « Refuser » (le plus sûr) ; Tab puis Entrée pour
  « Autoriser » ; Échap = Refuser.
- Palette : « Activité des agents », « Couper l'accès des agents à ce dépôt ».
- Journal : liste à une tabulation (↑ ↓, Entrée = révéler, Maj+F10 = menu).

## Cas vides

- Agents désactivés : la section Réglages › Agents ne montre que la case et une phrase sur ce
  que ça permet ; l'outil répond `disabled` avec « Activez les agents dans GitGR ».
- Aucune activité : « Aucune action d'agent pour l'instant. »
- Aucun dépôt autorisé : la liste des dépôts autorisés dit « Chaque dépôt est autorisé au
  premier appel d'un agent. »

## Textes (FR plus longs que EN)

| Clé | FR | EN |
|---|---|---|
| `agents.title` | Agents | Agents |
| `agents.enable` | Autoriser les agents (serveur MCP) | Allow agents (MCP server) |
| `agents.enableHint` | Un agent (Claude Code…) fait commit, push, pull… avec les profils, clés et réglages de GitGR. | An agent (Claude Code…) commits, pushes, pulls… with GitGR's profiles, keys and settings. |
| `agents.allowRepo` | Autoriser {{agent}} sur {{repo}} ? | Allow {{agent}} on {{repo}}? |
| `agents.confirm` | {{agent}} veut {{action}}. | {{agent}} wants to {{action}}. |
| `agents.working` | {{agent}} travaille dans ce dépôt | {{agent}} is working in this repository |
| `agents.cutAccess` | Couper l'accès | Revoke access |
| `agents.levelRead` | Lecture seule | Read only |
| `agents.levelCommon` | Actions courantes | Common actions |
| `agents.levelAll` | Tout, sans confirmation | Everything, without confirmation |
| `agents.activity` | Activité des agents | Agent activity |

## Choix techniques (à confirmer au moment du code)

- **Transport** : stdio, le plus simple à déclarer dans tous les clients. `GitGR.exe mcp`
  (comme les modes askpass et credential, `main.rs`) ne fait que relayer : JSON-RPC sur stdio
  d'un côté, canal local de l'autre.
- **Canal** : celui de `channel.rs` ne sert qu'aux copies lancées par GitGR (jeton passé par
  `GITGR_SECRETS`). Pour une copie lancée par l'agent, il faut un point d'entrée qu'on trouve
  sans variable : **canal nommé par utilisateur** (Windows : named pipe
  `\\.\pipe\gitgr-<utilisateur>`, ACL de l'utilisateur ; macOS / Linux : socket Unix dans le
  dossier de config, droits `0600`). Pas de port TCP ouvert à d'autres comptes de la machine ;
  rien d'écrit dans un fichier ni dans une variable.
- **Où s'exécutent les outils** : la lecture directement en Rust (`worktree::status`,
  `history::log`, `diff`… existent) ; l'écriture **dans l'interface**, par un évènement Tauri
  vers le webview qui appelle la même action que le bouton (`useOps` : auto-stash, stratégie
  de pull, confirmation d'identité, pile d'annulation, pastille) puis renvoie le résultat. Pas
  de deuxième chemin pour les opérations : ce que fait l'agent est exactement ce que fait un clic.
- **Protocole** : MCP 2025-06-18, outils avec `inputSchema` / `outputSchema` et
  `structuredContent` ; pas de ressources ni de prompts en v1. SDK `rmcp` ou implémentation à la
  main (quelques méthodes : `initialize`, `tools/list`, `tools/call`, `notifications/progress`,
  annulation) : à décider au moment du code selon le poids de la dépendance.
- **Journal** : fichier JSON-lignes dans le dossier de config (`agents.log`, tourné à 500
  entrées) ; jamais d'argument sensible dedans (messages de commit oui, contenus de fichiers non).
- **Sécurité** : l'agent ne reçoit jamais un secret (phrases de passe, tokens) ; les chemins
  `repo` et les fichiers passent par `check_dir` / `check_relative` ; options libres refusées
  (pas d'argument git brut transmis tel quel) ; `--force` jamais, `--force-with-lease`
  seulement au niveau qui l'autorise.
- **Tests** : Rust (relais stdio ↔ canal, refus selon le niveau, troncature), Vitest (journal,
  libellés des confirmations), E2E simulés (réglages, confirmation, bandeau, journal),
  `e2e-app` (client MCP de test qui lance `GitGR.exe mcp`, commit signé avec le profil, push
  par la clé du profil, refus d'une suppression de branche, annulation).

## Plus tard

- PR / MR avec le compte du profil (titre, description, relecteurs), lecture de la CI.
- Montrer à l'utilisateur dans GitGR : « ouvre ce diff », « révèle ce commit ».
- Stage par lignes (`stage_lines`), patchs.
- Ressources MCP : le journal, le dépôt (`gitgr://repo/status`).

## Questions à trancher

1. **GitGR fermé** quand l'agent appelle : (a) refuser avec « Ouvrez GitGR » (proposé : l'agent
   n'ouvre pas de fenêtre de lui-même), (b) lancer GitGR réduit dans la barre des tâches, ou
   (c) faire la lecture sans l'app et refuser seulement l'écriture.
2. **Niveau par défaut** : « Actions courantes » avec confirmation des destructives (proposé),
   ou « Lecture seule » tant que l'utilisateur n'a pas choisi.
3. **Autorisation par dépôt** au premier appel (proposé), ou tous les dépôts dès que les agents
   sont activés.
4. **Notifications** après chaque écriture de l'agent : activées par défaut (proposé) ou
   seulement le journal.
