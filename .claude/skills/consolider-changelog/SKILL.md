---
name: consolider-changelog
description: Consolide les notes de version de GitGR — la section « Non publié » de CHANGELOG.md, ou celle d'une version dont la release GitHub est en brouillon — en une liste courte et lisible, rangée en « Nouveautés et améliorations » puis « Corrections », et met à jour la release en brouillon. Utiliser quand l'utilisateur dit « consolide le changelog », « nettoie les notes de version », « prépare les notes de la release », « lance consolider-changelog », ou après « Nouvelle version », avant de publier la release.
---

# Consolider le changelog

Chaque PR ajoute ses lignes sous « Non publié » dans `CHANGELOG.md`. Au fil des PR, la liste
s'allonge, se répète (un même sujet fait en plusieurs PR) et entre dans des détails qui ne
servent pas l'utilisateur. Ce texte devient les notes de la release GitHub (page ouverte par
« Notes de version » dans l'app) : il doit se lire en une minute.

## 1. Trouver la section

- **Après « Nouvelle version »** (cas normal) : la release la plus récente est en brouillon.
  `gh release list --limit 5` → la version `x.y.z` marquée *Draft*. Sa section est
  `## [x.y.z] — date` dans `CHANGELOG.md` sur `main` (le workflow l'a déjà renommée).
  `git pull` d'abord : le commit « Version x.y.z » vient du workflow.
- **Avant la version** (l'utilisateur le demande) : la section `## Non publié`.
- Ne toucher qu'à cette section ; les versions déjà publiées restent telles quelles.

Pour savoir d'où vient une ligne et si c'est une correction : `git log -S "<début de la ligne>"
--oneline -- CHANGELOG.md`, puis le titre de la PR (`fix/…` ou `feat/…`, « Revue … »).

## 2. Règles d'écriture

Structure de la section (rien d'autre, pas d'introduction) :

```markdown
## [x.y.z] — 2026-12-01

### Nouveautés et améliorations

- **Sujet** : ce qui change, en une ou deux phrases courtes.

### Corrections

- **Sujet** : ce qui était faux et ne l'est plus.
```

- **Deux groupes seulement.** « Nouveautés et améliorations » : nouvelles fonctions et changements
  de comportement voulus. « Corrections » : ce qui ne marchait pas (blocage, perte de données,
  mauvais résultat, réglage non gardé, texte trompeur). Un groupe vide est omis.
- **Pas de correction d'une nouveauté de la même version** : pour l'utilisateur, une fonction
  arrivée dans cette version n'a jamais eu ce bug. La ligne tombe (ou se fond dans la puce de la
  nouveauté si elle change l'usage). Vérifier avec le tag précédent : `git show vA.B.C:<fichier>`
  ou `git grep <texte> vA.B.C -- src`.
- **Une puce par sujet** (CI, Issues, PR / MR, Conflits, Diff, Graphe, Palette de commandes,
  Bisect, Worktrees…), sujet en gras en tête. Les lignes de plusieurs PR sur le même sujet
  fusionnent en une puce ; si elle dépasse trois phrases, garder l'essentiel.
- **Revues d'interface (Impeccable) : une seule puce générique.** Tout ce qui vient d'une passe
  `/impeccable` — clavier (tabulations, flèches, Maj+F10, focus rendu), accessibilité (lecteurs
  d'écran), libellés, contrastes en thème sombre, mise en page, états vides, « Réessayer »,
  raisons des boutons grisés — devient une puce du type « **Interface** : refonte des écrans et
  des menus — tout se fait au clavier, … ». Un vrai changement de comportement sorti d'une revue
  (une confirmation supprimée, un enregistrement automatique) peut y être nommé en quelques mots.
- **Dire ce qui change, pas comment.** Pas d'ordre de tri détaillé, de liste de touches, de nom de
  fichier, de seuil ou de cas limite sauf s'il change l'usage. Exemple :
  « la liste des branches cibles met en tête la branche par défaut du dépôt, puis les branches
  utilisées récemment, puis les autres par ordre alphabétique » →
  « branches cibles triées : par défaut, récentes, puis alphabétique ».
  Un raccourci clavier se garde quand c'est le moyen d'accès à une nouveauté (Ctrl+P, F1).
- Écrit pour l'utilisateur, en français, au présent ; pas de nom de composant, de PR ni de
  commit. Rien d'interne (tests, CI du dépôt, refactorisation) sauf effet visible.
- Ne rien inventer : chaque puce s'appuie sur des lignes existantes. Une ligne qui ne rentre
  dans rien et n'apporte rien à l'utilisateur peut tomber ; le dire à l'utilisateur.
- Ordre : des sujets les plus importants (grosses nouveautés) aux plus petits ; la puce
  Interface en fin de « Nouveautés et améliorations ».
- Garder `## Non publié` (même vide) au-dessus de la section si elle existe :
  `scripts/release.mjs` en a besoin.

## 3. Vérifier

- `node scripts/release.mjs notes <x.y.z>` (ou rien pour « Non publié » : relire le fichier)
  affiche la section complète, sous-titres `###` compris.
- Montrer le résultat à l'utilisateur (nombre de lignes avant → après, puces tombées) avant de
  pousser si le tri a demandé des choix discutables.

## 4. Enregistrer et mettre à jour la release

`CHANGELOG.md` est une doc simple : commit et push directs sur `main`, sans PR
(« Changelog : notes de la x.y.z consolidées »). Si une PR ouverte ajoute une ligne sous
« Non publié », elle sera en conflit : la remettre dans le nouveau format sur sa branche.

Release en brouillon (seulement si elle existe, jamais la publier soi-même) :

```bash
v=x.y.z; d=$(mktemp -d)
node scripts/release.mjs notes "$v" > "$d/raw.md"
# Page de la release : les notes, puis le bloc d'installation (comme release.yml).
cat "$d/raw.md" .github/release-install.md > "$d/notes.md"
sed -i "s/{{version}}/$v/g" "$d/notes.md"
gh release edit "v$v" --notes-file "$d/notes.md"
# Manifeste de l'updater (champ notes) : les mêmes notes, sans le bloc d'installation.
gh release download "v$v" -p latest.json -D "$d" --clobber
node -e 'const fs=require("fs");const [m,n]=process.argv.slice(1);const j=JSON.parse(fs.readFileSync(m,"utf8"));j.notes=fs.readFileSync(n,"utf8").trim();fs.writeFileSync(m,JSON.stringify(j,null,2)+"\n")' "$d/latest.json" "$d/raw.md"
gh release upload "v$v" "$d/latest.json" --clobber
```

Finir en donnant le lien de la release en brouillon : c'est à l'utilisateur de la publier.
