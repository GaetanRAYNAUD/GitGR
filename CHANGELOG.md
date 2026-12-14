# Changelog

Les changements de chaque version de GitGR. Chaque PR ajoute ses lignes sous « Non publié »
(« Nouveautés et améliorations » ou « Corrections ») ; le workflow « Nouvelle version » en fait
la section de la version, et ce texte devient les notes de la release GitHub et la page « Changelog » du
site, qu'ouvre l'app.

## Non publié

### Nouveautés et améliorations

- **Onglets** : deux dépôts du même nom se distinguent par leur profil, affiché sur l'onglet.
- **Annuler / Rétablir** : un clic droit montre toutes les opérations annulables, et en choisir une annule jusqu'à elle.
- **Branches** : la couleur de chaque branche dans le graphe est reprise dans la barre latérale et la palette.
- **Graphe** : la colonne de date donne aussi l'heure du commit au-delà d'une semaine.
- **Rebase interactif** : plusieurs commits se choisissent ensemble (Maj, Ctrl+clic) pour leur donner la même action ou les déplacer d'un bloc.
- **Rebase interactif** : l'identité et la signature avec lesquelles les commits seront recréés sont dites avant de lancer.
- **Rebase interactif** : grisé, avec la raison, pendant un merge ou un autre rebase en cours.
- **Bisect** : Alt+G, Alt+B et Alt+S marquent le commit à tester bon, mauvais ou passé.
- **Agents** : un décompte montre quand une demande sans réponse sera refusée.
- **PR / MR depuis un fork** : le dépôt d'origine est proposé d'office comme cible, et la vue d'une PR / MR d'un fork dit de quel dépôt vient la branche.
- **Issues** : jalon choisi à la création et à la modification.
- **Journal de CI** : mot trouvé surligné, Ctrl+J entre les jobs et le journal, étapes au clavier (↑ ↓ ← →), « Copier l'étape » ; ouverte depuis la barre latérale, la liste des jobs a le focus.
- **Releases** : aperçu des notes en Markdown ; une release qui existe déjà pour le tag est signalée avant l'envoi, et « Pousser d'abord » est décochée si le tag est déjà sur le remote.
- **Notifications du système** : un clic ouvre la PR / MR ou l'issue annoncée.
- **Profil par défaut d'un groupe** : ses dépôts sans profil le prennent aussitôt ; pour ceux qui en ont un autre, GitGR propose de l'utiliser.
- **Phrase de passe demandée** : une phrase fausse est redemandée au lieu d'être gardée en mémoire.
- **Secrets en mémoire** : en passant au rangement en mémoire, les phrases de passe des clés qu'aucun profil n'utilise quittent aussi le trousseau.
- **Comptes GitHub / GitLab** : un token sans un droit nécessaire (repo, read:org, api) est signalé dès la connexion.
- **Remotes** : « Fetch de … » récupère un seul remote ; une autre branche distante se tire dans la branche courante (« Pull de client/main dans main »).
- **Deux comptes sur le même hôte SSH** : deux remotes de github.com avec des profils différents présentent chacun leur clé.
- **Clone léger** : « Historique récent seulement » et « Une seule branche » pour les gros dépôts.
- **Listes de fichiers** : les fichiers suivis par Git LFS et les submodules portent leur marque.
- **Git LFS** : ne plus suivre un type de fichier ; verrouiller un fichier et retirer un verrou depuis le clic droit.
- **Submodules** : en ajouter, en retirer, changer leur URL ou leur branche suivie.
- **Fichier non suivi** : on peut en indexer seulement quelques lignes, comme pour un fichier suivi.
- **Stash** : avant de l'appliquer, GitGR prévient quand il entrera en conflit et dit avec quels fichiers ; un fichier du stash peut être restauré seul (clic droit, « Restaurer ce fichier depuis le stash »).
- **Résolution de conflit** : Ctrl+Z défait un déplacement de lignes dans le résultat ; un fichier modifié d'un côté et supprimé de l'autre montre ce qui a changé avant qu'on accepte la suppression.
- **Graphe** : Alt+Début ramène au commit extrait (HEAD), même loin dans l'historique ; aussi dans la palette, et réglable dans les raccourcis.
- **Palette de commandes** : « co » donne les checkout, « ci » commiter (mots-clés et alias git) ; ce qui commence par la recherche passe d'abord ; les lettres trouvées sont soulignées, aussi dans le sélecteur rapide de dépôts.
- **Actions destructives** : marquées en rouge dans la palette comme dans les menus, et dites aux lecteurs d'écran ; « Reset ici » l'est aussi.
- **Blame** : bloc suivant / précédent suit les touches choisies dans les raccourcis du diff.
- **Aperçu d'image** : bouton « Taille réelle » (1:1) ; les petites images (icônes) sont agrandies, pixels nets, dans les trois modes.
- **Bouton PR / MR de la barre d'outils** : il mène à la PR / MR déjà ouverte depuis la branche (« #12 »), dit pourquoi il est grisé (aucun compte connecté) et a son raccourci, Ctrl+Maj+R.
- **Raccourcis clavier** : une combinaison déjà prise par un autre raccourci s'échange d'un appui sur Entrée ; la combinaison actuelle reste visible pendant la saisie ; « Rétablir tous les raccourcis » demande confirmation.
- **Bisect avec vos termes** : les deux termes sont vérifiés dans la fenêtre (différents, 24 caractères au plus) ; les marques ne sont plus vertes et rouges, le changement cherché n'étant pas forcément un bug ; le bandeau sépare les commits marqués des boutons de verdict.
- **Branches récentes (Ctrl+Maj+O)** : sans branche extraite récemment, le menu propose les branches locales.
- **Rebase interactif** : un commit à « Modifier » porte « s'arrête ici » ; à l'arrêt, « Continuer » est le seul bouton principal.
- **Pastille d'une commande réseau** : « Annuler » devient « Arrêter », pour ne plus se confondre avec l'annulation de la barre d'outils.
- **Modèles de PR / MR et d'issue** : on peut revenir à la description proposée (ou à « Aucun ») après avoir choisi un modèle ; « Closes #12 » est gardé ; changer de modèle d'issue remplace ses étiquettes au lieu de les cumuler.
- **Issues de la barre latérale** : « Fermées » devient une case, à côté des listes Étiquette et Jalon, sous le choix « Toutes / Les miennes / … » ; un entonnoir près du nom dit que la liste est filtrée ; les étiquettes du menu ont leur couleur.
- **Supprimer une issue** : la fenêtre propose aussi « Fermer l'issue », comme son texte le conseille.
- **CI** : les pastilles de CI d'un commit ouvrent ses jobs et son journal dans GitGR (clic droit : ouvrir sur la forge) et passent avant la signature ; l'exécution ouverte est marquée dans la barre latérale, qui montre aussi le titre du commit ; « Relancer les jobs en échec » dit pourquoi il est indisponible pendant l'exécution.
- **Sections CI et Releases** : un bouton « Actualiser » visible, comme pour les issues ; « Ouvrir sur GitHub / GitLab » dans le menu d'une release.
- **Listes à choisir au clavier** (branche cible…) : l'option active reste visible en parcourant une longue liste ; Début et Fin vont aux extrémités.
- **Fils de relecture dans le diff** : Entrée sur une ligne commentée va à son fil, Échap ramène à la ligne ; Échap ferme une réponse en gardant son texte (« Reprendre la réponse ») ; chaque commentaire dit quand il a été écrit ; un fil résolu se replie sur une ligne ; l'aide des touches est affichée sous l'en-tête.
- **Résolution de conflits** : le menu Copier nomme les branches et prévient quand le résultat a encore des conflits non réglés ; la légende des couleurs ne fait plus passer l'en-tête sur deux lignes ; la ligne qu'on glisse reste marquée, et sa poignée se voit au survol.
- **Aperçu des images** : en Fondu et en Rideau, les dimensions des deux images restent affichées ; un long nom de branche est coupé au lieu d'écraser la réglette.

- **Indexer, retirer ou abandonner au clic droit dans le diff** : sur une ligne, sa ligne ou son bloc ; dans un texte sélectionné à la souris, les lignes qu'il couvre.
- **Indexer par bloc ou par ligne avec « Ignorer les espaces » ou « Fichier entier »** : les boutons de bloc et la sélection de lignes restent là ; un bloc indexé emporte aussi ses changements d'espaces.
- **Arborescence des fichiers** : chaque dossier montre ses compteurs par type de modification (+ ajoutés, ~ modifiés, → renommés, − supprimés) au lieu d'un seul total.
- **Comptes GitHub / GitLab** : quand un compte ne se vérifie plus, la page Profils dit pourquoi : token refusé par la forge (avec sa réponse), token vide ou abîmé dans le trousseau, ou token d'un autre compte.
- **Activité des agents** : « Révéler » devient « Afficher », placé avant l'état pour que « fait » reste aligné ; le bandeau « … travaille dans ce dépôt » se ferme (jusqu'à la fermeture de GitGR).
- **Signaler un bug, proposer une amélioration** : le type se choisit en premier, d'un clic ; changer de type après avoir écrit garde le texte si on le souhaite ; l'envoi attend un titre et une description remplie. Échap sur une question posée par-dessus une fenêtre ne ferme plus aussi la fenêtre.
- **Agents** : la demande d'autorisation dit ce que l'agent veut faire et ce que son niveau d'accès permet, et propose « Jusqu'à la fermeture de GitGR » avant « Toujours » ; une action destructive est demandée au nom du dépôt, avec son verbe sur le bouton ; le journal et la pastille nomment les actions en mots ; « Couper l'accès » et le passage à « Tout, sans confirmation » s'annulent ; l'installation dans un agent se replie une fois servie.
- **Submodules et Git LFS** : un submodule en conflit peut garder le commit extrait dans le submodule ; « Voir les commits entre les deux » marche depuis n'importe quel commit ; un submodule pas initialisé s'initialise d'un clic et le bandeau dit ce qu'il fera ; états et diff écrits en toutes lettres ; « Télécharger » d'un fichier LFS montre sa taille.
- **Accueil** : refait en lanceur. La recherche a le focus en arrivant : on tape, ↓ ou Entrée, et le dépôt s'ouvre. Chaque dépôt tient sur une ligne avec son état aligné en colonnes (branche, ↑↓, fichiers en attente) ; la liste se parcourt aux flèches, Suppr retire un dépôt (avec « Annuler »).
- **Initialiser un dépôt** : depuis l'accueil, choisir un dossier (créé s'il n'existe pas) et la branche initiale ; le nouveau dépôt s'ouvre dans un onglet.
- **Glisser un dossier sur la fenêtre** : il s'ouvre comme par « Ouvrir » ; un dossier qui contient plusieurs dépôts les propose tous.
- **Signaler un bug, proposer une amélioration** : par le bouton en forme d'insecte de la barre de titre, à côté des notifications, par la palette de commandes (Ctrl+P) ou par Réglages › À propos. L'issue s'écrit dans GitGR ; avec un compte GitHub connecté elle part de l'app (compte au choix s'il y en a plusieurs), sinon « Continuer dans le navigateur » ouvre la page de GitHub, déjà remplie. Le modèle d'un bug donne la version de GitGR, le système et la version de Git, rien de personnel, et tout le texte se relit avant l'envoi.
- **Agents (serveur MCP)** : Claude Code, Cursor ou un autre agent peut faire commit, push, pull, checkout… par GitGR, avec le profil du dépôt (identité, signature, clé SSH, compte) et vos réglages. À activer dans Réglages › Agents, qui donne la commande à copier. Chaque dépôt est autorisé au premier appel, les actions destructives vous sont demandées, chaque action s'affiche, s'annule (Ctrl+Z) et reste dans le journal « Activité des agents ».
- **Agents : consigne à copier** : Réglages › Agents donne une phrase à mettre dans le CLAUDE.md (ou AGENTS.md) pour que l'agent passe toujours par GitGR plutôt que par git dans un terminal ; le serveur MCP le lui demande aussi.
- **Agents : la suite** : niveau d'accès propre à un dépôt (menu de l'onglet › Agents) ; un agent peut ouvrir une PR / MR, lire la CI, indexer quelques lignes d'un fichier et vous montrer un commit ou un diff dans GitGR ; il voit où en est son action, peut l'annuler, et plusieurs de ses actions avancent en même temps.
- **Phrases de passe** : celles des clés SSH sont gardées au choix dans le trousseau du système ou seulement dans la mémoire de GitGR (jamais écrites sur le disque, redemandées une fois par lancement, au premier usage). La question est posée à la première phrase de passe saisie ; modifiable dans Réglages › Sécurité. Les tokens des comptes GitHub / GitLab restent dans le trousseau.
- **Vocabulaire Git** : en français, l'interface dit push, pull, fetch, stage / unstage et merge au lieu de pousser, tirer, récupérer, indexer / retirer et fusionner. Pour revenir au français : Réglages › Apparence › « Vocabulaire Git en anglais ».
- **Groupes** : « Ajouter au groupe » › « Nouveau groupe » ouvre directement le nom du groupe en édition.
- **Raccourcis clavier** : ceux du graphe, de la barre latérale, du commit, du diff et de la résolution de conflits se changent aussi (Réglages › Raccourcis clavier) ; les infobulles et les aides montrent la combinaison choisie.
- **Notes de version** : les liens « Notes de version » et « Nouveautés » ouvrent la page des notes sur le site de GitGR, à la version concernée.
- **Submodules** : section « Submodules » dans la barre latérale avec l'état de chacun, bandeau pour mettre à jour ceux qui ne le sont pas, diff « abc → def » avec la liste des commits entre les deux, submodule ouvert dans un onglet juste après son parent, avec sa couleur et son profil (fil d'Ariane des dépôts parents, Alt+↑ pour revenir), Entrée sur un commit de la liste pour l'y retrouver, conflit sur un submodule réglé en gardant le commit d'un des côtés, clone avec les submodules.
- **HEAD détachée** : sur le commit d'une branche (cas habituel d'un submodule), un bandeau propose « Passer sur main (même commit) » ; la pastille de branche dit sur quel commit HEAD est détachée.
- **Git LFS** : les fichiers rangés avec Git LFS s'affichent comme le fichier lui-même (taille, image) au lieu de leur pointeur, avec « Télécharger » quand ils ne sont pas encore là ; clic droit sur un fichier : « Suivre les fichiers *.ext avec Git LFS » ; un bandeau prévient quand le dépôt utilise Git LFS et qu'il n'est pas installé.
- **Rebase interactif** : une plage qui contient des merges peut être rejouée ; les merges sont gardés avec la forme des branches, et les commits d'une branche fusionnée se réordonnent, se renomment, se réunissent ou se retirent dans leur branche. Une branche fusionnée plusieurs fois est prise en charge.

### Corrections

- **Auto-stash** : quand une opération échoue et que les modifications mises de côté ne peuvent pas revenir, le message le dit : elles restent dans la pile des stashes.
- **Nouveau tag** : choisir la version suivante d'un clic puis cliquer à côté de la fenêtre ne la ferme plus en perdant ce choix.
- **Préfixe des branches d'issue** : un préfixe qui donnerait des noms de branche invalides est refusé dans les réglages ; un préfixe sans « / » (`issue-`) relie bien la branche à son issue.
- **Fenêtres ouvertes depuis un menu** (nouveau tag, bisect, PR / MR) : à la fermeture, le focus revient à ce qui avait ouvert le menu.
- **Commentaires d'un compte supprimé** : ils sont signés « Compte supprimé » au lieu de « ? ».

- **Diff** : Ctrl+A sélectionne tout le code du diff, et seulement lui ; la copie (Ctrl+C, texte sélectionné à la souris) ne garde que le code, sans numéros de ligne ni « Ajout, ligne N : ».
- **Diff** : côte à côte, une sélection qui commence sur l'en-tête d'un bloc se copie aussi.
- **Diff** : les boutons « Copier » copient le code du fichier ou du bloc ; le diff au format patch reste au clic droit sur le fichier (« Copier le diff »).

## [0.5.3] — 2026-12-03

### Nouveautés et améliorations

- **Onglets** : clic droit › « Icône… » pour donner à un dépôt ou un groupe une image (fichier local ou avatar du dépôt) à la place de sa pastille ; l'image est copiée dans GitGR, l'original peut être supprimé.
- **PR / MR, issues et releases** : les blocs de code sont colorés selon leur langage (Terraform, JavaScript, Java, Python, YAML, SQL, diff…) et les sections `<details>` s'affichent repliées, à ouvrir d'un clic ou au clavier.

### Corrections

- **Blame** : un fichier de plusieurs milliers de lignes s'ouvre aussitôt et se parcourt au clavier sans saccade.
- **Diff** : « Annoter » ne ralentit plus le déplacement dans un long diff.

## [0.5.2] — 2026-12-02

### Nouveautés et améliorations

- **Commit** : case « Ignorer les hooks » pour commiter et merger sans lancer les hooks (`--no-verify`), mémorisée par dépôt.
- **Push** : la pastille et la liste « Ce qui part au push » comptent aussi les commits d'une branche pas encore poussée.
- **Graphe** : clic droit sur une branche ou un tag › « Mettre en avant ses commits dans le graphe » ; les autres sont estompés.
- **Diff** : les très longs diffs s'affichent d'office et défilent sans ralentir.
- **Pages CI, PR, issue, release** : filtres et boutons suivent le titre au lieu d'être rejetés à droite sur un grand écran ; F5 relit aussi la page ouverte.
- **Barre latérale** : un token expiré ou révoqué s'affiche en rouge dans les sections PR / MR, Issues, CI et Releases, et un clic mène aux comptes ; le dossier de la branche courante est en bleu.
- **Relecture de PR / MR** : les images modifiées s'affichent avant / après.
- **Bisect** : le bandeau liste les commits marqués ; un clic va au commit.
- **Conflits** : une ligne du résultat se déplace en glissant son numéro.
- **Indexation** : indexer le fichier qu'on relit ouvre le suivant.
- **Stash** : la fenêtre « Stash… » s'ouvre avec tous les fichiers cochés.

### Corrections

- **macOS et Linux** : les hooks git (husky…) trouvent `npm`, `node` et les autres outils quand GitGR est lancée depuis le Finder ou le menu des applications.
- **Conflits et rebase interactif** : glisser une ligne à la souris marche sous Windows.
- **Diff** : le texte des lignes ajoutées ou supprimées se sélectionne et se copie.
- **Filtre par auteur** : un auteur sans e-mail est retrouvé par son nom.

## [0.5.1] — 2026-12-01

### Nouveautés et améliorations

- **Site** : git.gaetanraynaud.fr présente GitGR, propose l'installateur de votre système et liste les nouveautés de chaque version.
- **Barre latérale** : le dossier qui contient la branche courante (`feature/`, `fix/`…) prend la couleur de la branche dans le graphe, même replié.

### Corrections

- **macOS** : Échap ferme une fenêtre ou un menu sans faire sortir du plein écran ; boutons rouge / jaune / vert centrés dans la barre.

## [0.5.0] — 2026-12-01

### Nouveautés et améliorations

- **Releases** : un clic dans la section « Releases » ouvre la release dans GitGR : notes, tag et commit, auteur, fichiers joints (taille et téléchargements chez GitHub) et commits depuis la release précédente. On y modifie le nom, les notes, le brouillon ou la pré-version, on publie un brouillon ou on supprime la release.
- **Relecture de PR / MR** : commentaires sur une ligne supprimée ou sur plusieurs lignes, mis en attente puis envoyés d'un coup par « Terminer la relecture », comme sur GitHub, avec un message et la décision (commenter, approuver, demander des changements). Les commentaires en attente sont gardés au redémarrage ; un « + » au survol d'un numéro de ligne (ou la touche C) ouvre la saisie.
- **PR / MR** : création depuis une branche qui n'est pas la courante (clic droit, glisser-déposer), et vers un dépôt qui n'est pas un remote, comme le dépôt d'origine d'un fork.
- **Checks et écran CI** : le détail d'un job (étapes, journal, recherche, relance) s'ouvre à côté de la liste, jobs rangés par état, relance des jobs en échec d'un clic, commit de l'exécution affiché ; Échap revient du journal à la liste.
- **Pipelines GitLab** : « Lancer… » propose les paramètres `spec:inputs` du `.gitlab-ci.yml`.
- **Dossier de projets** : ouvrir un dossier qui n'est pas un dépôt Git propose les dépôts de ses sous-dossiers, ouverts ensemble dans un groupe à son nom.
- **Branches disparues du serveur** : « Supprimer les branches disparues du serveur… » (clic droit sur la section Local ou sur une de ces branches, palette de commandes) les supprime d'un coup, après confirmation pour celles qui ne sont pas fusionnées.
- **Graphe** : colonnes Graphe et Message réglables à la souris ou au clavier ; l'infobulle du titre d'un commit montre ses liens (#12, !12, adresses, SHA), cliquables.
- **macOS** : fenêtre native, avec les boutons rouge / jaune / vert et le plein écran.
- **Accueil** : la version de GitGR s'affiche en bas à droite ; un clic ouvre « À propos ».

## [0.4.0] — 2026-11-29

### Nouveautés et améliorations

- **CI** : un écran liste les exécutions GitHub Actions ou les pipelines GitLab du dépôt, filtrés par branche, état ou workflow, avec le numéro de chacune. Un clic sur une exécution ouvre ses jobs, ses étapes et son journal en couleurs (avec recherche) ; on relance un job, annule une exécution ou lance un workflow / un pipeline à la main. L'état de la CI apparaît aussi dans le graphe, les détails d'un commit et une section « CI » de la barre latérale.
- **Issues GitHub / GitLab** : une section de la barre latérale les liste (les vôtres, mentionné, étiquette, jalon, fermées) et une issue s'ouvre à la place du graphe pour la lire, commenter, fermer, assigner, modifier ou supprimer. Création depuis GitGR avec les modèles du dépôt ; « Créer une branche… » depuis une issue, et la PR / MR de cette branche propose « Closes #12 ».
- **PR / MR** : bouton « PR » / « MR » dans la barre d'outils, commentaires sur une ligne du diff et fils de relecture affichés dans le diff, équipes GitHub comme relecteurs, choix du modèle quand le dépôt en a plusieurs, branches cibles triées (par défaut, récentes, puis alphabétique). Publier et Créer une PR / MR disent avec quel compte ou quelle clé GitGR agit, et proposent d'associer au remote un profil qui a un compte sur GitHub ou GitLab.
- **Releases** : une section de la barre latérale liste celles du dépôt, et « Créer la release… » au clic droit d'un tag la crée sur GitHub ou GitLab, avec des notes préparées à partir des PR / MR et des commits depuis le tag précédent.
- **Rebase interactif visuel** : au clic droit d'un commit, réordonnez les commits à rejouer (glisser-déposer ou Alt+↑ / ↓) et choisissez pour chacun garder, renommer, modifier, réunir ou retirer. GitGR prévient avant de réécrire des commits déjà poussés.
- **Bisect visuel** : marquez un commit mauvais puis un plus ancien bon, et GitGR guide jusqu'au premier mauvais commit (Bon, Mauvais, Passer). Le mode automatique lance une commande de test sur chaque commit ; des termes au choix (« ancien » / « nouveau ») servent à chercher autre chose qu'un bug.
- **Worktrees** : « Créer un worktree… » au clic droit d'une branche ou d'un commit ouvre une autre copie de travail dans un onglet. Une section de la barre latérale les liste (ouvrir, verrouiller, supprimer, nettoyer), et le graphe marque les branches extraites ailleurs.
- **Groupes de dépôts** : rassemblez les dépôts d'un même projet dans un seul onglet, avec une deuxième barre pour ses dépôts (Alt+1…9), fetch et pull du groupe d'un clic.
- **Conflits** : nouvelle vue en trois panneaux (notre version, résultat, l'autre version), alignés et défilant ensemble, avec les modifications sans conflit déjà appliquées et une résolution automatique quand les deux côtés touchent des mots différents. Les fichiers binaires ou supprimés d'un côté se règlent aussi, et la résolution s'ouvre dès qu'une opération s'arrête sur un conflit, puis passe au fichier suivant.
- **Diff** : annotations en marge (qui a écrit chaque ligne, Ctrl+Alt+B), fichier entier, « Ignorer les espaces », aperçu des images (côte à côte, fondu, rideau) et « Copier le diff » au format patch partout.
- **Graphe** : filtre par auteur, commits d'un fichier ou d'un dossier mis en avant, branches récentes sous le nom de la branche courante (Ctrl+Maj+O), menu sur la ligne « Modifications en cours » ; la sélection reste en place quand l'historique se recharge.
- **Historique et recherche** : l'historique d'un fichier et la recherche dans les modifications passent en deux volets (la liste, et le diff qui suit), l'historique compare deux versions d'un fichier, et le blame garde la ligne regardée quand on remonte dans le temps.
- **Palette de commandes (Ctrl+P)** : toutes les actions au même endroit avec une recherche floue — commit sélectionné, fichier ouvert, stash, bisect, worktrees, thème, profil… —, les dernières commandes en tête.
- **Raccourcis clavier** : leur liste (F1), et ceux de la barre d'outils et de l'app se changent dans les Réglages.
- **Glisser-déposer** : glisser des commits sur une branche fait le cherry-pick sans la checkout, et les branches distantes se glissent aussi (merge, rebase, PR / MR).
- **Éditeur des fichiers** (Réglages › Git) : « Ouvrir dans l'éditeur » au clic droit d'un fichier, à la bonne ligne depuis un diff ou le blame.
- **Fetch** : les onglets non affichés et les dépôts de l'accueil sont récupérés en arrière-plan, et une commande réseau longue affiche sa durée avec « Annuler ».
- **Stash** : un clic le sélectionne comme un commit, ses fichiers et ses actions dans le panneau de droite.
- **Signature** : les tags annotés sont signés comme les commits, et les détails d'un commit disent si sa signature est vérifiée et par qui.
- **Tags** : le nom proposé est la version suivante du dernier tag (correctif, mineure ou majeure d'un clic).
- **Couleur d'une branche** directement depuis son clic droit, et un champ « Filtrer » dans les menus à longue liste.
- **Cloner depuis GitHub** : une organisation qui cache ses dépôts au token est nommée, avec ce qu'il faut faire.
- **GitHub / GitLab** : GitGR ménage la limite de requêtes de vos comptes (lectures redemandées seulement si quelque chose a changé, requêtes une à une, pause dès que GitHub ou GitLab l'annonce) et ralentit le suivi d'une CI qui ne bouge pas, jusqu'à s'arrêter quand la fenêtre est cachée ou que vous êtes absent.
- **Moins de confirmations** : supprimer une branche locale fusionnée ou déplacer une branche se fait tout de suite, avec « Annuler (Ctrl+Z) » ; les profils s'enregistrent tout seuls ; « Abandonner » remplace « Annuler » pour jeter des modifications. Les erreurs proposent quoi faire (Réessayer, Profils et comptes…, Pull puis push), et la zone de commit dit avec quelle identité git va commiter.
- **Interface** : refonte des écrans et des menus — tout se fait au clavier (une tabulation par liste, flèches, Maj+F10 pour les menus, focus rendu à la fermeture), une action grisée dit pourquoi, une erreur garde ce qui était affiché avec « Réessayer », les lecteurs d'écran sont pris en charge, et les deux thèmes sont plus lisibles. Réglages et profils sont rangés en sections.

### Corrections

- **Réseau** : un serveur qui ne répond plus pendant une minute fait échouer un clone, un fetch, un pull ou un push au lieu de le laisser bloqué.
- **Signature GPG** : un commit, un merge, un rebase, un cherry-pick ou un revert ne s'arrête plus quand gpg-agent démarre encore.
- **Diff très long** (plus de 5 000 lignes) : il ne fige plus la fenêtre ; « Afficher quand même » le montre.
- **Onglets** : quand ils sont nombreux, les onglets et le « + » ne disparaissent plus.

## [0.3.1] — 2026-11-24

- Remotes en HTTPS : le token du compte GitHub / GitLab du profil du remote sert à fetch, pull, push et clone (avant, seuls les identifiants enregistrés dans Git étaient essayés, d'où « Authentification refusée »).

## [0.3.0] — 2026-11-24

- Résolution des conflits dans GitGR (bouton « Résoudre » d'un fichier en conflit) : chaque bloc avec ses deux côtés et un peu de contexte, lignes colorées (ajoutée, modifiée, supprimée), une case par ligne pour composer le résultat dans l'ordre des clics, choix rapides (A, B, A puis B, B puis A), résultat modifiable à la main (Alt+↑ / Alt+↓ pour déplacer des lignes), et le fichier résultant entier en bas. « Enregistrer » écrit le fichier et le marque résolu.
- Historique d'un fichier (clic droit sur un fichier) : les commits qui l'ont modifié, renommages suivis, avec le diff de chacun.
- Blame d'un fichier : le commit de chaque ligne, au commit choisi ou sur la copie de travail, couleur selon l'âge des lignes, et « Blame avant ce commit » pour remonter.
- Tags : créer un tag (léger ou annoté) sur un commit, le pousser, le supprimer ici et / ou sur le remote.
- Recherche dans le graphe (Ctrl+F) par message, auteur ou SHA ; les résultats de « Chercher dans les modifications » peuvent y être mis en évidence (F3 pour passer de l'un à l'autre).
- Sélecteur rapide de dépôts (Ctrl+E), avec recherche floue.
- Onglets : une marque sur la pastille signale des fichiers pas encore commités ou des commits à pousser / tirer.
- Accueil : branche, commits à pousser / tirer et fichiers pas encore commités de chaque dépôt récent.
- Glisser une branche sur une autre : merge, rebase ou PR / MR. Glisser une sélection de commits sur une branche : cherry-pick du lot.
- Auto-stash réglable par dépôt (clic droit sur l'onglet).

## [0.2.0] — 2026-11-23

- Barre du bas : date du dernier fetch.
- Annuler / rétablir (Ctrl+Z / Ctrl+Y, ou les boutons de la barre d'outils) la dernière opération : commit, checkout, branche créée ou supprimée, pull, merge, rebase, cherry-pick, reset… Les modifications en cours sont gardées.
- Glisser un commit du graphe sur une branche : cherry-pick dessus, reset de la branche courante, ou déplacement d'une autre branche sur ce commit.
- Menu contextuel d'une branche bien plus complet : pull (avance rapide) et push d'une branche sans y passer, branche suivie à choisir, merge dans la branche courante et rebase de la courante dessus, reset de la courante (soft / mixed / hard), cherry-pick et revert de son commit, suppression de la locale et de la distante en une fois. Les actions impossibles sont grisées avec la raison.

## [0.1.3] — 2026-11-23

- Aucun changement fonctionnel : version qui sert à vérifier la mise à jour silencieuse (téléchargement en arrière-plan, installation à la fermeture) depuis la 0.1.2.

## [0.1.2] — 2026-11-23

- Mises à jour silencieuses : la nouvelle version se télécharge en arrière-plan et s'installe à la fermeture de GitGR, sans rien à faire ni interruption. « Redémarrer maintenant » pour l'installer tout de suite ; une case des Réglages pour revenir à l'annonce seule.
- Barre du bas : un clic sur le dossier du dépôt l'ouvre dans l'explorateur, un clic sur origin ouvre la page du dépôt dans le navigateur.

## [0.1.1] — 2026-11-23

- Aucun changement fonctionnel : version qui sert à vérifier la mise à jour automatique depuis la 0.1.0.

## [0.1.0] — 2026-11-23

Première version publique.

- Graphe des commits de tous les dépôts ouverts en onglets, détails et diff (en ligne ou côte à côte).
- Copie de travail : indexation par fichier, bloc ou ligne, commit, amend, stash.
- Branches et réseau : checkout avec auto-stash, fetch / pull / push, plusieurs remotes.
- Profils : identité Git, clé SSH et signature des commits par profil, appliqués par dépôt et par remote.
- Comptes GitHub et GitLab (y compris auto-hébergés) : clone depuis la liste, publication d'un dépôt, pull / merge requests, notifications.
- Mises à jour automatiques (installateur Windows, AppImage) ; les paquets deb / rpm passent par le gestionnaire de paquets.
