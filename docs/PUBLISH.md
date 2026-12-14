# Publier en site statique

Tessella transforme des notes en site web : des fichiers HTML ordinaires, à ouvrir
directement depuis un dossier ou à déposer sur n'importe quel hébergement de fichiers
statiques. Aucun compte, aucun serveur à faire tourner, aucune requête vers l'extérieur.

- **Dans l'application** : commande « Publier en site statique… » (Ctrl+P puis
  « publier »).
- **En ligne de commande** : `tessella publish [OPTION]... VAULT DOSSIER`, sans ouvrir de
  fenêtre (scripts, intégration continue).

## Quelles notes sont publiées

Par défaut, **seules les notes qui le demandent** sont publiées : celles qui ont la
propriété `publish: true` (ou `yes`, `oui`).

```yaml
---
publish: true
---
```

- « Toutes les notes » (`--all`) publie tout, sauf les notes avec `publish: false`.
- Un **filtre** en syntaxe de recherche réduit encore la sélection, par exemple
  `path:Blog`, `tag:#public` ou `-tag:#brouillon`.
- La fenêtre affiche avant tout export combien de notes seront publiées et combien sont
  laissées de côté.

Ce qui n'est pas publié ne laisse aucune trace dans le site :

- un lien vers une note non publiée devient du simple texte, sans adresse ni nom de
  fichier ; une note intégrée (`![[…]]`) non publiée n'est pas affichée ;
- les liens retour ne viennent que de notes publiées ;
- seules les pièces jointes affichées par une page publiée sont copiées ;
- les fichiers Canvas et `.base` ne sont jamais copiés ;
- les blocs de requête (`tql`) sont exécutés au moment de l'export et ne montrent que des
  notes publiées.

## Ce que contient le site

- Une page par note : propriétés, étiquettes, table des matières, liens retour, graphe
  local, callouts repliables, formules, diagrammes Mermaid, coloration du code, cases à
  cocher (en lecture seule).
- Une page d'accueil (la note choisie, sinon la liste des notes), la liste de toutes les
  notes, une page par étiquette (étiquettes imbriquées comprises), le graphe global et
  une page 404.
- Un arbre des dossiers, une **recherche** (touche `/` ou Ctrl+K) qui ignore accents et
  majuscules, un graphe navigable au clavier.
- `sitemap.xml` si l'adresse publique est donnée.
- Des pages lisibles sans JavaScript ; le script n'ajoute que la recherche, le graphe,
  l'arbre et les bibliothèques de formules et de diagrammes, chargées seulement sur les
  pages qui en ont besoin.
- Thème clair ou sombre selon le système du lecteur, mise en page pour mobile et pour
  l'impression.
- `_site/LICENSES.txt` : licences des bibliothèques incluses dans le site.

Les sites très grands (plus de 40 Mo de texte) gardent pour la recherche le début de
chaque note, et un index de mots découpé en petits fichiers, chargés à la demande,
couvre la suite : au-delà du début d'une note, un mot est trouvé par son commencement
(« éléph » trouve « éléphant »), pas par un morceau du milieu.

## Le dossier du site

Le dossier choisi doit être **hors du vault**, et soit ne pas exister, soit être vide, soit
avoir été créé par un export précédent (il contient alors le fichier `.tessella-site`).
Il est alors remplacé en entier : le nouveau site est écrit à côté puis mis à sa place
d'un coup, si bien qu'un export interrompu laisse l'ancien site intact. Un dossier qui
contient autre chose est refusé.

Le même vault exporté deux fois donne des fichiers identiques octet par octet.

## Options de la ligne de commande

| Option | Effet |
|---|---|
| `--all` | toutes les notes, sauf `publish: false` |
| `--filter REQUÊTE` | seulement les notes qui correspondent |
| `--title TEXTE` | nom du site (par défaut, le nom du dossier du vault) |
| `--home NOTE` | note affichée en page d'accueil |
| `--lang fr\|en` | langue des textes du site (par défaut : en) |
| `--base-url URL` | adresse publique, pour `sitemap.xml` |
| `--utc-offset MINUTES` | fuseau de `today()` dans les requêtes |
| `--no-search`, `--no-graph`, `--no-backlinks`, `--no-properties` | retirer un élément |

Codes de sortie : 0 en cas de succès, 1 si l'export échoue, 2 pour une option inconnue.

## Héberger le site

Le dossier se dépose tel quel. Quelques exemples :

- **Sur son ordinateur** : ouvrir `index.html` dans un navigateur.
- **GitHub Pages, Codeberg Pages, GitLab Pages** : publier le dossier comme site ; le
  fichier `.nojekyll` est déjà présent.
- **Un serveur web** (nginx, Apache, Caddy) : copier le dossier dans la racine du site,
  par exemple avec `rsync -a --delete site/ serveur:/var/www/notes/`.

Pour un export automatique, par exemple dans une tâche planifiée :

```sh
tessella publish --title "Mes notes" --home Accueil --lang fr \
  --base-url https://exemple.org/notes/ ~/Notes ~/site
```

Le site déclare une politique de sécurité (Content-Security-Policy) qui n'autorise que
ses propres fichiers : il ne charge ni police, ni script, ni statistique d'ailleurs.
