# GitGR — Notes de cadrage

> Document vivant. Dans l'ordre : les décisions actées, ce qui **reste à faire**, puis le cadrage d'origine (vision, choix techniques, découpage en étapes, tests), gardé comme référence. Ce qui est marqué **[?]** est une question encore ouverte.
>
> **Ce qui est fait n'est pas gardé ici** : il va dans [FAIT.md](FAIT.md) (avec ses limites connues), et ce fichier n'en garde qu'une référence (« fait, cf. FAIT.md ») quand il en reste une partie à faire. Pas de ligne cochée `[x]` dans ce fichier : une fois faite, elle part dans FAIT.md.

## 0. Décisions actées

| Sujet | Décision |
|-------|----------|
| Stack | **Tauri 2** (Rust) — Rust appris au fil de l'eau |
| Frontend | **React + TypeScript** (connu) |
| Nature du projet | Perso, **open source** |
| Signature de code Windows | **Non** — avertissement SmartScreen accepté |
| Self-hosted | **GitLab self-hosted** et **GitHub Enterprise** supportés très tôt (URL d'instance configurable dès la conception). Test réel possible sur un GitLab self-hosted ; GitHub Enterprise non testable pour l'instant |
| Connexion aux providers | **Token personnel** partout (GitHub, GitHub Enterprise, gitlab.com, GitLab self-hosted) + **OAuth GitHub** (*device flow*). **Pas d'OAuth pour GitLab self-hosted** : il faudrait qu'un administrateur de chaque instance enregistre une application GitGR. OAuth gitlab.com : peut-être plus tard |
| Identité Git | Injectée **uniquement par l'app** (`-c user.name/-c user.email`). Bouton optionnel « Appliquer au repo » qui écrit dans `.git/config` |
| Licence | **MIT** |
| Git requis | Au démarrage, détection de `git`. Absent → lien vers le site de Git pour l'installer. **Pas de Git embarqué** : on part du principe que Git est installé (décidé le 14/12) |
| Groupes / workspaces | Faits (cf. FAIT.md) : un onglet par groupe et une **deuxième bande** sous les onglets pour ses dépôts (gardée le 29/11 plutôt que des sous-onglets dans l'onglet du groupe : la barre d'onglets resterait chargée) ; à l'accueil, les groupes restent **mêlés aux récents par date** |
| Thème | Clair **et** sombre, option « suivre l'OS » ou forcer |
| Langue | **i18n dès le départ** (FR + EN) |
| macOS | Pas une cible suivie (décidé le 14/12) : le paquet `.dmg` construit par la CI (non signé par Apple, signature ad hoc) reste tel quel, sans travail dédié |
| Installateur Windows | **NSIS seul** (`-setup.exe`, installation par utilisateur, sans droits administrateur). **MSI abandonné** : il crée toujours un raccourci sur le bureau, et deux installateurs (par machine / par utilisateur) donneraient deux installations |
| Mises à jour | **`tauri-plugin-updater`** : manifeste `latest.json` joint à chaque GitHub Release, lu à `releases/latest/download/latest.json` ; paquets signés avec la clé de l'updater (clé privée hors du dépôt, dans les secrets GitHub). Se mettent à jour seuls : NSIS, AppImage, macOS ; deb / rpm : l'app prévient seulement |
| Releases | Workflow **« Nouvelle version »** (`version.yml`, niveau patch / minor / major au choix, lançable de partout) qui monte la version, date le `CHANGELOG.md`, tague et pousse ; le tag lance **`release.yml`** qui construit tout et crée une release **en brouillon**, publiée à la main |
| Répartition du travail | Claude fait le gros du développement ; intervention humaine en cas de blocage |
| Filtres du graphe | Recherche, auteur, fichier, branche : les commits trouvés sont **mis en avant, les autres estompés, jamais masqués** (pas de recalcul des voies sur un historique filtré) — décidé le 01/12 |
| Palette de commandes | **Ctrl+P seulement** (pas de Ctrl+Maj+P, qui reste à Pop) — décidé le 01/12 |
| Liste des raccourcis (F1) | Reste une **page des Réglages** (pas de panneau flottant au-dessus du dépôt) — décidé le 14/12 |

## Fait

Voir [FAIT.md](FAIT.md).

## Reste à faire

Par étape (cf. §7 du cadrage). Les limites connues de ce qui est fait sont notées dans [FAIT.md](FAIT.md), à la fin de chaque partie.

### Étape 14 — limites utiles à reprendre

Les limites connues jugées utiles (relevées dans FAIT.md le 14/12), numérotées ; un numéro retiré n'est pas réattribué. Décidé le 14/12 : tout est à faire, par lots (une PR et une revue de code par lot).

**Gardés pour après, à passer d'abord par Impeccable** (`/impeccable shape` : nouvel écran ou gros changement d'interface, cf. CLAUDE.md) : **1** (section MCP du site), **2** (blame en marge du diff), **4** (couleur de voie des branches dans toute l'interface), **6** (liste des opérations annulables), **22** (profil du dépôt sur l'onglet). Un autre point dont la bonne forme ne se décide qu'avec Impeccable y est ajouté en cours de route.

#### Site

- **1.** Présenter le serveur MCP (agents qui passent par GitGR) sur le site, avant la partie sur les forges.

#### Graphe et historique

- **2.** Blame en marge du diff (qui a écrit chaque ligne, à côté du diff d'un commit).
- **3.** Saut vers HEAD au clavier dans le graphe.
- **4.** Couleur de voie des branches (reprise dans la barre latérale, la palette…).
- **5.** Pagination du graphe en flux (`git log` lu au fil de l'eau ou cache côté Rust) si c'est lent au-delà de 100 000 commits : aujourd'hui `--date-order` + `--skip` relit tout à chaque page.
- **6.** Liste des opérations annulables (aujourd'hui seule la dernière est dite, en infobulle).

#### Modifications, stash, conflits

- **7.** Indexer une partie d'un fichier non suivi (aujourd'hui le fichier entier seulement).
- **8.** Prévenir avant d'appliquer / pop un stash quand les modifications en cours peuvent entrer en conflit.
- **9.** « Restaurer ce fichier depuis le stash ».
- **10.** Après une opération en échec, dire aussi quand l'auto-stash n'a pas pu être réappliqué (aujourd'hui seule l'erreur de l'opération est affichée).
- **11.** Auto-stash réglable par dépôt.
- **12.** Ctrl+Z après un déplacement de ligne dans le résultat d'un conflit (seul « Réinitialiser » le défait).
- **13.** Conflit pris en entier : voir le diff du côté modifié avant d'accepter une suppression.

#### Branches, remotes, réseau

- **14.** Fetch d'un seul remote.
- **15.** « Tirer depuis » une autre branche que celle du même nom.
- **16.** Deux remotes du même hôte avec deux clés SSH différentes (le premier l'emporte ; il faudrait un alias d'hôte).
- **17.** Clone superficiel ou d'une seule branche.
- **18.** Marque submodule / LFS dans les listes de fichiers.
- **19.** Git LFS : verrous (`git lfs lock`) et « Ne plus suivre ».
- **20.** Submodules : en ajouter, en retirer, changer leur adresse ou leur branche suivie.

#### Profils et secrets

- **21.** Profil par défaut d'un groupe de dépôts.
- **22.** Profil du dépôt montré sur l'onglet (deux dépôts homonymes de clients différents).
- **23.** Phrase de passe fausse donnée à la demande : ne pas la garder en mémoire.
- **24.** Clé qu'aucun profil ne cite : la retirer du trousseau au passage en mémoire.
- **25.** Droits du token vérifiés à la connexion d'un compte.

#### Forges : PR / MR, issues, CI, releases

- **26.** Dépôt parent d'un fork proposé d'office comme cible d'une PR / MR, et dépôt d'origine d'un fork dans la vue.
- **28.** Issue : branches et MR liées en tête de la vue.
- **29.** Issue : jalon choisi à la création et à la modification.
- **30.** CI : surligner le mot trouvé dans le journal (pas seulement la ligne).
- **31.** CI : raccourci jobs ↔ journal, ← / → sur les étapes, focus sur l'arbre des jobs à l'ouverture depuis la barre latérale.
- **32.** CI : « Copier l'étape ».
- **33.** Release : aperçu du Markdown des notes.
- **34.** Release : release existante détectée avant l'envoi (avec un lien), tag déjà sur le remote (case « pousser le tag » décochée d'office).
- **36.** Notification du système : une action au clic (ouvrir la PR, l'exécution…).

#### Rebase, bisect

- **37.** Rebase interactif : sélection multiple.
- **38.** Rebase interactif : identité et signature avec lesquelles les commits seront recréés, dites avant de lancer.
- **39.** Rebase interactif : entrée de menu grisée pendant une opération.
- **40.** Bisect : marquer bon / mauvais par un raccourci.

#### Palette, menus, aide

- **41.** Palette : pertinence de la recherche floue (« co » devrait donner les checkout d'abord) et mots-clés des commandes.
- **42.** Palette : marque des actions destructives (Revert, Reset).
- **43.** Sélecteur rapide : lettres trouvées surlignées.
- **44.** Aides des listes (blame, recherche, rebase…) : citer les touches réglées dans les raccourcis plutôt que les touches par défaut.
- **45.** Aperçu d'image : zoom 1:1 et petites images agrandies dans le Rideau.

#### Agents

- **46.** Décompte visible avant le refus automatique d'une demande d'agent (2 min, aujourd'hui dit dans le texte).

---

# Cadrage d'origine (référence)

## 1. Vision

Client Git de bureau **visuel, léger et fluide**, inspiré de GitKraken (et pas de Sourcetree).
Usage principal : **voir et gérer son repo** — graphe, commit, push, pull, branches.

Principes directeurs :
- **Le graphe est l'écran principal.** Tout part de lui (clic droit, drag & drop, sélection).
- **L'outil fait le travail pénible à ta place** (auto-stash, fetch en arrière-plan, bon profil auto-sélectionné).
- **Rapide même sur gros repo** (100k+ commits) : rendu virtualisé, chargement incrémental.
- **Peu de modales, peu de clics.** Palette de commandes (Ctrl+P / Ctrl+Shift+P) pour tout.
- **Réversible** : undo/redo des actions Git quand c'est possible (via le reflog).

Cibles : **Windows + Linux** (macOS : paquet construit par la CI, sans travail dédié).

## 2. Fonctionnalités

### 2.1 Cœur Git (MVP)
- Graphe des commits (branches locales/distantes, tags, stashes, HEAD, nœud « WIP » en haut).
- Panneau de détails : commit sélectionné → fichiers modifiés → diff.
- Zone de staging : stage/unstage fichier, **hunk et ligne** ; message de commit (résumé + description) ; amend.
- Push / pull / fetch (fetch auto périodique en arrière-plan).
- Branches : créer, renommer, supprimer, checkout, suivre une branche distante.
- **Checkout avec auto-stash** (voir §2.2).
- Merge, rebase simple, cherry-pick, revert, reset (soft/mixed/hard avec confirmation).
- Stash : créer, appliquer, pop, supprimer, voir le contenu.
- Tags.

### 2.2 Le « effet GitKraken » — détails qui font la différence
- **Auto-stash au changement de branche** :
  1. working tree sale → `stash push -u -m "GitGR-autostash: <branche-source>"`
  2. checkout
  3. `stash pop`
  4. si conflit au pop → on **garde** le stash, on affiche les conflits, on ne perd rien.
  - Option par repo/global pour désactiver ou demander.
- Drag & drop d'une branche sur une autre → menu « Merge / Rebase / Créer PR » (PR / MR : cf. « Reste à faire »).
- Double-clic sur une branche distante → crée la locale qui la suit et checkout.
- Undo/Redo (Ctrl+Z / Ctrl+Y) des opérations : commit, checkout, reset, merge, suppression de branche…
- Recherche/filtre dans le graphe (message, auteur, SHA, fichier).
- Masquer/solo des branches dans le graphe.
- Pull avec stratégie configurable (ff-only / merge / rebase), « pull = fetch + fast-forward si possible ».

### 2.3 Plus tard (v2+)
- Résolution de conflits intégrée (vue 3 panneaux), avec un résultat réordonnable et éditable (cf. « Reste à faire »).
- Rebase interactif visuel (réordonner / squash / fixup par drag & drop).
- Blame, historique d'un fichier.
- Submodules : fait, cf. FAIT.md (worktrees : étape 9 ; Git LFS : fait).
- Signature des commits (GPG ou SSH) — s'intègre bien au système de profils.

## 3. Profils (multi-identités)

Un **profil** = une identité Git complète :
| Champ | Exemple |
|---|---|
| Nom du profil | « Perso », « Boulot » |
| `user.name` / `user.email` | |
| Clé SSH | chemin vers une clé existante **ou** clé générée par l'app (ed25519) |
| Passphrase | stockée dans le trousseau OS (optionnel) |
| Clé de signature | GPG / SSH (v2) |
| Comptes providers liés | GitHub, GitLab (cf. §4) — fait : token personnel, un compte par instance |

Relation **repo ↔ profils : N–N**.
- Un repo a une liste de profils autorisés + **un profil actif**.
- Sélecteur de profil visible en permanence dans la barre du repo (changement en 1 clic).
- **Auto-suggestion** à l'ouverture/clone : selon l'host du remote (`github.com`, `gitlab.mon-entreprise.fr`) et/ou le dossier parent.
- Garde-fou : alerte si on s'apprête à commiter/pousser avec un profil qui ne correspond pas au remote.

**Profil du dépôt et profils des remotes** (fait, cf. « Fait », étape 6) :
- Le **profil du dépôt** donne l'identité des commits (et leur signature) : un commit n'a qu'un auteur, même s'il est poussé sur plusieurs serveurs.
- Chaque **remote** peut avoir son propre profil, pour la **clé SSH** et le **compte de l'API** (PR / MR). Par défaut : celui que désignent les règles sur l'URL du remote, sinon le profil du dépôt.
- Clé par remote : au lieu de `ssh -i <clé>`, `GIT_SSH_COMMAND="ssh -F <config générée>"` avec un bloc `Host` par hôte de remote du dépôt (`IdentityFile`, `IdentitiesOnly yes`), puis `Include` du `~/.ssh/config` de l'utilisateur pour garder ses réglages. Fetch / pull / push prennent alors la bonne clé sans changer de remote. Limite : deux remotes d'un même dépôt sur le même hôte avec deux comptes (rare) demanderaient un alias d'hôte.
- Le bouton Fetch, qui fait `fetch --all`, en dépend : avec une seule clé injectée, l'un des remotes échouerait.
- Push : en plus du push vers l'upstream, menu **« Pousser vers… »** (un remote au choix) et **« Pousser vers tous les remotes »** (chacun avec sa clé). Pull : **« Tirer depuis… »**. Pas de copie automatique de branches vers un second remote : « Pousser vers tous » suffit.
- Cas d'usage qui l'a motivé : un même dépôt avec un remote sur le GitLab self-hosted de l'entreprise (relecture des MR) et un sur celui du client (CI, seules `develop` / `main` y sont poussées). Profil du dépôt = Client (auteur des commits) ; remote entreprise → profil Entreprise (clé, compte), remote client → profil Client. Que l'instance de l'entreprise reçoive des commits signés de l'identité du client est accepté.
- Autre cas déjà couvert par l'étape 5 : un seul github.com, trois comptes (perso, entreprise, client) distingués par le propriétaire du dépôt (`github.com/org-entreprise/*`…), une clé par compte (GitHub n'accepte une clé que sur un compte).

Mise en œuvre envisagée (sans toucher au `~/.ssh/config` ni au `~/.gitconfig` global) :
- Identité : `git -c user.name=… -c user.email=… commit`, injectée par l'app uniquement (acté). Bouton optionnel « Appliquer au repo » → écrit dans `.git/config` pour que l'identité vaille aussi en ligne de commande.
- SSH : variable `GIT_SSH_COMMAND="ssh -i <clé> -o IdentitiesOnly=yes"` injectée par commande réseau.
- Secrets (tokens, passphrases) : **trousseau de l'OS** (Windows Credential Manager, Secret Service/libsecret sous Linux), jamais en clair sur disque.

## 4. Intégrations providers

- **GitHub** (github.com + GitHub Enterprise, URL d'API configurable) : connexion via OAuth *device flow* (pas de secret embarqué dans l'app) ou token personnel.
- **GitLab** (gitlab.com + instances self-hosted) : token personnel, URL d'instance configurable. Pas d'OAuth pour les instances self-hosted (application à enregistrer par un administrateur de l'instance) ; OAuth PKCE éventuellement plus tard pour gitlab.com seulement.
- Token personnel : bouton qui ouvre la page de création du token sur le bon hôte, droits nécessaires pré-cochés quand le provider le permet. Tokens rangés dans le trousseau de l'OS (comme les phrases de passe), jamais dans `state.json`.
- Comptes liés aux profils (§3) : les règles de remote d'un profil désignent aussi le compte à utiliser pour l'API ; dans un dépôt à plusieurs remotes, chaque remote utilise le compte de son propre profil (§3, « profils des remotes »).

Fonctionnalités :
- Lister ses repos et **cloner** en choisissant le profil.
- **Ajouter la clé SSH du profil** au compte en un clic.
- **PR / MR depuis la vue du dépôt** : créer, voir, suivre (relectures, commentaires, checks), commenter, relire et merger — cf. « Fait » et « Reste à faire ». Statut CI (pipelines / checks) sur l'étiquette de la branche de la PR / MR.
- Avatars des auteurs dans le graphe.

## 5. Multi-repo

- **Onglets** de repos ouverts (comme un navigateur) + Ctrl+Tab / Ctrl+1..9.
- **Sélecteur rapide** (fuzzy) de tous les repos connus.
- Organisation en **groupes / workspaces** (ex. « Client X ») : fait.
- Chaque onglet garde son état (sélection, scroll, filtres).
- Fetch en arrière-plan des repos ouverts + badge « x commits à tirer / à pousser ».

## 6. Choix techniques (proposition)

### 6.1 Stack applicative — recommandation : **Tauri 2**
| Option | + | − |
|---|---|---|
| **Tauri 2 (Rust + WebView + TS)** | binaire léger (~10-20 Mo), faible RAM, updater et installeurs intégrés, Rust idéal pour la couche Git | WebKitGTK sous Linux un peu moins performant que Chromium ; Rust à apprendre si pas connu |
| Electron (Node + Chromium) | rendu identique partout, écosystème énorme (c'est ce qu'utilise GitKraken) | lourd (150 Mo+, RAM), justement ce qu'on veut éviter |
| Avalonia (.NET) / Qt | natif, performant | UI riche (graphe, diff) plus longue à construire |

Frontend : TypeScript + **React** (acté).
Rendu du graphe : liste virtualisée + **Canvas** pour les lignes (le DOM/SVG ne tient pas sur 100k commits).

### 6.2 Moteur Git — approche hybride
- **Lecture** (log, graphe, status, diff, refs) : bibliothèque native Rust — `gix` (gitoxide) ou `git2` (libgit2) → rapide, pas de parsing de texte.
- **Écriture & réseau** (commit, push/pull/fetch, merge, rebase, stash, checkout) : **appel au binaire `git`** → compatibilité maximale (hooks, `.gitattributes`, credential helpers, SSH de l'OS, LFS).
- Prérequis : Git installé (pas de Git embarqué : lien vers le site de Git s'il manque).
- Surveillance du dossier (`notify`) pour rafraîchir le status en temps réel.

### 6.3 Stockage local
- JSON (`state.json` : repos connus, profils, liaisons repo↔profils, préférences) ; SQLite seulement pour un futur cache (providers, avatars).
- Secrets → trousseau OS (crate `keyring`).

### 6.4 Distribution & mises à jour
- **Windows** : installateur **NSIS** seul (MSI abandonné, cf. §0) — mise à jour auto via `tauri-plugin-updater` (installation en mode `quiet` : aucune fenêtre ; le mode mise à jour `/UPDATE` ne recrée pas le raccourci du bureau).
- **Linux** : **AppImage** (mise à jour auto) + `.deb` / `.rpm` (mis à jour par le gestionnaire de paquets : l'app annonce la version, sans l'installer) ; Flatpak éventuel plus tard.
- **macOS** : `.dmg` universel (signature ad hoc) + archive `.app.tar.gz` de l'updater ; vérifié sur un Mac par un testeur.
- **Signature des mises à jour** : clé de l'updater Tauri (minisign). Clé publique dans `tauri.conf.json` (`plugins.updater.pubkey`) ; clé privée et son mot de passe dans les secrets `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, et sauvegardés hors du dépôt. **La perdre = plus aucune mise à jour automatique** pour les versions installées (il faudrait réinstaller à la main une version avec une nouvelle clé).
- **Manifeste** : `latest.json` (généré par `scripts/release.mjs manifest` à partir des `.sig`), joint à chaque release ; l'app lit `https://github.com/GaetanRAYNAUD/GitGR/releases/latest/download/latest.json`, qui ne voit que la dernière release **publiée** (ni brouillon ni pré-version).
- **Côté app** (`store/updates.ts`) : vérification au démarrage et bouton « Rechercher les mises à jour » en bas des Réglages. **Par défaut, rien à faire pour l'utilisateur et aucune interruption** : la nouvelle version est téléchargée en arrière-plan (message discret « GitGR x.y.z est prête : elle s'installera à la fermeture de GitGR », avec « Redémarrer maintenant » et « Nouveautés »), puis installée à la fermeture de la fenêtre (`onCloseRequested`, `install({ restartAfterInstall: false })`) ; le prochain lancement ouvre la nouvelle version. Échec du téléchargement ou de l'installation : la version reste proposée (prochain démarrage). Case des Réglages « Installer les mises à jour automatiquement » (`settings.autoUpdateOff`) : décochée, la version est seulement annoncée (« Installer et redémarrer », téléchargement avec progression, redémarrage par `tauri-plugin-process`). Le paquet installé vient de `install_kind` (Rust, `tauri::utils::platform::bundle_type`) ; un build de développement ne vérifie rien.
- **CI** : `version.yml` (« Nouvelle version », à la demande) → commit « Version x.y.z » + tag `vx.y.z`, poussés avec la clé de déploiement `RELEASE_DEPLOY_KEY` (en exception du ruleset de main ; un push de `GITHUB_TOKEN` serait refusé et ne lancerait pas `release.yml`). `release.yml` (sur tag) : build Linux / Windows / macOS avec `src-tauri/tauri.release.conf.json` (`createUpdaterArtifacts`), puis release en brouillon (paquets, `.sig`, `latest.json`, notes du changelog). `build.yml` reste pour des paquets à la demande, non signés.
- **Changelog** : `CHANGELOG.md`, une section par version ; chaque PR ajoute ses lignes sous « Non publié ». Section vide au moment de la release : remplie avec les titres des PR fusionnées depuis le tag précédent (nos commits ne suivent pas les *conventional commits*, les titres de PR sont la meilleure source).
- Pas de signature de code Windows (acté) : avertissement SmartScreen accepté, mentionné dans le README, le guide et les notes de release.

## 7. Découpage en étapes (proposition)

1. **Squelette** : app Tauri, ouverture d'un repo local, liste des repos, onglets.
2. **Graphe** : calcul des lanes + rendu virtualisé, détails de commit, diff.
3. **Working copy** : status, staging (fichier → hunk → ligne), commit, amend.
4. **Branches & réseau** : checkout avec auto-stash, création/suppression, fetch/pull/push.
5. **Profils** : CRUD, génération de clé SSH, association repo↔profils, injection identité + SSH.
6. **Providers** : profils par remote (clé SSH par hôte, « Pousser vers… / vers tous », « Tirer depuis… ») en premier, puis connexion GitHub (token ou OAuth) / GitLab (token), comptes liés aux profils, clone depuis la liste, ajout de clé SSH et de clé de signature, PR/MR.
7. **Distribution** : installeurs, updater, CI de release (fait, cf. §6.4).
8. **Historique avancé** : merge / rebase / cherry-pick / revert / reset depuis le graphe (et glisser-déposer d'une branche sur une autre), sélection de plusieurs commits (changements cumulés), liste des stash, recherche / filtre et masquer / solo des branches dans le graphe, undo/redo, palette de commandes.
9. **Organisation multi-dépôt** : groupes de dépôts (un onglet par groupe, barre de second niveau ; repris à l'accueil, repliables, avec un résumé), état des dépôts à l'accueil (branche, retard, travail en attente) et indicateur discret de travail en attente sur les onglets, worktrees, sélecteur rapide de tous les dépôts connus, fetch en arrière-plan des dépôts ouverts avec badges, image / icône d'onglet.
10. **Conflits et v2** : résolution de conflits intégrée (3 panneaux, résultat éditable), rebase interactif visuel, blame et historique d'un fichier, submodules, LFS.
11. **Agents** : serveur MCP qui expose les actions de GitGR avec les préférences de l'app.
12. **Prise en main** : signaler un bug ou proposer une amélioration depuis l'app (fait, cf. FAIT.md ; le tour guidé au premier lancement a été abandonné).

Le détail de ce qui reste dans chaque étape est dans « Reste à faire ».

## 8. Tests

Règle : **chaque étape livre ses tests**, et `npm run test:all` doit passer avant un commit.

| Niveau | Outil | Ce qu'on y teste |
|---|---|---|
| Unitaires front | Vitest + Testing Library (jsdom) | store (onglets, persistance, erreurs), fonctions pures (`lib/format.ts`), composants, cohérence des traductions FR/EN |
| Unitaires Rust | `cargo test` + `tempfile` | parsing de la sortie git, persistance de l'état, **opérations git sur de vrais dépôts temporaires** (remote nu + clones pour ahead/behind, conflits, stash…) |
| E2E interface | Playwright (Chromium), sur Vite avec le backend simulé | parcours utilisateur : ouvrir, onglets et raccourcis, erreurs, réglages, restauration au redémarrage |
| E2E app compilée | Playwright connecté en CDP à WebView2 (`npm run test:app`, Windows) | parcours critiques de bout en bout sur de vrais dépôts : pull, checkout avec auto-stash, push |

Pourquoi Playwright sur le backend simulé : rapide, stable, identique sous Windows et Linux, et ça couvre toute la logique d'interface. La partie Rust est couverte par ses propres tests sur de vrais dépôts.

Sous Linux (avant la première release) : les E2E sur l'app compilée passeront par WebDriver (`tauri-driver`), WebKitGTK n'exposant pas CDP. Et une CI GitHub Actions Windows + Linux qui lance `test:all`.

Conventions :
- Front : `*.test.ts(x)` à côté du fichier testé ; état remis à zéro entre deux tests (`src/test/setup.ts`).
- Rust : module `#[cfg(test)] mod tests` en bas de chaque fichier ; un dépôt temporaire par test (`temp_repo()` dans `git.rs`).
- E2E : un fichier par domaine dans `e2e/`, sélecteurs par rôle et libellé accessibles (pas de sélecteurs CSS quand c'est évitable).

