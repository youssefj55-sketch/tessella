# ADR 0016 : publication en site statique

Statut : accepté.

## Contexte

La publication de notes sur le web est un service payant chez Obsidian, et une plainte
récurrente (PAIN_POINTS P10). FEATURES F101 vise un export gratuit en site statique,
avec liens résolus, graphe et recherche côté lecteur. Contraintes propres à Tessella :
aucune donnée ne sort sans le vouloir (un vault mêle souvent notes publiques et
privées), aucune requête réseau, un site qui marche aussi ouvert depuis un dossier, et la
salle blanche (ADR 0002) : la mise en page et le script du site sont conçus ici.

## Décision

- **Sélection prudente par défaut** : seules les notes avec `publish: true` sont
  publiées ; « toutes » exclut encore `publish: false` ; un filtre en syntaxe de
  recherche réduit la sélection. L'aperçu du nombre de notes précède tout export.
- **Le résolveur décide de ce qui sort.** Le rendu réutilise `render::render` (le même
  que le mode lecture) avec un résolveur qui refuse les notes non publiées, les Canvas et
  les `.base`. Un lien refusé devient un `<span>` sans adresse ni nom de cible ; une
  intégration refusée n'est pas lue. Seules les pièces jointes réellement affichées sont
  copiées. Les liens retour, le graphe et les pages d'étiquettes ne comptent que les
  notes publiées. Un test vérifie qu'un secret d'une note exclue n'apparaît dans aucun
  fichier du site.
- **Requêtes exécutées à l'export** : les blocs `tql` sont remplacés par leur résultat,
  restreint aux notes publiées ; le site ne contient ni moteur de requêtes ni index.
- **Adresses** : une note `a/b.md` devient `a/b.html`, les pièces jointes gardent leur
  chemin ; les noms réservés (`index`, `notes`, `graph`, `404`, `_site/`, `tags/`…) et les
  collisions sans tenir compte de la casse reçoivent un suffixe `-2`, `-3` ; un dossier
  du vault sous un dossier réservé est déplacé (`tags-2/`). Toutes les URL sont
  relatives, donc le site marche dans un sous-dossier, sur un domaine ou depuis
  `file://`.
- **Scripts classiques, pas de modules ni de fetch** : les navigateurs refusent modules
  et fetch en `file://`. Le script du site (`ui/src/site`, 24 Kio) et les données
  (`nav-data.js`, `search-data.js`, `graph-data.js`, index de mots) sont des fichiers
  `<script>` chargés à la demande. KaTeX, Mermaid et la coloration (grammaires de
  CodeMirror, réutilisées de l'éditeur) ne sont chargés que par les pages qui en ont
  besoin. Les pages restent lisibles sans JavaScript.
- **Aucune requête extérieure** : une Content-Security-Policy dans chaque page
  n'autorise que `'self'` ; les polices de KaTeX sont incluses (WOFF2 seulement).
  `_site/LICENSES.txt` reprend la licence de chaque paquet inclus, relevée par le
  script de construction à partir des modules réellement empaquetés.
- **Recherche des grands sites** : le texte de recherche est limité à 40 Mo pour tout le
  site. Au-delà, chaque note garde son début (au moins 400 caractères ; titres et
  intertitres toujours complets) et un **index de mots** couvre la suite : un fichier par
  paire de premiers caractères (`_site/words/<hex>.js`), numéros de notes en différences
  base 36, chargé seulement pour les mots tapés. Le début d'une note se cherche par
  sous-chaîne, la suite par début de mot.
- **Dossier de sortie sûr** : jamais dans le vault ni autour de lui ; un dossier existant
  n'est remplacé que s'il est vide ou porte le marqueur `.tessella-site`. Le site est
  écrit à côté (`.<nom>.tessella-new-<pid>`) puis échangé par renommages : un export
  interrompu laisse l'ancien site intact.
- **Déterministe et parallèle** : rendu des pages en parallèle (rayon) et écrit au fil de
  l'eau, résultat trié ; deux exports du même vault sont identiques octet par octet.
- **Deux entrées** : la fenêtre « Publier en site statique » (options gardées dans les
  réglages du vault, hors du vault, ADR 0008) et `tessella publish` en ligne de commande,
  qui n'écrit pas de cache. « Ouvrir le site » passe par une commande Rust qui n'ouvre
  que l'`index.html` d'un dossier portant le marqueur.

## Conséquences

- Mermaid pèse 5,3 Mio et la coloration 1,5 Mio : chaque site fait au moins 7,7 Mo, mais
  le lecteur ne télécharge ces fichiers que sur les pages qui en contiennent. Les
  scripts sont intégrés au binaire à la compilation (`build.rs`).
- La recherche du site trouve la suite des longues notes par début de mot seulement, et
  seulement sur les sites de plus de 40 Mo de texte (rapport d'export et fenêtre le
  disent).
- Sur 100 000 notes, l'arbre des dossiers charge 5,3 Mo de données après l'affichage de
  la page (le texte est affiché avant). Un découpage par dossier reste possible.
- Pas de thème personnalisé ni de domaine géré : le site est un dossier, l'hébergement
  reste au choix de l'utilisateur (docs/PUBLISH.md).
