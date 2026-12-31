# Changelog

Les changements de chaque version de GitGR. Chaque PR ajoute ses lignes sous « Non publié »
(« Nouveautés et améliorations » ou « Corrections ») ; le workflow « Nouvelle version » en fait
la section de la version, et ce texte devient les notes de la release GitHub et la page « Changelog » du
site, qu'ouvre l'app.

## Non publié

### Nouveautés et améliorations

- **Merge et rebase** : le menu d'une branche, et celui du glisser-déposer, disent avant de lancer s'il y aura des conflits, dans quels fichiers et, pour un rebase, à quel commit.
- **Ajouter à un commit** : clic droit sur un commit de la branche › « Ajouter le stagé à ce commit », aussi dans la palette. Vos fichiers ne changent pas ; en cas de conflit, GitGR dit avec quel commit et propose de le résoudre, sans rien changer avant votre accord. « Ajouter le stagé à un commit… » propose lequel, d'après les lignes modifiées.
- **Menu d'un commit** : plus court. Tag et worktree passent dans « Créer ici » ; export, lien et bisect dans « Plus » (les verdicts en sortent pendant un bisect). « Commits de … » s'ouvre par un clic droit sur le nom de l'auteur, dans le graphe ou les détails du commit.
- **Menu d'une branche** : plus court. « Checkout » est au premier niveau ; les suppressions, la pile et le reste (branche suivie, worktree, CI, couleur, cherry-pick, revert…) passent dans « Supprimer », « Pile de branches » et « Plus ».
- **Branches empilées** : un rebase déplace aussi les branches du dessous (case cochée d'office). Quand une branche est réécrite (amend, message, squash, rebase…), GitGR propose de rejouer celles du dessus, sans toucher à vos fichiers.
- **Pusher la pile** : au clic droit sur une branche › « Pile de branches », pushe toutes les branches empilées avec elle après une seule confirmation, en forçant seulement où il le faut, et crée si vous le voulez les PR / MR qui manquent, chacune vers la branche du dessous.
- **Sortir de la pile** : une fois une branche mergée (même par un squash), rejoue celles du dessus sans ses commits et change la cible de leur PR / MR ; proposé après un merge fait dans GitGR, sinon au clic droit sur la branche › « Pile de branches ».
- **Travail perdu** : retrouver un stash supprimé ou les commits d'une branche supprimée, voir leurs fichiers et les récupérer (palette de commandes, ou depuis le reflog).
- **Alerte avant un commit** : si le stagé contient une clé privée, un token, un fichier `.env` ou un gros fichier hors LFS, GitGR montre où et propose de le retirer. Un agent, lui, est refusé.
- **Co-auteurs** : « Co-auteurs », dans la zone de commit, propose les auteurs du dépôt et ajoute au message les lignes `Co-authored-by` que GitHub et GitLab affichent.
- **Patchs** : exporter un ou plusieurs commits dans un fichier `.patch`, et en appliquer un en le déposant sur la fenêtre (ou clic droit sur l'onglet du dépôt) : ses commits sont recréés, ou seulement les changements des fichiers. L'export prévient si un message de commit doit être coupé à l'import.
- **Conflits déjà réglés** : un conflit qui se présente de nouveau revient résolu comme la dernière fois, à relire avant d'enregistrer (clic droit sur l'onglet du dépôt › « Réutiliser les résolutions de conflit »).
- **Suggestions de code** : dans une PR / MR, proposer un changement depuis une ligne ou une plage du diff (« Suggérer un changement »), et appliquer d'un clic celui d'un relecteur, par un commit ajouté à la branche sur le serveur.
- **Depuis ma relecture** : l'onglet Fichiers d'une PR / MR peut ne montrer que ce qui a changé depuis votre dernière relecture, même après un rebase ou un push forcé.
- **Fichiers « vus » d'une PR / MR** : une case par fichier (Espace dans la liste), décochée quand le fichier change. Sur GitHub, ce sont les cases « Viewed » du site ; sur GitLab, elles sont gardées sur l'ordinateur.
- **Relire le travail d'un agent** : ses commits d'une branche en un seul diff, à garder, réunir en un commit ou retirer (« Relire » dans son message, ou palette de commandes).
- **Agents** : ce qu'un agent a fait pendant que GitGR était fermé s'annule à la réouverture (Ctrl+Z), si le dépôt n'a pas bougé depuis.
- **Agents** : le serveur MCP de GitGR fournit son icône, pour les agents qui l'affichent.

### Corrections

- **Conflits** : annuler un merge ou un rebase referme la résolution de conflit restée ouverte.
- **Auto-stash** : quand une opération s'arrête sur des conflits, le message dit de réappliquer le stash à la fin, et plus de le supprimer.
- **Agents** : le bouton « Annuler » du message d'un agent n'apparaît plus après une action qui ne s'annule pas (fetch, stage…), où il annulait l'action d'avant.

## [1.4.0] — 2026-12-28

### Nouveautés et améliorations

- **Agents** : un agent peut lire, commiter et pousser même quand GitGR est fermé, dans les dépôts autorisés « Toujours » et avec leur profil. Ce qui demande votre accord ou une phrase de passe attend que vous ouvriez GitGR.
- **Agents** : les demandes de confirmation disent exactement ce qui sera fait (fichiers, branche, commit, paramètres), et rien n'est fait si cela change avant votre réponse. Annuler une opération en cours et relancer un job de CI demandent maintenant votre accord.
- **Dépôts reçus** : un dossier reçu avec son `.git` (archive, partage) dont la configuration lance des commandes n'est plus ouvert sans votre accord : GitGR les montre d'abord.
- **Ouvrir un fichier** : un programme ou un script du dépôt demande confirmation avant d'être lancé.
- **PR / MR** : le compte est toujours affiché à côté du nom, l'approbation de quelqu'un qui ne peut pas écrire dans le dépôt est signalée, et GitGR prévient avant le merge quand des relectures, des discussions ou des checks n'ont pas pu être affichés.
- **Worktrees et submodules** : sans profil choisi, ils prennent celui de leur dépôt principal ou parent, y compris pour les agents. Un worktree suit aussi l'auto-stash, « Ignorer les hooks » et « Pousser après le commit » de son dépôt principal.

### Corrections

- **Sécurité des dépôts** : un dépôt piégé ne peut plus lancer ses commandes depuis un sous-dossier, faire écrire GitGR hors du dépôt par un lien symbolique, ni falsifier l'historique d'un fichier ou masquer un changement dans un diff.
- **Sécurité des PR / MR** : merger ou approuver porte sur le commit affiché ; si un autre a été poussé entre-temps, GitGR le dit. Un tag nommé comme la branche cible ne peut plus cacher des commits.
- **Sécurité des comptes** : la phrase de passe d'une clé SSH n'est donnée qu'à ssh et n'est plus lisible par d'autres programmes ; le token d'un compte n'est plus envoyé en clair pour charger un avatar.
- **Sécurité des agents** : un agent ne peut plus lire un fichier hors du dépôt autorisé. Couper son accès ou baisser son niveau arrête aussi les actions en attente.
- **Mises à jour** : elles sont compilées et signées sans outil tiers, et des bibliothèques sont mises à jour pour corriger des failles connues.
- **Agents** : un push, un merge, un rebase ou un reset est refusé si la branche courante a changé entre-temps, le stash supprimé est toujours celui désigné, et un `reset --hard` est toujours confirmé au niveau « Actions courantes ».
- **Signature** : un squash, et un cherry-pick vers une autre branche sans basculer dessus, signent leurs commits quand le profil ou Git le demande.
- **Profils** : « Écrire l'identité dans .git/config » ne laisse plus la signature d'un autre profil entre un worktree et son dépôt principal ; un push ou un commit de groupe vérifie le profil de chaque dépôt.
- **Comptes** : un compte GitHub / GitLab qu'on vient de connecter sert tout de suite aux fetch, pull et push en HTTPS, sans redémarrer GitGR.
- **Bisect** : interrompre un bisect automatique ne marque plus « mauvais » le commit en cours de test, et le bisect peut toujours être terminé ensuite.
- **Submodules et conflits** : retirer un submodule ou régler un conflit ne touche que l'élément choisi, même si son nom ressemble à un motif.
- **Erreurs** : une actualisation de PR / MR ou d'issues, ou une relance de jobs, qui échoue est signalée ; une branche ou un tag disparu et un stash introuvable sont expliqués, au lieu d'un code technique.
- **Graphe** : l'infobulle d'un titre de commit s'affiche aussi pendant le défilement et n'empêche plus de cliquer ou de glisser le commit qu'elle recouvre.

## [1.3.3] — 2026-12-27

### Nouveautés et améliorations

- **Agents** : un agent peut pousser un tag. Un tag déjà présent sur le remote n'est jamais écrasé.

## [1.3.2] — 2026-12-24

### Nouveautés et améliorations

- **Clone léger** : un dépôt cloné avec « Historique récent seulement » le signale, et « Récupérer tout l'historique » télécharge les commits manquants.

### Corrections

- **Signature GPG** : sous Windows, la vérification des clés du compte et la liste des clés GPG ne restent plus bloquées après un arrêt brutal de gpg-agent.

## [1.3.1] — 2026-12-23

### Nouveautés et améliorations

- **Agents** : en autorisant un agent sur un dépôt, vous pouvez autoriser du même coup les autres dépôts de son groupe, tous ses worktrees (présents et à venir) et, depuis un worktree, le dépôt principal. « Couper l'accès » vaut aussi pour les worktrees autorisés ainsi.

## [1.3.0] — 2026-12-18

### Nouveautés et améliorations

- **Groupes** : nouvelles actions sur les dépôts cochés d'un groupe — créer la même branche partout (depuis la branche courante de chacun), basculer sur une branche du même nom (locale, sinon celle du remote), tout indexer, et commiter le même message.
- **Mises à jour** : GitGR cherche une nouvelle version toutes les heures, plus seulement au démarrage. Une version en attente est signalée à côté du numéro de version, en bas à droite ; un clic l'installe et redémarre GitGR.
- **Pied de page** : le numéro de version de GitGR est affiché en bas à droite d'un dépôt, comme à l'accueil ; les Réglages et les Profils ont le même pied de page que l'accueil.
- **Stashes** : un double-clic sur un stash, dans le graphe ou le panneau de gauche, le réapplique et le retire (gardé en cas de conflit).
- **Panneau de gauche** : la branche courante est marquée d'un trait au bord de sa ligne, plus d'un point qui se confondait avec la couleur des branches.

## [1.2.0] — 2026-12-16

### Nouveautés et améliorations

- **Liens GitGR** : « Copier le lien GitGR » sur une PR / MR, une issue, une exécution de CI ou un commit donne un lien à partager ; il ouvre le même élément dans GitGR chez la personne qui clique, ou propose de cloner le dépôt.
- **Groupes** : « Push du groupe », dans le menu d'un groupe et la palette, pousse la branche courante de chaque dépôt.
- **Panneau de gauche** : la hauteur de ses sections est propre à chaque dépôt, et s’applique avec le reste aux autres dépôts du groupe.

### Corrections

- **Push** : un push refusé par GitHub faute du droit « workflow » sur le token le dit clairement, avec un accès aux profils et comptes.

## [1.1.0] — 2026-12-15

### Nouveautés et améliorations

- **CI** : « Me prévenir à la fin » suit une exécution ou un job en cours ; une notification vous prévient quand c’est fini, même GitGR réduit, et un clic ouvre l’exécution. Les jobs manuels de GitLab se lancent depuis les exécutions de CI et l’onglet Checks d’une MR.
- **Agents et CI** : un agent peut relancer, lancer ou annuler une exécution, et en attendre la fin. Lancer et annuler vous sont demandés, sauf au niveau « Tout, sans confirmation ».
- **Message d’un commit** : il se modifie depuis le menu du commit ou le crayon de ses détails, pour tout commit de la branche courante.
- **Menu d’une branche** : « Merge de main dedans » merge la branche courante dans celle qu’on a choisie.
- **Groupes** : les sections masquées ou repliées du panneau de gauche d’un dépôt s’appliquent aux autres dépôts de son groupe, par un clic droit.
- **Pull et Push** : cliquer sur le badge lance le pull ou le push ; « Voir les commits… » s’affiche à son survol.

### Corrections

- **Confirmations** : une question d’un dépôt ne s’affiche plus sur l’onglet d’un autre ; elle attend le sien, et un message permet d’y aller.
- **Barre d’outils** : les boutons ne se décalent plus pendant un fetch, un merge…
- **Mac** : macOS ne suspend plus GitGR quand il reste longtemps caché, ce qui pouvait laisser une miniature grise.

## [1.0.0] — 2026-12-14

### Nouveautés et améliorations

- **Agents (serveur MCP)** : Claude Code, Cursor ou un autre agent fait commit, push, pull, checkout, PR / MR… par GitGR, avec le profil du dépôt (identité, signature, clé SSH, compte). À activer dans Réglages › Agents, qui donne la commande et la consigne à copier. Chaque dépôt est autorisé au premier appel (niveau d'accès propre à chaque dépôt), les actions destructives vous sont demandées avec un décompte avant le refus automatique, et chaque action s'affiche, s'annule et reste dans le journal « Activité des agents ».
- **Submodules** : section dans la barre latérale avec l'état de chacun, mise à jour, ajout, retrait, changement d'URL ou de branche suivie ; diff « abc → def » avec les commits entre les deux ; submodule ouvert dans un onglet à côté de son parent (Alt+↑ pour revenir) ; conflit réglé en gardant un des commits ; clone avec les submodules.
- **Git LFS** : les fichiers LFS s'affichent comme le fichier lui-même (taille, image), avec « Télécharger » ; suivre ou ne plus suivre un type de fichier, verrouiller un fichier, retirer un verrou ; un bandeau prévient quand Git LFS manque.
- **Rebase interactif** : une plage avec des merges se rejoue en gardant la forme des branches ; plusieurs commits se choisissent ensemble pour la même action ou un déplacement en bloc ; l'identité et la signature des commits recréés sont dites avant de lancer.
- **Accueil** : refait en lanceur, au clavier : on tape, Entrée, et le dépôt s'ouvre ; une ligne par dépôt avec son état. On y initialise aussi un nouveau dépôt, et un dossier glissé sur la fenêtre s'ouvre (tous les dépôts qu'il contient sont proposés).
- **Signaler un bug, proposer une amélioration** : depuis la barre de titre, la palette ou Réglages › À propos ; l'issue s'écrit dans GitGR et part avec votre compte GitHub, ou s'ouvre déjà remplie dans le navigateur.
- **Phrases de passe** : gardées au choix dans le trousseau du système ou seulement en mémoire (redemandées une fois par lancement) ; une phrase fausse est redemandée.
- **Comptes GitHub / GitLab** : un compte qui ne se vérifie plus dit pourquoi (token refusé, vide, d'un autre compte), et un token sans un droit nécessaire est signalé dès la connexion.
- **Profils** : le profil par défaut d'un groupe s'applique aussitôt à ses dépôts sans profil ; deux dépôts du même nom se distinguent par leur profil sur l'onglet.
- **Remotes et réseau** : fetch d'un seul remote ; pull d'une autre branche distante dans la branche courante ; deux remotes du même hôte SSH présentent chacun leur clé ; clone léger (historique récent, une seule branche).
- **PR / MR** : depuis un fork, le dépôt d'origine est la cible proposée ; le bouton de la barre d'outils mène à la PR / MR déjà ouverte (Ctrl+Maj+R) ; les modèles se choisissent et se défont sans perdre « Closes #12 ».
- **Issues** : jalon choisi à la création et à la modification ; filtres de la barre latérale plus lisibles ; « Fermer l'issue » proposée avant de la supprimer.
- **CI** : les pastilles d'un commit ouvrent ses jobs et son journal dans GitGR ; dans le journal, mot trouvé surligné, étapes au clavier et « Copier l'étape ».
- **Releases** : aperçu des notes en Markdown ; une release déjà créée pour le tag est signalée, et le tag déjà sur le remote n'est pas repoussé.
- **Notifications du système** : un clic ouvre la PR / MR ou l'issue annoncée.
- **Indexation** : quelques lignes d'un fichier non suivi s'indexent ; clic droit dans le diff pour indexer, retirer ou abandonner une ligne, un bloc ou la sélection ; les blocs restent indexables avec « Ignorer les espaces » ou « Fichier entier ».
- **Stash** : GitGR prévient avant d'appliquer un stash qui entrera en conflit ; un fichier du stash se restaure seul.
- **Résolution de conflits** : Ctrl+Z défait un déplacement de lignes ; un fichier supprimé d'un côté montre ce que l'autre côté a changé.
- **Annuler / Rétablir** : un clic droit montre toutes les opérations annulables, et en choisir une annule jusqu'à elle.
- **Graphe** : la date donne aussi l'heure au-delà d'une semaine ; Alt+Début ramène au commit extrait ; la couleur de chaque branche est reprise dans la barre latérale et la palette ; un bandeau propose de quitter une HEAD détachée pour la branche du même commit.
- **Bisect** : Alt+G, Alt+B et Alt+S marquent le commit à tester ; avec vos termes, les marques ne sont plus vertes et rouges.
- **Palette de commandes** : mots-clés et alias git (« co », « ci »), lettres trouvées soulignées, actions destructives en rouge.
- **Raccourcis clavier** : tous ceux du graphe, du diff, du commit et des conflits se changent ; une combinaison déjà prise s'échange d'un appui sur Entrée.
- **Vocabulaire Git** : en français, l'interface dit push, pull, fetch, stage et merge ; Réglages › Apparence pour revenir aux mots français.
- **Aperçu d'image** : taille réelle (1:1), petites images agrandies sans flou, dimensions gardées en Fondu et en Rideau.
- **Notes de version** : les liens ouvrent la page des notes sur le site, à la bonne version.
- **Interface** : refonte de la plupart des écrans et des menus — tout se fait au clavier, les lecteurs d'écran disent l'état et les raisons des boutons grisés, les listes longues se parcourent sans perdre l'option active, les fils de relecture du diff et la résolution de conflits sont plus clairs.

### Corrections

- **Diff** : Ctrl+A et la copie ne prennent que le code (sans numéros de ligne), même depuis l'en-tête d'un bloc ; « Copier » copie le code, le patch reste au clic droit.
- **Auto-stash** : quand les modifications mises de côté ne peuvent pas revenir après un échec, le message le dit : elles restent dans la pile des stashes.
- **Nouveau tag** : cliquer à côté de la fenêtre ne la ferme plus en perdant la version choisie.
- **Préfixe des branches d'issue** : un préfixe invalide est refusé, et un préfixe sans « / » relie bien la branche à son issue.
- **Fenêtres ouvertes depuis un menu** : à la fermeture, le focus revient à ce qui avait ouvert le menu.
- **Commentaires d'un compte supprimé** : signés « Compte supprimé » au lieu de « ? ».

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
