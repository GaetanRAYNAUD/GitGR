# Changelog

Les changements de chaque version de GitGR. Chaque PR ajoute ses lignes sous « Non publié » ;
le workflow « Nouvelle version » en fait la section de la version, et ce texte devient les
notes de la release GitHub (et celles que l'app affiche à la mise à jour).

## Non publié

- GitHub / GitLab : GitGR ménage davantage la limite de requêtes de vos comptes. Les requêtes d'un même compte partent une à une, une pause est prise dès que la forge annonce la dernière requête permise ou sa limite secondaire, et le suivi d'une CI en cours ralentit tant que rien ne bouge (jusqu'à toutes les 5 min) et s'arrête quand la fenêtre est cachée ou que vous êtes absent depuis 15 min.

- CI : si la lecture des workflows d'une branche échoue, « Lancer un workflow » dit pourquoi au lieu d'annoncer qu'aucun workflow ne se lance à la main.

- Sélecteurs à longue liste (branches…) : un champ « Filtrer » en tête du menu ; tapez pour ne garder que les choix qui contiennent le texte, Entrée prend le premier.

- CI : « Lancer… » (écran des exécutions, section « CI », palette) lance un workflow GitHub à la main (ceux qui ont le déclencheur `workflow_dispatch`, avec leurs paramètres) ou un pipeline GitLab (avec des variables), sur la branche choisie.

- CI : les commits qui ont des exécutions récentes portent une pastille de leur état dans le graphe (réussie, en échec, en cours), et une section « CI » de la barre latérale liste les dernières exécutions : un clic ouvre ses jobs et son journal.

- Bisect : pour chercher un changement qui n'est pas un bug (une correction, un comportement), clic droit sur un commit › « Bisect avec vos termes » : nommez l'avant et l'après (« ancien » / « nouveau » par défaut), ils remplacent « bon » et « mauvais » jusqu'à la fin, y compris pour le bisect automatique.

- Groupes de dépôts : les dépôts d'un groupe se réordonnent (glisser, ou Ctrl+Maj+Pg↑ / Pg↓), gardent toutes leurs actions au clic droit, et un dépôt introuvable se localise ou se retire. « Défaire le groupe » et « Retirer du groupe » s'annulent. Au clavier, ↓ depuis l'onglet du groupe mène à ses dépôts.

- Groupes de dépôts : rassemblez les dépôts d'un même projet (clic droit sur un onglet › « Ajouter au groupe », ou glissez un onglet sur un autre et attendez un instant). Le groupe n'occupe qu'un onglet ; ses dépôts sont dans une deuxième barre (Alt+1…9 pour y aller), et l'accueil les range ensemble. Fetch et Pull du groupe d'un clic.

- Raccourcis clavier : ceux de la barre d'outils et ceux qui marchent partout (palette, accueil, fermer l'onglet…) se changent dans Réglages › Raccourcis clavier (F1). Une combinaison déjà prise est refusée, et « Rétablir » remet celle d'origine.

- GitHub / GitLab : les lectures déjà faites sont redemandées « seulement si quelque chose a changé », ce qui ménage la limite de requêtes des comptes.

- Accueil : les dépôts récents qui ne sont pas ouverts sont récupérés de temps en temps (fetch) tant que l'accueil est affiché, pour que leur retard soit à jour.

- Barre d'outils : un bouton « PR » (GitHub) ou « MR » (GitLab) crée la pull / merge request de la branche courante.

- Barre latérale : une section « Releases » liste les releases GitHub / GitLab du dépôt (brouillon, pré-version, la dernière), avec un lien vers chacune. Elle est repliée d'office et ne lit rien tant qu'on ne la déplie pas.

- Palette de commandes : marquer le commit à tester bon, mauvais ou à passer, lancer ou interrompre le bisect automatique, créer un worktree.

- Palette de commandes : revenir au graphe, branches récentes, fermer l'onglet, commiter, changer de thème ou de profil du dépôt. La recherche ignore les accents et accepte l'apostrophe droite (« fermer l'onglet »), aussi dans le sélecteur rapide.

- Modifications en cours : un très gros diff propose aussi « Ouvrir dans l'éditeur ».

- Pull requests GitHub : les équipes relectrices s'affichent, et s'ajoutent ou se retirent aussi en modifiant une PR.

- Rebase interactif : quand des commits sont réunis, le message du commit final s'affiche et se modifie avant de lancer le rebase.

- Bisect automatique : la sortie de la commande de test s'affiche pendant qu'elle tourne (bouton « Sortie »), et « Interrompre » arrête une commande qui ne rend pas la main.

- Rebase interactif : « Modifier » (touche E) s'arrête sur un commit pour changer ses fichiers ; indexez vos changements puis « Continuer » les ajoute à ce commit.

- Pull requests / merge requests : commentez une ligne du diff (clic droit sur son numéro, ou Maj+F10), et répondez à un fil ou résolvez-le sans quitter l'onglet Fichiers.

- Issues : les issues fermées se montrent d'un clic (« Fermées »), les formulaires d'issue de GitHub servent de modèles, le préfixe des branches d'issue se règle (Réglages › Git), et une notification d'issue l'ouvre dans GitGR. La section dit quand elle ne montre que les 100 plus récentes.
- Réglages : l'éditeur des fichiers, le diff complet, le blame en marge et « ignorer les espaces » sont enfin gardés au redémarrage.

- Issues : la vue d'une issue montre ses branches (celles dont le nom commence par son numéro, comme « 12-titre ») et leurs PR / MR ouvertes. Une PR / MR créée depuis une telle branche propose « Closes #12 », pour fermer l'issue à la fusion.

- Issues : créez une issue depuis GitGR (bouton + de la section Issues, ou la palette), avec les modèles du dépôt, ses assignés et ses étiquettes. Dans la vue d'une issue, « Modifier » change son titre, sa description, ses assignés et ses étiquettes, et « Supprimer… » la supprime si votre compte en a le droit.

- Worktrees : la raison d'un verrou est vraiment facultative, et un worktree verrouillé ou disparu se reconnaît à son icône. Bisect : le focus reste sur le bouton pendant un verdict et revient au graphe à la fin.

- Aperçu des images : le rideau se tire directement sur l'image, son trait se voit sur toutes les images, et dans un conflit les deux côtés gardent le nom de leur branche en fondu et en rideau. Le filtre par auteur tient sur une ligne et ne fait plus sauter le graphe.

- Stash sélectionné : les fichiers non suivis sont marqués sans survol, « Plus d'actions » donne tout le menu du stash (branche, renommer…), et les boutons disent ce qu'ils font.

- Fenêtres : une confirmation (« Abandonner la release ? »…) s'affiche maintenant au-dessus de la fenêtre qui la demande, et plus dessous.
- Créer une release : le bouton dit « Publier la release » ou « Enregistrer le brouillon », GitLab prévient qu'il publie tout de suite, un nom vide est refusé, et le compte qui publie est toujours affiché.

- Rebase interactif : un commit réuni dit dans quel commit il se fond, les touches (P, R, S, F, D) marchent encore après un clic, et Ctrl+Entrée lance le rebase. L'aide rappelle que la liste va du plus ancien au plus récent.

- Exécutions de CI : sur GitLab, l'étape qui contient l'erreur est dépliée et marquée d'office ; le journal est plus dense, les lignes d'erreur ont une icône, et la recherche ne brouille plus les couleurs. Le détail suit l'exécution choisie dans la liste, et l'en-tête dit avec quel compte on relance ou annule.
- Issues : fermer une issue demande confirmation, le commentaire en cours est gardé en quittant la vue, « Me retirer » rend une issue qu'on s'était assignée, et la vue dit avec quel compte on commente. Les #12 et SHA des messages sont cliquables, et « Créer une branche… » est aussi au clic droit d'une issue. Sans compte connecté, la section invite à en connecter un. La section montre d'abord les issues qui vous sont assignées.
- Issues GitLab : « M'assigner » ne retire plus les autres assignés.
- Palette de commandes (Ctrl+P) : commandes rangées par groupe, les libellés ne sont plus coupés, une commande impossible dit pourquoi sur sa ligne, et une recherche sans résultat propose de chercher le texte dans le graphe. Liste des raccourcis (F1) : le curseur est dans la recherche, et « ctrl maj k » s'écrit aussi avec des espaces.
- Exécutions de CI : Entrée (ou double-clic) ouvre une exécution sous la liste — ses jobs, et pour le job choisi ses étapes et son journal en couleurs, avec recherche (Ctrl+F, F3). Le job en échec est choisi d'office. Une exécution en cours est relue toutes les 10 s (sur GitHub, le journal d'un job arrive à sa fin). Relancer un job, annuler une exécution en cours.
- Issues : filtre par jalon.
- Issues : filtre « Mentionné » (sur GitLab, la mention est cherchée dans le titre et la description) et filtre par étiquette.
- Créer une release : les notes proposées commencent par les PR / MR fusionnées depuis le tag précédent, avec leur numéro (lien sur la forge).
- Détails d'un commit : ses exécutions de CI (GitHub Actions, pipelines GitLab), une pastille par exécution avec son état ; un clic l'ouvre dans le navigateur.
- Aperçu des images modifiées : mode « Rideau », un curseur qui découvre l'image d'après à droite et garde celle d'avant à gauche.
- Graphe : un commit sélectionné loin dans l'historique (au-delà des 1 000 premiers) reste sélectionné quand l'historique se recharge (après un commit, un fetch…), sélection multiple comprise.
- Création d'une PR / MR : la liste des branches cibles met en tête la branche par défaut du dépôt, puis les branches utilisées récemment, puis les autres par ordre alphabétique.
- Clone : un serveur qui ne répond plus pendant une minute fait échouer le clone au lieu de le laisser bloqué.
- Fetch, pull et push : une commande qui dure affiche depuis combien de temps elle tourne, avec « Annuler » (aussi dans la palette). Un serveur qui ne répond plus pendant une minute fait échouer la commande au lieu de la laisser bloquée (sauf si vous avez réglé vous-même `core.sshCommand` ou `http.lowSpeedTime`).
- Résolution de conflits : légende des couleurs (un seul côté, pareil des deux côtés, conflit) dans l'en-tête.
- Palette de commandes : un stash sélectionné propose ses actions (pop, appliquer, supprimer), et non plus celles d'un commit. Sélection de plusieurs commits : le blame d'un fichier s'ouvre à la version du dernier commit.
- Diff des modifications en cours : « Ouvrir dans l'éditeur à la ligne N » au clic droit d'un numéro de ligne (ou Maj+F10 sur la ligne active), avec l'éditeur des réglages.
- « Copier le diff » au clic droit des fichiers de la recherche dans les modifications et de la sélection de plusieurs commits ; dans la recherche, le blame s'ouvre aussi à la version du commit.
- Résolution de conflits : bouton « Copier » pour copier un côté, la version commune ou le résultat tel qu'il est.
- Palette de commandes : les actions du fichier ouvert (diff, blame ou historique) y sont, groupe « Fichier … » : blame, historique, copier le diff, ouvrir dans l'éditeur…
- Stash : un clic le sélectionne comme un commit ; le graphe reste affiché et ses fichiers, avec Pop / Appliquer / Supprimer, sont dans le panneau de droite. Un fichier ouvre son diff.
- Bisect : « Automatique… » lance une commande de test sur chaque commit jusqu'au premier mauvais (code 0 : bon, 125 : passer, autre : mauvais) ; si elle échoue, sa sortie est affichée.
- Exécutions de CI : filtre par workflow (GitHub).
- Menu d'une branche : « Créer un worktree » propose le worktree sur cette branche ou sur une nouvelle branche qui en part (possible aussi depuis la branche courante).
- Worktrees : verrouiller (avec une raison) et déverrouiller au clic droit ; un worktree verrouillé ne peut pas être supprimé par erreur.
- Éditeur des fichiers : `{line}` dans la commande place la ligne ; le blame d'un fichier (copie de travail) propose « Ouvrir dans l'éditeur à la ligne N ».
- Recherche dans les modifications : le diff d'un fichier s'ouvre directement sur la première ligne où le texte apparaît ou disparaît.
- Réglages, Git : « Éditeur des fichiers » (par exemple `code -r`) ; le clic droit d'un fichier propose alors « Ouvrir dans l'éditeur ».
- « Copier le diff » au clic droit d'un fichier marche aussi dans une plage de commits, un stash, une PR / MR et les modifications en cours.
- Nouveau tag : la version suivante proposée peut passer de correctif à mineure ou majeure d'un clic (`v1.2.4`, `v1.3.0`, `v2.0.0`).
- Signature GPG : merge, rebase, cherry-pick et revert ne s'arrêtent plus quand gpg-agent n'était pas encore prêt ; l'opération est poursuivie toute seule (comme le commit).
- Graphe : une branche extraite dans un autre worktree est marquée d'un dossier sur son étiquette ; un double-clic ouvre ce worktree dans un onglet.
- Palette de commandes (Ctrl+P) : les actions du commit sélectionné dans le graphe (cherry-pick, revert, reset, branche, tag…) y sont, et les dernières commandes lancées apparaissent en tête.
- Créer une PR / MR sur GitHub : les équipes qui ont accès au dépôt sont proposées comme relecteurs.
- Créer une PR / MR : quand le dépôt a plusieurs modèles (`.github/PULL_REQUEST_TEMPLATE/`, `.gitlab/merge_request_templates/`), un menu « Modèle » permet d'en prendre un ; une description écrite à la main n'est remplacée qu'après confirmation.
- PR / MR, onglet Fichiers : les fils de relecture d'un fichier apparaissent dans son diff, sous la ligne qu'ils commentent (résolus estompés).
- Cloner depuis un compte GitHub : quand une organisation cache ses dépôts (application GitGR non approuvée par l'organisation, ou SSO non autorisé pour le token), la fenêtre la nomme et dit quoi faire, au lieu de simplement ne pas les montrer.
- Issues GitHub / GitLab : une section Issues de la barre latérale liste les issues ouvertes (toutes, ou les vôtres) avec le compte du remote, et ne lit rien quand elle est masquée. Une issue s'ouvre à la place du graphe : description et commentaires, commenter (Ctrl+Entrée), fermer ou rouvrir, vous l'assigner, et « Créer une branche… » avec un nom proposé (12-titre-court).
- Exécutions de CI : un écran liste toutes les exécutions GitHub Actions ou les pipelines GitLab du dépôt (pas seulement ceux des PR / MR), filtrés par branche et par état, relus tant qu'une exécution tourne. Entrée ouvre sur la forge, Maj+Entrée montre le commit dans le graphe, et les jobs en échec se relancent au clic droit. Ouvert depuis la palette (Ctrl+P) ou « Voir ses exécutions de CI » au clic droit d'une branche.
- Glisser-déposer des branches distantes : une distante déposée sur une branche locale propose de la fusionner dedans ou de rebaser la locale dessus ; une locale déposée sur une distante propose le rebase, et la PR / MR vers elle pour la branche courante.
- Diff très long (plus de 5 000 lignes) : il n'est plus affiché d'office, ce qui figeait la fenêtre ; « Afficher quand même » le montre.
- « Mettre en avant ses commits dans le graphe » au clic droit d'un fichier ou d'un dossier : les commits de toutes les branches qui le modifient restent en avant, même au-delà des commits chargés, les autres sont estompés.
- Fetch automatique : les onglets qui ne sont pas affichés sont aussi récupérés en arrière-plan (deux fois moins souvent, un à la fois), pour que leur retard sur la branche suivie reste à jour sans les ouvrir.
- Glisser un ou plusieurs commits sur une autre branche fait le cherry-pick sans la checkout : la branche courante et les modifications en cours ne bougent pas. Seulement en cas de conflit (ou de merge à reprendre), GitGR passe d'abord sur la branche, comme avant.
- Blame : « Blame avant ce commit » et « Blame à ce commit » gardent la ligne qu'on regardait, ramenée à son numéro dans cette version (même quand des lignes ont été ajoutées au-dessus).
- Signature : les tags annotés sont signés comme les commits quand le profil signe (GPG ou SSH). Les détails d'un commit signé disent s'il est vérifié, signé par une clé sans confiance, invalide, expiré ou impossible à vérifier, et par qui.
- Rebase interactif visuel : « Rebase interactif à partir d'ici… » au clic droit d'un commit (ou « Rebase interactif de main ici… » sur une autre branche) liste les commits à rejouer. On les réordonne par glisser-déposer ou Alt+↑ / Alt+↓, et pour chacun : garder, renommer (nouveau message saisi sur place), réunir au précédent, réunir sans son message ou retirer (touches P, R, S, F, D). GitGR prévient avant de réécrire des commits déjà poussés ; un conflit ouvre sa résolution.
- Releases : « Créer la release… » au clic droit d'un tag crée la release GitHub ou GitLab avec le compte du remote. Les notes sont préparées à partir des commits depuis le tag précédent (regroupées en nouveautés, corrections… si les messages suivent les conventional commits) et restent modifiables ; brouillon et pré-version sur GitHub ; le tag est poussé d'abord.
- Nouveau tag : le nom proposé est la version suivante du dernier tag numéroté (v0.3.1 → v0.3.2).
- Conflits : un fichier binaire en conflit (une image : les deux versions côte à côte) ou supprimé d'un côté se règle dans GitGR, en gardant une version ou en supprimant le fichier, puis le conflit suivant s'ouvre. Un merge, un rebase ou un cherry-pick qui s'arrête sur des conflits ouvre tout de suite la résolution du premier fichier.
- Palette de commandes (Ctrl+P) : toutes les actions au même endroit, avec une recherche floue et leur raccourci : pull, push, stash, nouvelle branche, recherche, reflog, checkout d'une branche, aller à un autre onglet, réglages… Une action impossible dit pourquoi.
- Raccourcis clavier : F1 ouvre leur liste (Réglages → Raccourcis clavier), groupée par zone (onglets, barre d'outils, graphe, diff, conflits…), avec une recherche par action ou par touche.
- Worktrees : « Créer un worktree… » au clic droit d'une branche ou d'un commit ouvre une autre copie de travail du dépôt dans son propre dossier (proposé à côté du dépôt), puis dans un onglet. Une section Worktrees de la barre latérale les liste (ouvrir, ouvrir le dossier, copier le chemin, supprimer, nettoyer ceux dont le dossier a disparu). Un checkout d'une branche déjà extraite dans un autre worktree propose de l'ouvrir.
- Bisect visuel : au clic droit d'un commit, « Bisect : marquer comme mauvais » puis « … comme bon » sur un plus ancien. GitGR extrait le commit à tester (vos modifications suivent, auto-stash), un bandeau dit combien d'étapes il reste et propose Bon, Mauvais, Passer ou Arrêter ; le graphe estompe ce qui est hors de la plage et marque les commits jugés. À la fin, le premier mauvais commit est sélectionné, « Terminer » revient à la branche de départ.
- Branches récentes : le chevron à côté du nom de la branche courante (aussi un clic droit dessus, ou Ctrl+Maj+O) liste les dernières branches extraites, pour y revenir d'un clic sans passer par la barre latérale.
- Ctrl+Maj+O n'ouvre plus la fenêtre « Ouvrir un dépôt » (Ctrl+O seul le fait).
- Filtrer le graphe par auteur : « Commits de … » au clic droit d'un commit, ou le bouton Auteur de la barre de recherche (Ctrl+F). On choisit un ou plusieurs auteurs (vous en tête) ; leurs commits sont mis en avant sur toutes les branches, même au-delà des commits chargés, les autres estompés ; les flèches de la barre passent de l'un à l'autre.
- Diff d'une image (PNG, JPEG, GIF, WebP, BMP, ICO, AVIF) : l'avant et l'après s'affichent côte à côte sur un damier, avec leurs dimensions et leur poids, ou superposés en fondu avec un curseur. Pour les autres fichiers binaires, la taille avant → après. Dans les commits, les plages, les stashes, l'historique d'un fichier, la recherche et les modifications en cours.
- Copier un diff au format patch : le bouton « Copier le diff » de l'en-tête (ou le clic droit sur un fichier d'un commit) copie le fichier entier, « Copier » sur un bloc copie ce bloc, et Ctrl+C dans le diff copie les lignes cochées ou, sinon, le bloc de la ligne active. Une sélection de texte à la souris se copie toujours comme avant.
- Signature GPG : un commit qui échoue parce que gpg-agent démarre encore est réessayé tout seul (deux fois, une seconde d'écart) au lieu d'afficher l'erreur ; l'agent est lancé dès qu'un profil signe en GPG.
- Créer une PR / MR sans compte pour le remote : si un autre profil a un compte sur cette forge, un bouton propose de l'associer au remote (« Associer origin au profil Perso (camille) ») au lieu de passer par les profils.
- Créer une PR / MR : le remote et la branche cible se choisissent dans des listes aux couleurs de l'app (clair et sombre), au clavier ; la liste des branches filtre ce qu'on tape.
- Publier et Créer une PR / MR disent qui agit sur le serveur : « Poussé par le profil Perso avec la clé SSH … » ou « en HTTPS avec le jeton du compte … », « Merge request créée par camille sur GitLab, compte du profil Boulot ».
- Cloner depuis un compte et Créer une PR / MR passent en deux colonnes : la liste des dépôts (ou le texte de la PR) à gauche, la destination (ou la cible et les relecteurs) à droite. Les colonnes s'empilent quand la fenêtre est étroite.
- Supprimer une branche locale ou déplacer une branche ne demande plus confirmation : un message propose « Annuler (Ctrl+Z) ». Une branche non fusionnée le dit toujours avant d'être supprimée.
- Menus d'une branche ou d'un tag : son nom en tête, une seule fois, et des libellés courts (« Supprimer… », « Merge dans main », « Supprimer sur origin/main… ») au lieu de noms répétés et coupés.
- Reset : une seule entrée « Reset de main ici… », d'où qu'on vienne. La fenêtre explique chaque mode (Soft, Mixed proposé, Hard) et son bouton dit ce qui va se passer, en rouge pour Hard.
- Les erreurs proposent quoi faire : « Réessayer » après un échec réseau, « Profils et comptes… » après un refus d'authentification, « Pull puis push » quand un remote refuse le push.
- Menus contextuels au clavier : une action grisée reste atteignable aux flèches et dit pourquoi ; Début / Fin, une lettre va à l'action suivante qui commence par elle, Tab ferme le menu, Échap ne referme qu'un sous-menu. Les raccourcis s'affichent à droite (Espace, Suppr pour les fichiers) ; un libellé coupé est complet en infobulle.
- Sélecteur rapide (Ctrl+E) : la ligne choisie reste visible quand la liste défile (Début, Fin, Pg↑, Pg↓ aussi), le chemin est coupé au début pour garder le nom du dossier, et « Ouvrir un dépôt… » est proposé quand il n'y a rien à montrer. Tab reste dans la fenêtre et le focus revient à sa place en la fermant.
- Notifications : Ctrl+Maj+N ouvre la cloche, le focus va à la première notification ; ↑ / ↓ les parcourent, Entrée ouvre, Suppr marque comme lu, Échap rend le focus à la cloche. Une erreur de compte dit lequel (forge, serveur, login) et propose Réessayer ou Gérer les comptes ; « Tout marquer comme vu » devient « Masquer les pastilles ».
- Fenêtres de confirmation et de saisie : Tab y reste, le focus revient à ce qui les a ouvertes, un clic à côté ne jette plus un nom en cours de saisie, et le bouton grisé dit ce qui manque. Noms de branche, de tag et de remote en police à chasse fixe.
- Messages en bas de la fenêtre : une erreur ne cache plus un « Annuler » en cours (ils s'empilent) ; un message reste tant que la souris est dessus ou qu'il a le focus ; F6 y va, Échap le ferme. Sous une fenêtre ouverte, Ctrl+W, Ctrl+Tab, Ctrl+1…9 et F5 n'agissent plus sur les onglets derrière elle.
- Git absent : « Réessayer » dit s'il cherche encore ou ne trouve toujours rien ; le bouton « Git embarqué », qui ne faisait rien, est retiré.
- Fenêtres Cloner, Publier, Créer une PR / MR et Connecter un compte au clavier : Tab reste dans la fenêtre et le focus revient, à la fermeture, au bouton qui l'a ouverte ; les choix Par URL / Depuis un compte, SSH / HTTPS, Privé / Public se font aux flèches. Les dépôts d'un compte se parcourent en une tabulation (↑ / ↓, ← / → pour replier un propriétaire) ; ↓ depuis la recherche y va, Entrée choisit le premier trouvé, Échap vide la recherche avant de fermer.
- Ces fenêtres disent pourquoi le bouton principal est grisé (« Saisissez l'URL du dépôt. »…) et défilent au lieu de couper leurs boutons dans une petite fenêtre. Les lecteurs d'écran entendent le compte, le profil ou le propriétaire choisi, pas seulement « Profil ».
- Créer une PR / MR : ce qui empêche la création s'affiche en tête ; un clic à côté ne jette plus le texte saisi et Échap demande d'abord « Abandonner ? » ; Ctrl+Entrée crée.
- Publier : un nom déjà pris s'affiche sous le nom, qui reprend le focus ; les espaces deviennent des « - » au lieu de disparaître ; la raison d'une case « Pousser » grisée est écrite ; SSH / HTTPS aligné sur le nom du remote.
- Connecter un compte : en passant au code GitHub, le focus va au bouton « Copier le code et ouvrir GitHub » ; Échap revient alors au formulaire au lieu de tout fermer ; un seul bouton mis en avant.
- Reflog, recherche dans les modifications, plage ↑ / ↓ et sélection de commits au clavier : une seule tabulation par liste, puis ↑ / ↓ (les détails suivent), Entrée, Maj+Entrée pour montrer le commit dans le graphe, Maj+F10 pour ses actions — un commit perdu se récupère désormais au clavier depuis le reflog. Chaque vue prend le focus à l'ouverture et le rend en se fermant.
- Ces vues gardent ce qu'elles affichent quand une relecture échoue (erreur en bandeau, « Réessayer ») ; dates courtes comme dans le graphe ; aide d'une ligne. Recherche : champs à la taille de l'app, Échap ferme depuis le champ, ↓ va aux résultats, « Recherche… » pendant une nouvelle recherche. Plage : un clic montre les détails du commit (double-clic : dans le graphe) et le premier fichier s'ouvre d'office.
- Recherche dans les modifications en deux volets : à droite du commit choisi, les seuls fichiers où le texte apparaît ou disparaît, et leur diff avec le texte surligné. ↑ / ↓ passent d'un résultat à l'autre et le diff suit ; Entrée va à ses fichiers.
- Plage ↑ / ↓ : choisir un commit montre son message, ses fichiers et leur diff ; « Toute la plage », en tête de liste, revient aux changements cumulés.
- Recherche, plage ↑ / ↓ et contenu d'un stash prennent toute la largeur : le panneau des détails d'un commit, qui n'avait rien à voir avec la vue, laisse sa place.
- Reflog : les opérations sont en clair (« Commit modifié », « Fin du rebase », « Checkout »…) comme les messages fixes de Git (« de main vers feat/x », « avance rapide ») ; le texte d'origine reste en infobulle. La référence suivie se choisit dans le titre : « Où était [HEAD ▾] ».
- Reflog, recherche dans les modifications, plage ↑ / ↓ et sélection de commits au clavier : une seule tabulation par liste, puis ↑ / ↓ (la vue suit le commit), Entrée, Maj+Entrée pour montrer le commit dans le graphe, Maj+F10 pour ses actions — un commit perdu se récupère désormais au clavier depuis le reflog. Chaque vue prend le focus à l'ouverture et le rend en se fermant.
- Ces vues gardent ce qu'elles affichent quand une relecture échoue (erreur en bandeau, « Réessayer ») ; dates courtes comme dans le graphe ; aide d'une ligne. Recherche : champs à la taille de l'app, Échap ferme depuis le champ, ↓ va aux résultats, « Recherche… » pendant une nouvelle recherche. Plage : le premier fichier s’ouvre d’office (double-clic sur un commit : dans le graphe).
- Stash : sa branche, sa date et son commit de départ en tête, un état de chargement, et le premier fichier ouvert d'office. Plage et stash empilent leurs volets quand la place manque. Sélection de commits : boutons courts (« Cherry-pick (3) ») et raison affichée quand le cherry-pick est impossible.
- Historique d'un fichier en deux volets : les commits à gauche, le diff du fichier au commit choisi à droite — ↑ / ↓ passent d'un commit à l'autre et le diff suit, Entrée va dans le diff. Ctrl+clic (ou Espace) sur un second commit compare les deux versions du fichier.
- Historique d'un fichier : « Voir dans le graphe » met ses commits en avant dans le graphe principal, les autres estompés (F3 de l'un à l'autre, × ou Échap pour sortir).
- Blame au clavier : une seule tabulation, puis ↑ / ↓ de ligne en ligne, F7 / Maj+F7 de commit en commit, Entrée pour ses détails, Maj+Entrée pour le montrer dans le graphe, Maj+F10 pour ses actions. Historique d'un fichier : ↑ / ↓ (les détails suivent), Entrée ouvre le diff du fichier. Les lecteurs d'écran lisent chaque ligne avec son commit, son auteur et sa date.
- Blame et historique : Retour (ou Échap) revient à la vue d'où l'on vient (historique ↔ blame, « Blame avant ce commit »), puis au fichier qui les avait ouverts. « Réessayer » si la lecture échoue, sans effacer ce qui était affiché.
- Blame : la marge (qui, quand, puis le résumé) reste en place quand une ligne longue défile et se resserre quand la place manque ; la marque d'âge est grise (l'accent bleu reste à la sélection) ; un fichier tronqué le dit en haut. Dates courtes au-delà d'une semaine, comme dans le graphe. « Blame » est grisé dans l'historique d'un fichier supprimé.
- Diff : « Annoter » (Ctrl+Alt+B, ou clic droit sur les numéros de ligne) affiche en marge qui a écrit chaque ligne et quand, comme l'annotate d'IntelliJ — le nom et la date sur la première ligne de chaque bloc (les initiales si le nom est trop long), une marque plus foncée pour les lignes récentes. Survol : le message, l'e-mail, la date et le SHA ; clic : les détails du commit (le diff reste ouvert) ; double-clic : le commit dans le graphe ; clic droit : « Blame avant ce commit » et les actions du commit ; au clavier, B (Maj+B pour les actions). Dans les diffs d'un commit, d'une plage, d'un stash, d'une PR / MR, les modifications en cours et la colonne « notre version » des conflits. Le choix est mémorisé.
- Diff : « Fichier entier » montre tout le fichier autour des changements, pas seulement les blocs modifiés. Dans les modifications en cours, l'indexation par bloc ou par ligne est suspendue dans cet affichage.
- Onglets nombreux : ils se resserrent, puis la rangée défile (molette comprise) ; l'onglet actif reste toujours visible, les bords coupés s'estompent, « + » reste à sa place et un bouton ⌄ liste tous les onglets. Fini les onglets et le « + » qui disparaissaient sans prévenir.
- Onglets au clavier : une seule tabulation, puis ← / → / Début / Fin d'un onglet à l'autre, Entrée pour l'ouvrir, F2 pour le renommer, Suppr pour le fermer, Maj+F10 pour son menu. Ctrl+9 va au dernier onglet. Le menu d'un onglet propose aussi « Fermer les autres onglets » et « Fermer les onglets à droite ».
- Onglets : l'infobulle montre toujours le chemin et le travail en attente (elle était remplacée par l'astuce de renommage au survol du nom) ; la fenêtre Couleur prend le focus et le rend à l'onglet ; le bouton du milieu de la fenêtre devient « Restaurer » quand elle est agrandie.
- Suivi d'une PR / MR : un commentaire ou une réponse en cours n'est plus perdu en changeant d'onglet ou en fermant la vue — il vous attend jusqu'à l'envoi. Ctrl+Entrée envoie. Quitter une description en cours de modification demande confirmation, et Échap dans le formulaire ne ferme plus toute la vue.
- Suivi d'une PR / MR : la vue prend toute la largeur (le panneau des détails d'un commit revient dès qu'on ouvre un commit cité) ; le titre passe à la ligne quand la place manque et la liste des fichiers se resserre. « En tant que … » rappelle le compte avec lequel on commente, approuve ou fusionne.
- Suivi d'une PR / MR au clavier : les onglets Discussion / Fichiers / Checks se parcourent avec ← / →, en une seule tabulation ; après une confirmation, le focus revient au bouton d'origine.
- Suivi d'une PR / MR : la confirmation du merge dit que la branche sera supprimée du serveur ; un brouillon qu'on ne peut pas modifier dit que c'est à son auteur de le marquer comme prête ; l'erreur d'une action s'affiche à côté des boutons ; les pastilles d'état (ouverte, fusionnée…) sont lisibles en thème sombre ; le mode de fusion se choisit parmi « Commit de merge », « Squash », « Rebase ». Un fil sur le code a un bouton « Voir dans le diff » qui ouvre son fichier ; sur GitHub, Approuver n'est plus proposé sur sa propre PR. La discussion s'affiche bord à bord, comme les autres panneaux, au lieu de cartes centrées.
- Détails d'un commit : l'e-mail de l'auteur est affiché à côté de son nom, avec son avatar, et « Commité par … » apparaît sous l'auteur quand quelqu'un d'autre a commité (ou à une autre date, après un rebase ou un amend). Le SHA est complet ; les parents s'affichent sur 7 caractères comme dans le graphe.
- Détails d'un commit au clavier : en passant à un parent ou à un SHA cité dans le message, le focus arrive sur le titre du nouveau commit, et Alt+← revient au commit précédent. La copie du SHA est annoncée (ou son échec).
- Détails d'un commit : un message très long ne repousse plus la liste des fichiers hors de l'écran (il défile dans son bloc) ; « Chargement… » ne clignote plus en parcourant le graphe ; « Réessayer » si les détails ne se chargent pas ; un SHA cité mais absent de l'historique chargé le dit en infobulle.
- Barre d'état : ↑ et ↓ s'ouvrent d'un clic sur ce qui part au push ou arrive au pull, et sont lus en clair par les lecteurs d'écran (« 2 commits à pousser ») ; « Pas de branche suivie » au lieu de ↑0 ↓0 trompeurs ; un chemin long se raccourcit, complet en infobulle.
- Diff au clavier : une seule tabulation, puis ↑ / ↓ de ligne en ligne et F7 / Maj+F7 de bloc en bloc. Dans les modifications en cours, Espace choisit une ligne, Maj+flèches une plage, Ctrl+A toutes ; Entrée indexe (ou retire) la sélection ou le bloc, Suppr l'abandonne (avec confirmation). Échap vide d'abord la sélection, puis ferme le diff et vous ramène au fichier.
- Diff : « Ignorer les espaces » (bouton à côté de la bascule en ligne / côte à côte) masque les changements qui ne touchent que des espaces ; l'indexation par bloc ou par ligne est alors suspendue, le temps de les réafficher.
- Diff : avec une ligne très longue, les numéros de ligne et les boutons des blocs restent à l'écran pendant le défilement horizontal. La dernière ligne sans retour à la ligne est marquée ; les lecteurs d'écran annoncent ajouts et suppressions, et le côte à côte montre les signes + / −. Plus de « −0 » sur un fichier ajouté ; chemin complet en infobulle ; « Réessayer » si le diff ne se charge pas ; numéros plus lisibles en thème sombre.
- Jeter des modifications se dit désormais « Abandonner » (le fichier, le bloc, les lignes, tout) : « Annuler » reste réservé à l'annulation d'une opération (Ctrl+Z).
- Zone de commit : « Commit en tant que Nom ‹e-mail› » au-dessus du bouton — l'identité que git va vraiment écrire (profil actif, sinon votre configuration git), avec un avertissement s'il n'y en a aucune. Le bouton grisé dit toujours pourquoi (« Écrivez un résumé pour commiter. »), sinon rappelle Ctrl+Entrée.
- Listes de fichiers au clavier : une seule tabulation par liste, ↑ ↓ (le diff suit), Maj+↑ ↓ et Ctrl+A pour sélectionner, Espace pour indexer ou retirer, Suppr pour abandonner (avec confirmation) ; Entrée depuis le graphe arrive dans la liste. Une sélection multiple se voit mieux et « Tout indexer » devient « Indexer (N) ».
- Modifications en cours : le bandeau « Merge en cours » tient sur une ligne et la description se replie tant qu'elle est vide, pour laisser la place aux fichiers ; Stash devient un bouton discret ; les fichiers en partie indexés le disent ; chemins longs raccourcis ; « Réessayer » si l'état ne peut pas être lu ; couleurs des statuts lisibles sur une ligne sélectionnée.
- Barre latérale au clavier : un arbre à une seule tabulation — ↑ / ↓, → / ← pour déplier, replier ou remonter, recherche à la frappe, Entrée montre le commit, Maj+Entrée fait le checkout (comme le double-clic), Maj+F10 ouvre le menu (aussi sur les dossiers et les sections) ; Ctrl+Maj+E y amène. La PR / MR d'une branche s'ouvre aussi depuis son menu.
- Barre latérale : le filtre montre son focus, se vide avec × ou Échap, et dit quand rien ne correspond (au lieu d'une barre vide). Sans compte connecté, la section des merge requests se réduit à une ligne d'invitation. Les noms longs (remote, stash, MR) se raccourcissent sans faire défiler la barre ; un clic ne surligne plus que la ref cliquée.
- Barre d'outils au clavier : une seule tabulation, puis ← / → d'un outil à l'autre ; raccourcis Ctrl+Maj+L (Pull), Ctrl+Maj+K (Push), Ctrl+Maj+F (Fetch), Ctrl+Maj+B (Branche), Ctrl+Maj+S (Stash), Ctrl+Maj+P (Pop), rappelés dans les infobulles. Un clic sur la pastille de la branche amène le graphe sur le commit courant.
- Barre d'outils : une action impossible dit toujours pourquoi (« Merge en cours : terminez-le ou annulez-le d'abord », « Aucune modification à mettre de côté »…), y compris au clavier et pour les lecteurs d'écran. Pendant un merge, un rebase ou un cherry-pick, une pastille l'indique dans la barre et mène aux modifications en cours ; Branche et Pop sont alors grisés comme Pull, Push et Stash.
- Barre d'outils : Fetch a sa propre icône (un nuage) et son explication, Actualiser rejoint les autres outils ; sous 1000 px de large, les outils tiennent sur une ligne (icônes seules) ; badges plus lisibles en thème sombre et plus faciles à cliquer ; boutons principaux un peu plus foncés en thème sombre pour rester lisibles.
- Conflits : les côtés portent le nom de l'opération en cours — « Notre branche » / « Branche fusionnée » pour un merge, « Branche de base » / « Vos commits » pour un rebase (où « nous » est la branche de base), « Commit repris » pour un cherry-pick.
- Conflits au clavier : le focus est dans le résultat du premier conflit à l'ouverture, F7 / Maj+F7 vont au conflit encore à régler (Alt+F7 : toute modification), Alt+← / Alt+→ prennent un côté, Ctrl+S enregistre, Échap sort du résultat ; dans une colonne, ↑ / ↓ passent d'une ligne à l'autre. Les raccourcis sont rappelés en bas de la vue.
- Conflits : les lignes longues du résultat passent à la ligne comme celles des côtés ; « Accepter » une version entière demande confirmation si des choix seraient perdus ; une modification réglée s'efface et porte une coche, le statut passe au vert quand tout est réglé ; une erreur d'enregistrement s'affiche sans faire disparaître la grille ; l'enregistrement du fichier précédent est annoncé en haut de la vue suivante.
- Bouton principal lisible au survol en thème clair.
- Graphe tout au clavier : le focus est sur le graphe à l'ouverture d'un dépôt, Ctrl+G y revient de n'importe où, Maj+F10 (ou la touche Menu) ouvre le menu du commit ou de la sélection, Entrée passe au panneau de détails. En sélection multiple, la ligne au bout de la plage est encadrée.
- Clic droit sur la ligne « Modifications en cours » : Tout indexer, Stasher les modifications, Tout abandonner. Elle s'affiche aussi dans un dépôt qui n'a pas encore de commit.
- Graphe : si la suite de l'historique ne se charge pas, les commits déjà affichés restent et « Réessayer » relance le chargement (avant, une erreur remplaçait tout le graphe) ; « Réessayer » aussi quand le dépôt ne peut pas être lu. « Début de l'historique » sous le premier commit.
- Graphe : date et SHA plus lisibles sur la ligne survolée ou sélectionnée en thème sombre, initiales lisibles sur les nœuds jaunes et verts, message raccourci complet en infobulle. L'icône du remote n'apparaît sur les étiquettes de branches qu'à partir de deux remotes. Plus d'anneau de focus autour du graphe après un simple clic.
- Réglages et profils : une sous-page par section au lieu d'une longue page (dans les profils, un sous-menu à droite de la liste : Identité, Clé SSH, Signature, Dépôts, Comptes), retenue à la réouverture ; flèches haut / bas pour passer d'une section à l'autre. Profils sur une seule colonne, contrôles alignés ; « Ne plus utiliser de clé » devient une croix dans le champ, « Copier la clé publique » va sur la ligne de la clé, et la sélection automatique est avec les dépôts associés.
- Profils : plus de bouton « Enregistrer » — chaque modification s'enregistre dès que le profil est complet ; sinon, une ligne sous son nom dit ce qui manque (« Voir » amène au champ). Même présentation que les réglages (une ligne par réglage), focus dans le nom à la création, choix de la signature aux flèches, et pour chaque règle de sélection automatique le nombre de dépôts récents qu'elle désigne, avec des exemples cliquables.
- Conflits : nouvelle vue en trois panneaux, comme dans IntelliJ — notre version à gauche, le résultat au centre, l'autre version à droite, alignés et défilant ensemble. Les modifications sans conflit sont déjà appliquées ; sur chaque conflit, » / « envoient un côté dans le résultat (le second s'ajoute après le premier), X l'écarte, la baguette le résout quand les deux côtés ont changé des mots différents. Mots modifiés surlignés, lignes prises une à une ou glissées dans le résultat, résultat modifiable à la main, F7 / Maj+F7 pour passer d'une modification à l'autre, « Accepter notre version / l'autre version ».
- Un clic sur un fichier en conflit ouvre directement sa résolution ; après l'enregistrement, le fichier en conflit suivant s'ouvre tout seul.
- Réglages : même présentation que les profils — les sections à gauche (Apparence, Git, Notifications, Graphe, À propos), un clic y amène, et une ligne par réglage au lieu d'une longue colonne centrée. Les choix se parcourent aux flèches, l'explication de l'option choisie s'affiche dessous, « Fréquence » se grise quand les notifications sont coupées, et « Règles par défaut » des couleurs de branches demande confirmation.
- Couleur d'une branche sans passer par les Réglages : clic droit sur une branche (graphe ou barre latérale), « Couleur fixe pour ce nom… », puis choisissez la couleur (palette ou couleur libre, au clic ou aux flèches). La règle se range en tête des couleurs par nom de branche ; « Retirer la couleur fixe » l'enlève. Une branche distante prend la règle de son nom sans le remote.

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
