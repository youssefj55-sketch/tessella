# ADR 0015 : graphe global et local en WebGL2

Statut : accepté.

## Contexte

Le graphe est une des vues les plus citées, et une des plus critiquées pour sa lenteur
sur les grands vaults (PAIN_POINTS : graphe illisible et saccadé au-delà de quelques
milliers de notes). Objectifs de FEATURES (F25–F27) : 60 images par seconde avec
10 000 nœuds, utilisable à 100 000, filtres avec la syntaxe de la recherche, groupes de
couleur, graphe local à profondeur réglable, navigation au clavier et lecteur d'écran.

Contraintes : aucune dépendance de rendu lourde (la WebView de Tauri sous Ubuntu est
WebKitGTK, qui fournit WebGL2) ; le fil principal doit rester libre pour l'éditeur ;
salle blanche (ADR 0002) : la disposition et le rendu sont conçus ici.

## Décision

- **Données dans le cœur Rust** (`graph.rs`). L'index fournit déjà les liens résolus ;
  `graph::build` produit des tableaux parallèles (identifiants, types, groupes, distance
  au centre) et une liste plate d'arêtes. Filtre et groupes utilisent l'analyseur de la
  recherche : une seule syntaxe dans toute l'application. Le graphe local est un
  parcours en largeur avec directions et profondeur. La commande tourne hors du fil de
  l'interface.
- **Disposition dans un Web Worker** (`layout.ts`, `layout.worker.ts`) : simulation de
  forces avec ressorts sur les liens, gravité vers le centre, et répulsion
  Barnes–Hut (arbre quaternaire dans des tableaux typés réutilisés, aucune allocation par
  pas). Elle est déterministe (germes en spirale dorée, séparation des points confondus
  par un générateur fixe). Le worker envoie les positions en transférant le tampon,
  sans copie. Sans worker, la même boucle tourne par tranches de 6 ms sur le fil
  principal.
- **Rendu WebGL2 instancié** (`render.ts`) : un quad par nœud dessiné en disque par le
  fragment shader (anneau pour la sélection), liens en `GL_LINES` indexés en `u32`, un
  second tampon d'indices pour les liens en évidence. Repli Canvas 2D si WebGL2 manque.
  Les noms sont dessinés sur un canvas 2D superposé, avec une grille de collision qui
  évite les chevauchements et ne montre que les nœuds importants en vue éloignée.
- **Dessin à la demande** : aucune boucle d'animation quand rien ne bouge ; une image est
  demandée quand les positions, la caméra, la sélection ou la taille changent.
- **Accessibilité** : le canvas est une `application` nommée avec le nombre de nœuds et
  de liens ; les flèches vont d'un nœud lié à l'autre (cône de direction), Entrée ouvre,
  chaque déplacement est annoncé dans une région live (nom, type, nombre de liens et
  voisins).
- **Réglages par vault** (`vaults/<id>.json`, jamais dans le vault, ADR 0008) : filtre,
  options, groupes, forces, taille des nœuds, seuil des noms, profondeur du graphe local.

## Conséquences

- Les mesures (bench-results/graph-*.json, `ui/e2e/graph-bench.mjs`) sont prises dans
  l'application réelle ; sous Xvfb le GPU est le rasteriseur logiciel de Mesa, donc les
  images par seconde y sont un minimum.
- Les scripts de test WebDriver tournent dans un autre monde JavaScript que la page :
  le graphe répond à une sonde par attribut et événement DOM (`tessella-probe`), qui
  n'expose que des statistiques.
- Pas de rendu 3D ni de physique sur GPU : la répulsion Barnes–Hut en O(n log n) dans un
  worker suffit aux objectifs ; un passage en compute shader reste possible plus tard.

## Complément : rendu des liens (décidé après mesure)

Les premières mesures sur le rasteriseur logiciel ont montré que les liens coûtaient
l'essentiel d'une image (environ 33 ms pour 60 000 lignes), puis l'anticrénelage
matériel (MSAA). Décisions :

- **Pas de MSAA** (`antialias: false`) : le bord des nœuds est adouci dans le shader.
- **Couche de liens** : les liens sont dessinés dans une texture.
  - Une couche « fixe » en pleine résolution, avec une marge autour de la vue (moins de
    9 Mpx), est réutilisée tant que seule la caméra bouge et que le zoom reste entre la
    moitié et le double de celui du dessin. Elle est placée par un quad texturé.
  - Une couche « grossière », à 0,5 ou 0,35 de la résolution, sert seulement quand les
    nœuds bougent.
  - Une image exacte est redessinée 120 ms après l'arrêt du mouvement, ou dès que la
    disposition se stabilise.
  - Les liens éclairés (voisins de la sélection) sont toujours dessinés nets.
- **Résolution adaptative** : le niveau baisse quand l'intervalle moyen entre images
  dépasse 22 ms pendant 6 images (2 au-delà de 80 ms) ; il revient au niveau 0 à chaque
  nouveau graphe.
- **Échantillon de liens** : les liens sont mélangés une fois, de façon déterministe.
  Au niveau le plus bas, pendant un mouvement, seuls les 60 000 premiers sont dessinés,
  ce qui donne un échantillon uniforme. L'image exacte les dessine tous.

Mesures (rendu logiciel, sans GPU, détail dans PROGRESS.md, M6) :

- 10 000 nœuds : zoom à 32–35 i/s, image de 12 ms.
- 100 000 nœuds : zoom à 11,6 i/s.

L'objectif de 60 i/s n'est pas démontré tant qu'une mesure sur un vrai GPU manque.
