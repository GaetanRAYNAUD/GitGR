# Cadrage — submodules

Étape 10 de la feuille de route (`NOTES.md`). Cadrage écrit le 12/12/2026, **à valider avant
d'écrire le code**. Il décrit ce que l'utilisateur voit et fait ; les choix techniques sont
en fin de document.

## Le besoin

Un submodule est un dépôt Git rangé dans un dossier d'un autre dépôt : le dépôt parent ne
garde que l'adresse (`.gitmodules`) et **le commit exact** du sous-dépôt (un « gitlink »).
Aujourd'hui GitGR montre un submodule comme un fichier qui change d'un SHA à l'autre
(`Subproject commit abc…`), sans rien proposer. Les trois besoins réels :

1. **Après un clone ou un pull**, les dossiers des submodules sont vides ou en retard : il faut
   un `git submodule update --init --recursive` que personne ne retient.
2. **Comprendre ce qui a changé** quand un commit déplace un submodule : « abc → def » ne dit
   rien, la liste des commits entre les deux, si.
3. **Travailler dans un submodule** : l'ouvrir comme un dépôt, y commiter, puis enregistrer le
   nouveau commit dans le parent.

Hors champ (v1) : ajouter un submodule (`git submodule add`), le supprimer, changer son
adresse ou sa branche suivie. Rares, et faisables en ligne de commande ; à revoir si demandé.

## Où ça apparaît

### 1. Section « Submodules » de la barre latérale

Section repliable comme « Worktrees », sous elle, **affichée seulement si le dépôt a un
`.gitmodules`** (pas de section vide). Masquable par le même menu que les autres sections.

Une ligne par submodule, dans l'ordre de `.gitmodules`, imbriqués en arbre (submodule d'un
submodule) :

```
▾ SUBMODULES                         3
    libs/moteur          a1b2c3d  ↑2
    vendor/icones        —  pas initialisé
  ▸ themes/base          9f8e7d6  ●
```

- **Nom** : le chemin dans le dépôt (police d'interface, comme les branches), coupé au début
  quand il est long, chemin complet en infobulle.
- **SHA** court du commit enregistré par le parent (mono, `muted`).
- **État**, par une icône *et* un texte (jamais la couleur seule) :

| État | Quand | Marque | Texte lu |
|---|---|---|---|
| À jour | le sous-dépôt est sur le commit enregistré, sans modification | aucune | « à jour » |
| Pas initialisé | dossier vide (`-` dans `git submodule status`) | tiret, ligne en `muted` | « pas initialisé » |
| Décalé | le sous-dépôt est sur un autre commit (`+`) | ↑N / ↓N si l'un descend de l'autre, sinon « autre commit » | « 2 commits en avance sur le parent » |
| Modifié | modifications en cours dans le sous-dépôt | point ● (comme un onglet modifié) | « modifications en cours » |
| En conflit | gitlink en conflit pendant un merge / rebase (`U`) | icône d'alerte | « en conflit » |
| Introuvable | adresse absente de `.gitmodules` ou dossier `.git` du module manquant | icône d'alerte barrée | « adresse manquante » |

- **Compteur** de la section : nombre de submodules ; une pastille d'avertissement s'y ajoute
  si au moins un n'est pas initialisé ou est décalé, pour qu'une section repliée le dise.

**Actions** (clic droit, Maj+F10 / touche Menu, et palette de commandes) :

| Action | Quand | Commande |
|---|---|---|
| Ouvrir dans un onglet (Entrée, double-clic) | initialisé | ouvre le sous-dépôt comme un dépôt, onglet placé juste après le parent |
| Initialiser et mettre à jour | pas initialisé | `git submodule update --init --recursive -- <chemin>` |
| Mettre à jour (revenir au commit enregistré) | décalé | `git submodule update --recursive -- <chemin>` ; confirmation si le sous-dépôt a des modifications ou des commits qui ne sont sur aucune branche |
| Enregistrer ce commit dans le parent | décalé | `git add <chemin>` : le gitlink passe dans « Staged » du parent |
| Voir les commits entre les deux | décalé | ouvre la vue « abc → def » (cf. 3) |
| Copier le chemin / le SHA / l'adresse | toujours | — |
| Ouvrir le dossier | initialisé | explorateur du système |

Sur l'en-tête de la section : **« Tout initialiser et mettre à jour »** (`git submodule update
--init --recursive`), grisé avec sa raison quand tout est à jour.

### 2. Bandeau après un clone ou un pull

Quand le dépôt ouvert a des submodules **pas initialisés ou décalés après une opération de
GitGR** (clone, pull, checkout, merge, rebase), bandeau sous la barre d'outils, comme celui de
l'auto-stash :

> ⚠ 2 submodules ne sont pas à jour (libs/moteur, vendor/icones). [Plus tard] [Mettre à jour]

- « Mettre à jour » lance `git submodule update --init --recursive` (opération réseau : profil,
  clé SSH et identifiants du dépôt parent, progression dans la pastille d'opération, annulable).
- « Plus tard » ferme jusqu'à la prochaine opération qui change HEAD.
- Pas de bandeau quand l'utilisateur a lui-même décalé un submodule (il y travaille).
- Réglage (Réglages › Git) : « Mettre à jour les submodules après un pull ou un checkout »,
  **désactivé par défaut** (choix de Git ; le bandeau suffit). Activé, le bandeau ne sert plus.
- Le clone (`CloneDialog`) gagne une case « Avec les submodules » **cochée par défaut**
  (`--recurse-submodules`) ; décochée, le bandeau le rappellera.

### 3. Diff d'un submodule : « abc → def »

Partout où un diff s'affiche (commit, plage, stash, PR, modifications en cours), un gitlink
n'est plus montré comme deux lignes `Subproject commit` mais comme :

```
libs/moteur   submodule   a1b2c3d → 9f8e7d6   (+3 commits)
  9f8e7d6  fix(audio): fuite mémoire du mixeur        Alex Martin   2 déc.
  4c5d6e7  feat(audio): réverbération                  Alex Martin   1 déc.
  0a1b2c3  chore: mise à jour des dépendances         Sam Leroy     30 nov.
[Ouvrir le submodule]  [Copier les SHA]
```

- Liste de `git log --oneline a..b` lue **dans le sous-dépôt** ; si `b` est plus ancien que
  `a` : « (-3 commits) » et la liste `b..a` en barré ; si l'un ne descend pas de l'autre :
  les deux listes, sous « retirés » / « ajoutés ».
- Sous-dépôt pas initialisé, ou commit absent (pas encore récupéré) : seule la ligne
  « a1b2c3d → 9f8e7d6 », avec « Initialiser pour voir les commits » ou « Fetch du submodule ».
- Ajout / suppression d'un submodule : « ajouté à 9f8e7d6 » / « retiré (était à a1b2c3d) ».
- Dans les modifications en cours : « Stage » / « Unstage » marchent comme pour un fichier ;
  pas d'indexation par ligne ni de bloc. Un submodule seulement modifié (« -dirty ») sans
  nouveau commit n'est **pas** stageable : « Commiter d'abord dans le submodule » + bouton
  « Ouvrir le submodule ».
- La liste des commits est une listbox comme l'historique d'un fichier : ↑ / ↓, Entrée ouvre
  le commit dans l'onglet du submodule, Maj+F10 le menu du commit (en lecture seule).

### 4. Onglet d'un submodule

Ouvrir un submodule ouvre **un onglet de dépôt ordinaire** (tout GitGR y marche), avec :

- un fil d'Ariane au début de la barre d'état : « GitGR › libs/moteur » ; clic sur « GitGR »
  revient à l'onglet du parent (ou le rouvre) ;
- la couleur d'onglet et le profil **hérités du parent** à la première ouverture (modifiables
  ensuite) : un submodule d'un dépôt client pousse avec l'identité du client ;
- **HEAD détachée** (cas normal d'un submodule) : la pastille de branche dit « détachée à
  9f8e7d6 » ; si une branche locale ou distante pointe sur ce commit, une ligne propose
  « Passer sur main (même commit) » au lieu d'un avertissement ; commiter en HEAD détachée
  demande d'abord de créer ou de choisir une branche (comme partout dans GitGR) ;
- après un commit dans le submodule, l'onglet du parent montre le submodule « décalé ↑1 » et
  le gitlink dans « Unstaged » : le parcours complet tient sans ligne de commande.

## Cas limites

- **Submodules imbriqués** : arbre dans la section, `--recursive` partout, ouverture en
  onglet à n'importe quel niveau, fil d'Ariane complet (« GitGR › libs/moteur › vendor/x »).
- **Adresse relative** (`../moteur.git`) : résolue par rapport au remote du parent, comme Git ;
  rien à afficher de plus.
- **Adresse absente ou inaccessible** : état « Introuvable », erreur de `update` ramenée aux
  messages connus (hôte, authentification) avec « Profils et comptes… ».
- **Submodule déplacé ou renommé** dans `.gitmodules` sans migration : suivi par le chemin du
  gitlink ; l'ancien nom n'apparaît pas.
- **Conflit sur un gitlink** (merge, rebase) : ligne dans la liste des conflits avec trois
  choix — « Garder notre commit », « Prendre le leur », « Ouvrir le submodule » (pour choisir
  un autre commit puis « Enregistrer ce commit dans le parent ») ; pas de vue 3 panneaux.
- **Rebase interactif, stash, reset** : un gitlink se comporte comme un fichier (déjà le cas
  côté Git) ; `reset --hard` ne touche pas au sous-dépôt — le bandeau le signale ensuite.
- **Worktree du parent** : `git submodule update` dans le worktree ; les sous-dépôts sont
  partagés par `.git/modules`, rien de plus à faire.
- **Dépôt sans `.gitmodules` mais avec un gitlink** (dépôt imbriqué ajouté par erreur) :
  ligne « Introuvable », action « Copier le chemin » seulement ; diff « abc → def » sans
  liste.
- **Beaucoup de submodules** (> 50) : section virtualisée comme les branches ; le statut est
  lu en une fois (`git submodule status --recursive`), pas un processus par submodule.
- **Git LFS dans un submodule** : marche dans l'onglet du submodule (c'est un dépôt).

## Clavier

- Section : arbre à une tabulation comme Worktrees (↑ ↓ ← →, Début / Fin, Entrée = ouvrir,
  Maj+F10 = menu, Suppr ne fait rien).
- Palette (Ctrl+P) : « Submodules : tout initialiser et mettre à jour », « Ouvrir le submodule… »
  (liste filtrable), « Revenir au dépôt parent ».
- Raccourci modifiable : **Alt+↑ = revenir au dépôt parent** depuis l'onglet d'un submodule,
  dans la zone du graphe (à côté d'Alt+← « retour ») ; Alt+↑ sert déjà dans la résolution de
  conflits (déplacer une ligne), zone différente, donc sans conflit dans `shortcutConflict`.
- Bandeau : boutons dans l'ordre de tabulation, « Mettre à jour » en dernier (comme
  l'auto-stash).

## Cas vides

- Pas de `.gitmodules` : pas de section, rien dans la palette.
- Tous les submodules à jour : section sans pastille ; « Tout initialiser et mettre à jour »
  grisé avec « Tous les submodules sont à jour ».
- Diff d'un gitlink sans commits lisibles : la seule ligne « abc → def » et l'action qui
  débloque (Initialiser / Fetch).
- Filtre de la barre latérale sans résultat : la section disparaît comme les autres.

## Textes (FR plus longs que EN)

| Clé | FR | EN |
|---|---|---|
| `submodules.title` | Submodules | Submodules |
| `submodules.notInitialized` | pas initialisé | not initialized |
| `submodules.ahead` | {{count}} commits en avance sur le parent | {{count}} commits ahead of the parent |
| `submodules.otherCommit` | sur un autre commit que celui du parent | on another commit than the parent's |
| `submodules.dirty` | modifications en cours | uncommitted changes |
| `submodules.missing` | adresse manquante | missing URL |
| `submodules.updateAll` | Tout initialiser et mettre à jour | Initialize and update all |
| `submodules.record` | Enregistrer ce commit dans le parent | Record this commit in the parent |
| `submodules.banner` | {{count}} submodules ne sont pas à jour ({{names}}). | {{count}} submodules are out of date ({{names}}). |
| `submodules.commitFirst` | Commiter d'abord dans le submodule | Commit inside the submodule first |
| `submodules.detachedSame` | Passer sur {{branch}} (même commit) | Switch to {{branch}} (same commit) |

Les libellés de menu les plus longs (« Enregistrer ce commit dans le parent », 37 caractères)
tiennent dans la largeur des menus actuels ; le bandeau passe à la ligne comme l'auto-stash.
`fr-git.json` : « Stage » / « Unstage » dans les textes qui en parlent.

## Choix techniques (à confirmer au moment du code)

- Lecture : `git submodule status --recursive` (état, SHA) + `git config -f .gitmodules
  --get-regexp` (noms, adresses), lus au même moment que les worktrees ; ↑N / ↓N par
  `git rev-list --left-right --count` dans le sous-dépôt, seulement pour les décalés.
- Écriture : binaire `git` (comme le reste), opérations réseau par `git.rs` (`is_network`
  avec `submodule`), donc profil, clé SSH et identifiants du parent.
- Diff : `parse_diff` reconnaît `Subproject commit` (mode `160000`) et renvoie
  `FileDiff.submodule: { from, to }` ; la liste des commits vient d'une commande à part
  (`submodule_log(path, sub, from, to)`), chargée à l'affichage.
- Surveillance : le watcher du parent ignore déjà le contenu des sous-dossiers `.git` ; un
  changement dans un sous-dépôt ouvert en onglet rafraîchit le parent (gitlink « modifié »).
- Tests : Rust (statut, diff `160000`, update sur un remote local), Vitest (état → libellé),
  E2E sur le mock (section, bandeau, diff), `e2e-app` (clone avec submodules, mise à jour,
  commit dans le submodule puis enregistrement dans le parent).

## Questions ouvertes

1. Réglage « Mettre à jour les submodules après un pull ou un checkout » : désactivé par défaut
   (proposé) ou activé ?
2. L'onglet d'un submodule : onglet ordinaire (proposé) ou vue intégrée dans l'onglet du parent ?
3. Alt+↑ pour revenir au parent : d'accord, ou pas de raccourci par défaut ?
