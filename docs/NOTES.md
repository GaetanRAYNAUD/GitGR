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
| Git requis | Au démarrage, détection de `git`. Absent → proposer de l'installer **ou** utiliser un Git embarqué (Windows : MinGit portable téléchargé à la demande) |
| Groupes / workspaces | Faits (cf. FAIT.md) : un onglet par groupe et une **deuxième bande** sous les onglets pour ses dépôts (gardée le 29/11 plutôt que des sous-onglets dans l'onglet du groupe : la barre d'onglets resterait chargée) ; à l'accueil, les groupes restent **mêlés aux récents par date** |
| Thème | Clair **et** sombre, option « suivre l'OS » ou forcer |
| Langue | **i18n dès le départ** (FR + EN) |
| macOS | Porte ouverte : paquet `.dmg` construit par la CI (`build.yml`), mais ni testé ni signé (pas de machine) |
| Installateur Windows | **NSIS seul** (`-setup.exe`, installation par utilisateur, sans droits administrateur). **MSI abandonné** : il crée toujours un raccourci sur le bureau, et deux installateurs (par machine / par utilisateur) donneraient deux installations |
| Mises à jour | **`tauri-plugin-updater`** : manifeste `latest.json` joint à chaque GitHub Release, lu à `releases/latest/download/latest.json` ; paquets signés avec la clé de l'updater (clé privée hors du dépôt, dans les secrets GitHub). Se mettent à jour seuls : NSIS, AppImage, macOS (non testé) ; deb / rpm : l'app prévient seulement |
| Releases | Workflow **« Nouvelle version »** (`version.yml`, niveau patch / minor / major au choix, lançable de partout) qui monte la version, date le `CHANGELOG.md`, tague et pousse ; le tag lance **`release.yml`** qui construit tout et crée une release **en brouillon**, publiée à la main |
| Répartition du travail | Claude fait le gros du développement ; intervention humaine en cas de blocage |

## Fait

Voir [FAIT.md](FAIT.md).

## Reste à faire

Par étape (cf. §7 du cadrage). Les limites connues de ce qui est fait sont notées dans [FAIT.md](FAIT.md), à la fin de chaque partie.

### Étape 5 — profils

- [ ] **Où garder les secrets (phrases de passe des clés, tokens, autres mots de passe)** : au choix, le **trousseau du système** (comme aujourd'hui, retrouvé au redémarrage) ou **la mémoire de l'application seulement** (jamais écrit sur le disque, oublié à la fermeture : redemandé à chaque lancement, au premier usage). Réglage global, avec éventuellement une exception par secret. Tant qu'il n'est pas configuré, l'app **demande le choix au premier usage** (première phrase de passe ou premier token saisi), avec une explication courte des deux options. À prévoir : l'askpass (`askpass.rs`) lit aujourd'hui le trousseau — en mémoire, il faudra que le processus principal lui donne la phrase (canal local, jamais une variable d'environnement ni un fichier) ; un trousseau indisponible (Linux sans Secret Service) propose d'office la mémoire.

### Étape 6 — providers

- [ ] **PR / MR** : commentaires sur les lignes du diff (affichage, ajout sur une ligne, réponse depuis le diff : faits, cf. [FAIT.md](FAIT.md) ; reste : sur une ligne supprimée ou une plage, relecture en brouillon qui groupe plusieurs commentaires) ; requêtes conditionnelles (ETag) : faites pour les lectures REST, cf. [FAIT.md](FAIT.md) (pas pour GraphQL, qui ne les connaît pas) ; bouton de la barre d'outils : fait, cf. [FAIT.md](FAIT.md) ; glisser-déposer d'une branche autre que la courante sur une autre pour créer (la fenêtre ne part aujourd'hui que de la branche courante) ; choix d'un dépôt cible hors des remotes (fork). À garder en tête : compte = celui du **profil du remote** (cf. §3) ; droits du token à contrôler (GitHub : `repo` ; GitLab : `api`) avec un message clair s'ils manquent ; limites de requêtes des API (cache local — c'est là que SQLite se justifiera — et requêtes conditionnelles) ; différences GitHub / GitLab à masquer derrière un même modèle (relecture GitHub ↔ approbation GitLab, checks ↔ pipelines, fils de discussion) ; actions destructives ou visibles des autres (merge, fermeture, commentaire) jamais lancées sans un clic explicite.
- [ ] **Liens dans les messages de commit** : aussi dans l'infobulle du graphe (aujourd'hui un `title` natif, sans lien possible : il faudrait une vraie infobulle).
- [ ] **Jobs / pipelines du dépôt** (l'écran est fait, cf. [FAIT.md](FAIT.md)) ; pastilles de CI d'un commit dans ses détails (une par exécution, lues par SHA, cache d'une minute, attente de 400 ms avant la requête) : fait ; détail d'une exécution (maître-détail sous la liste : jobs, étapes, journal ANSI, recherche, relancer un job, annuler l'exécution) : fait le 28/11 — relecture toutes les **10 s** (demandé) (rythme : cf. FAIT.md, « Limites de requêtes des forges ») ; limites vérifiées : GitHub 5 000 requêtes / h par compte (au pire 1 requête / 10 s pour les jobs + la liste des exécutions toutes les 20 s, soit ~540 / h ; le journal GitHub n'est lu qu'à la fin du job), GitLab.com 2 000 requêtes / min par compte (jobs + journal en cours toutes les 10 s, + la liste : ~18 / min) ; les réponses 429 / 403 de limite sont déjà gérées (attente, `rate_limited`). Requêtes conditionnelles : faites (cf. [FAIT.md](FAIT.md)). Ouverture depuis la barre latérale, marque de CI sur la ligne du graphe, lancer un workflow / un pipeline à la main : faits, cf. [FAIT.md](FAIT.md). Reste : `spec:inputs` des pipelines GitLab (aujourd'hui des variables libres).
  - **Détail d'un job** : ses **étapes** (nom, état, durée) et ses **logs**, dans GitGR. C'est possible des deux côtés : GitHub Actions donne les étapes d'un job (`GET /repos/{o}/{r}/actions/runs/{id}/jobs`, champ `steps`) et son log (`GET /actions/jobs/{id}/logs`, qui répond par une redirection vers un lien de téléchargement temporaire — à suivre **sans** le token, l'agent HTTP actuel ne suit aucune redirection) ; GitLab donne les jobs d'un pipeline (`/pipelines/{id}/jobs`) et le log brut (`/jobs/{id}/trace`), où les étapes sont les sections `section_start` / `section_end`. Logs à découper par étape (GitHub : lignes `##[group]` / horodatage par étape), couleurs ANSI rendues, recherche, défilement qui suit un job en cours (relu par morceaux : `Range` côté GitLab), lien « Ouvrir dans le navigateur ».
- [ ] **Harmoniser l'écran des exécutions de CI et l'onglet Checks d'une PR / MR** : garder le regroupement par état de l'onglet Checks (préféré), et lui donner le détail de l'écran CI (jobs, étapes, journal en couleurs, recherche), aussi une fois le job terminé. Écran CI : une croix pour fermer le panneau de détail d'une exécution (aujourd'hui seulement Échap).
- [ ] **Détail d'une release dans l'app** (retour testeur du 30/11) : depuis la section « Releases », ouvrir une release dans GitGR (notes rendues en Markdown, tag et commit, auteur, date, brouillon / pré-version, fichiers joints avec leur taille et le nombre de téléchargements) au lieu de renvoyer au navigateur ; lien « Ouvrir dans le navigateur » gardé.

### Étape 7 — distribution

- [ ] **Vérifier sous Linux et macOS** : AppImage (remplacement du fichier à la fermeture) ; deb / rpm : seulement le message ; icône de la fenêtre sous Linux (piste suivante si elle manque : `app.enableGTKAppId`) ; macOS : rien de testé (archive `.app.tar.gz`, signature ad hoc, double-clic sur la barre de titre).
- [ ] **Page de téléchargement** sur https://git.gaetanraynaud.fr (liens vers `releases/latest`).
- [ ] **Flatpak** (Flathub) : peut-être plus tard. Dépôt apt / rpm : pas prévu.
- [ ] Linux : comment fournir Git s'il manque ? (probablement juste indiquer la commande du gestionnaire de paquets)
- [ ] **macOS : vraie gestion des fenêtres** (retour testeur du 30/11) : aujourd'hui la barre de titre maison montre les boutons de Windows et le plein écran est impossible. Sous macOS : boutons « feux tricolores » natifs à gauche (`titleBarStyle: "Overlay"` + `hiddenTitle`, avec la place réservée dans `TitleBar`), plein écran natif (bouton vert, Ctrl+Cmd+F), double-clic sur la barre selon le réglage du système, menu de l'app ; les boutons maison restent pour Windows / Linux.

### Étape 8 — historique avancé

- [ ] **Bisect visuel** (fait, cf. [FAIT.md](FAIT.md)) ; commande de test (`git bisect run`), sortie en direct et interruption, termes personnalisés : faits, cf. [FAIT.md](FAIT.md) ; reste : marques de bisect sur les commits hors des pages chargées.
- [ ] **Recherche dans le graphe** (message, auteur, SHA parmi les commits chargés, par auteur et par fichier au-delà des commits chargés : fait, cf. [FAIT.md](FAIT.md)) : filtre qui masque les autres lignes (recalcul des voies du graphe) ; masquer / solo des branches.
- [ ] **Filtrer le graphe par auteur** (fait en « estompés », cf. [FAIT.md](FAIT.md)) ; reste : masquer les autres commits (il faudrait recalculer les lignes du graphe sur un historique filtré).
- [ ] **Palette de commandes** (faite sur Ctrl+P, cf. [FAIT.md](FAIT.md)) ; **à décider** : Ctrl+Maj+P aussi (comme VS Code), ce qui demande de déplacer Pop sur un autre raccourci. Les commandes du commit sélectionné, du fichier ouvert (diff, blame, historique : son menu clic droit) et les dernières lancées en tête sont faites (cf. [FAIT.md](FAIT.md)).
- [ ] **Aperçu des images dans le diff** (fait, cf. [FAIT.md](FAIT.md)) ; reste : dans la vue d'une PR / MR (versions à lire au merge-base de la cible), mode « rideau » (curseur glissé) en plus du fondu : fait.
- [ ] **Diff virtualisé** (plafond à 5 000 lignes avec « Afficher quand même » : fait, cf. [FAIT.md](FAIT.md)) ; reste : virtualiser les lignes comme le graphe (en ligne et côte à côte, en gardant la grille au clavier, la sélection de lignes et les en-têtes de bloc figés).
- [ ] **Largeur des colonnes graphe et message** (retour testeur du 30/11) : les testeurs ne trouvent pas comment régler la largeur de la colonne du graphe et de celle du message. Les colonnes se règlent déjà (cf. [FAIT.md](FAIT.md), poignées de redimensionnement) : vérifier si ces deux-là le sont vraiment, sinon les ajouter ; sinon rendre la poignée plus visible (curseur, survol de l'en-tête).
- [ ] **Supprimer les branches dont le remote n'existe plus** (retour testeur du 30/11) : les branches locales dont la branche suivie a disparu (marquées « supprimée » dans la barre latérale, `[gone]`) se suppriment une à une aujourd'hui. Ajouter une action groupée (bouton ou clic droit de la section « Branches », palette) : liste des branches concernées à cocher, confirmation, suppression forcée proposée pour celles qui ne sont pas fusionnées ; jamais la branche courante.

### Étape 9 — organisation multi-dépôt

- [ ] **Refonte de l'accueil** (`Welcome`, sortie de l'étape 13 : la page sera de toute façon retravaillée pour les groupes) : la passer par `/impeccable shape` puis critique / polish en même temps que les groupes — actions, dépôts récents avec leur état, recherche, état vide, clavier (liste à une tabulation), clair / sombre.
- [ ] **Image / icône d'onglet** (fichier local, avatar du dépôt).
- [ ] **Ouvrir un dossier qui n'est pas un dépôt Git** (retour testeur du 30/11) : chercher des dépôts dans ses sous-dossiers (profondeur bornée, sans entrer dans `node_modules`, `.git`, etc.) ; s'il y en a, proposer de les ouvrir ensemble dans un **groupe** GitGR au nom du dossier (liste à cocher avant). S'il n'y en a aucun : proposer `git init` comme aujourd'hui.

### Étape 10 — conflits et v2

- [ ] **Résolution de conflits** (vue 3 panneaux, baguette, fichier suivant, fichiers binaires et supprimés d'un côté, ouverture d'office : fait, cf. [FAIT.md](FAIT.md)) ; reste : déplacer une ligne du résultat par glisser-déposer d'une ligne entière (aujourd'hui : le glisser-déposer de texte du navigateur, et Alt+↑ / Alt+↓). Légende des couleurs : faite (à droite de l'en-tête, passe à la ligne quand il manque de place).
- [ ] Rebase interactif visuel (fait, cf. [FAIT.md](FAIT.md)) ; action « edit » : faite, cf. [FAIT.md](FAIT.md) ; message commun des commits réunis : fait, cf. [FAIT.md](FAIT.md) ; reste : plage contenant des merges (`--rebase-merges`).
- [ ] Submodules, Git LFS.
- [ ] **Stash : tous les fichiers cochés d'office** (retour testeur du 30/11) : dans la fenêtre « Stash… » (bouton à côté de « Commiter »), les fichiers doivent être cochés à l'ouverture (on décoche ceux qu'on garde), sauf ceux en conflit.

### Étape 11 — agents

- [ ] **Serveur MCP** : exposer les actions de GitGR via un serveur MCP (Model Context Protocol) pour qu'un agent (Claude Code, etc.) puisse faire commit / push / pull / fetch / checkout… **avec les préférences configurées dans l'app** : profil actif du dépôt (identité injectée, clé SSH), auto-stash au changement de branche, stratégie de pull, push après commit… Outils en lecture aussi (status, log, branches, diff). À prévoir : activation explicite dans les réglages, actions destructives (reset, suppression de branche, push --force) refusées ou soumises à confirmation dans l'app, journal des actions faites par l'agent (et undo via le reflog). Dépend des étapes 3-5.

### Étape 12 — prise en main

- [ ] **Tour guidé** : au premier lancement (et relançable depuis les réglages ou l'aide), une visite courte des zones de l'app : onglets et accueil, graphe, barre latérale, panneau des modifications et commit, barre d'outils (pull / push / fetch), profils et comptes. Bulles ancrées sur chaque zone, « Suivant » / « Passer », sans bloquer l'app ; FR / EN.
- [ ] **Signaler un bug / proposer une amélioration** : un bouton (aide, palette de commandes, Réglages › À propos) ouvre une issue sur le dépôt de GitGR, avec un modèle par type (bug : version de l'app, OS, étapes ; idée : besoin, proposition). Avec un compte GitHub connecté : la fenêtre « Nouvelle issue » de l'app (`IssueDialog`), qui montre le compte GitHub utilisé pour la créer et permet d'en choisir un autre s'il y en a plusieurs. Sans compte GitHub : le navigateur s'ouvre sur la page de création de l'issue, déjà remplie (`issues/new?template=…&title=…&body=…`). À prévoir : rien de personnel ajouté d'office (chemins, noms de dépôts) ; l'utilisateur voit tout le texte avant l'envoi.
- [ ] **Raccourcis modifiables** (fait pour « Partout », la barre d'outils et « Fermer l'onglet », cf. [FAIT.md](FAIT.md)) ; reste : les autres zones (graphe, barre latérale, modifications, diff, conflits : leurs écouteurs ont encore les touches écrites en dur), et les combinaisons citées en dur dans quelques infobulles (« Nouvel onglet (Ctrl T) »…).

### Idées (basse priorité)

- [ ] **Thèmes de saison** (idée d'un testeur, 30/11) : des habillages thématiques proposés par défaut (Noël, Halloween, été…), avec couleurs et animations : guirlandes en haut de la fenêtre, père Noël qui traverse l'écran après un commit, etc. Volontairement « lourd » : chaque élément (couleurs, décor, animation sur un évènement — commit, push, merge) se règle ou se désactive un par un, et l'utilisateur peut composer le sien à partir d'un thème fourni. À prévoir : par-dessus les jetons de `styles.css` sans toucher au clair / sombre, désactivé avec « réduire les animations » du système, jamais devant le contenu du dépôt (cf. `DESIGN.md`), choix automatique selon la date en option.

### Étape 13 — revue de design (Impeccable)

Passer chaque écran par `/impeccable critique` puis `/impeccable polish` (cf. CLAUDE.md, « Processus pour une fonctionnalité »), un écran par PR, en commençant par ceux qu'on voit le plus. Le système visuel de référence est `DESIGN.md` (« L'Établi »). Ce qu'on vérifie à chaque fois : densité, cohérence avec les autres écrans, clavier (un arrêt de tabulation par groupe de choix, focus visible, focus dans les fenêtres), textes FR / EN, thème clair et sombre, et états vides, d'erreur et de chargement.

Tous les écrans sont passés (cf. [FAIT.md](FAIT.md)). Reste :

- [ ] Petits ajouts dans des écrans déjà passés : menu des branches récentes (`RepoView`, Ctrl+Maj+O), menu « Modèle » et équipes dans `PullDialog`, fils de relecture dans le diff (`DiffBody notes`), « Afficher quand même » des gros diffs, choix de la version suivante dans « Nouveau tag » (`input-suggest` de `DialogHost`), ligne « Éditeur des fichiers » des réglages (Git), bouton « Copier » et légende des couleurs de la résolution de conflits (`ConflictView`), pastille « Fetch depuis N s · Annuler » de la barre du dépôt (`NetworkPill`), précisions « par défaut » / « récente » de la liste des branches cibles (`ComboField`, `PullDialog`), mode « Rideau » de l'aperçu d'images (`BinaryPreview`), pastilles de CI dans les détails d'un commit (`CiLine`), filtres « Mentionné », « Étiquette » et « Jalon » des issues (`IssuesSection`), détail d'une exécution de CI (`CiRunDetail` : jobs, étapes, journal), fenêtre « Nouvelle issue » (`IssueDialog`), modification / suppression et travail lié dans `IssueView`, bascule « Fermées » des issues, préfixe des branches d'issue (Réglages › Git), saisie d'un fil sur une ligne et Répondre / Résoudre dans le diff d'une PR / MR (`LineComposer`, `ThreadActions`), bandeau « Rebase arrêté sur … pour le modifier » (`CommitBox`) et action « Modifier » du rebase interactif, sortie en direct et « Interrompre » du bisect automatique (`BisectRunBanner`), section « Releases » (`ReleasesSection`), bouton « PR » / « MR » de la barre d'outils (`Tools`), « Modifier » / « Rétablir » des raccourcis (`ShortcutsList`), « Bisect avec vos termes » (sous-menu d'un commit, fenêtre des deux termes, libellés du bandeau), section « CI » de la barre latérale (`CiSection`) et pastille de CI des lignes du graphe.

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

Cibles : **Windows + Linux** (macOS non exclu plus tard **[?]**).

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
- Submodules, Git LFS (worktrees : cf. « Reste à faire », étape 9).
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
- Prérequis : Git installé (sur Windows, on peut embarquer un Git portable **[?]**).
- Surveillance du dossier (`notify`) pour rafraîchir le status en temps réel.

### 6.3 Stockage local
- JSON (`state.json` : repos connus, profils, liaisons repo↔profils, préférences) ; SQLite seulement pour un futur cache (providers, avatars).
- Secrets → trousseau OS (crate `keyring`).

### 6.4 Distribution & mises à jour
- **Windows** : installateur **NSIS** seul (MSI abandonné, cf. §0) — mise à jour auto via `tauri-plugin-updater` (installation en mode `quiet` : aucune fenêtre ; le mode mise à jour `/UPDATE` ne recrée pas le raccourci du bureau).
- **Linux** : **AppImage** (mise à jour auto) + `.deb` / `.rpm` (mis à jour par le gestionnaire de paquets : l'app annonce la version, sans l'installer) ; Flatpak éventuel plus tard.
- **macOS** : `.dmg` universel (signature ad hoc) + archive `.app.tar.gz` de l'updater ; rien de testé.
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
12. **Prise en main** : tour guidé au premier lancement.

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

