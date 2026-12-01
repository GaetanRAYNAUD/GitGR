---
version: 1
slug: "site"
primary_target: "site"
related_targets: []
---

# Site GitGR (site/)

Site statique Astro sur GitHub Pages (https://git.gaetanraynaud.fr), FR (/) et EN (/en/). Trois pages : accueil (Persuade), Télécharger (Operate), Changelog (Read). Visiteurs : développeurs venus de GitHub ou d'un lien, qui veulent comprendre GitGR en quelques secondes puis récupérer l'installateur de leur système. Données lues au build : dernière release publiée (`gh api`, fichiers, tailles, date, commit) et `CHANGELOG.md` (« Non publié » ignoré ; notes en français aussi sur /en/, avec une mention). Captures de l'app tirées de l'interface simulée, en clair et en sombre, suivant le thème. macOS proposé, marqué « non testé ». Clair / sombre selon le système avec bascule ; tout au clavier.

## Direction contract

THESIS: la page se lit comme le graphe des commits de GitGR. Elle refuse le héros centré sur une rangée de cartes : chaque section est un commit posé sur sa voie, et le téléchargement est HEAD.

OWN-WORLD: le monde de l'app, L'Établi : gris bleutés à plat (bg, panel, border de 1px), Inter, mono pour SHA, fichiers et refs. La couleur vive vient seulement des voies g0 à g7, des puces de branches et de tags et du vert / jaune / rouge du diff ; accent-fill pour le seul bouton plein.

STORY: le visiteur comprend « client Git de bureau, le bon profil à chaque dépôt », croit sur captures réelles (profils, graphe, PR / CI, conflits, rapidité), puis télécharge le fichier de son système ou lit ce qui a changé.

FIRST VIEWPORT: barre de 52px (logo, liens, FR / EN, thème, GitHub). Gouttière de voies à gauche (main en g0 sur toute la hauteur) ; nœud HEAD à hauteur du titre. Puces « main » et « v0.5.0 », SHA court et date en mono ; titre de 46px ; phrase de pitch ; bouton Télécharger pour <OS> avec le nom du fichier en mono à côté. Le début du premier commit de fonctionnalité (branche g1 qui part de main) entre dans le pli.

FORM: « journal des commits », 2e de ma liste ordonnée ; seed: eb76910f95b60638.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
