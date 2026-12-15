# BENCHMARK_REPORT.md — mesures de Tessella

Ce rapport donne les mesures de Tessella sur le code final, la machine qui les a faites,
la méthode et ses limites. Chaque chiffre des tableaux vient d'un fichier de
[`bench-results/`](bench-results/) ; les tableaux principaux sont produits par
`scripts/bench/report_tables.py`. Aucun chiffre n'est estimé.

**Obsidian n'a pas été mesuré.** Ses conditions d'utilisation (obsidian.md/terms)
interdisent de s'en servir pour développer un produit concurrent, ce qu'est Tessella.
La section 6 cite des mesures d'Obsidian publiées par des tiers, marquées
« non mesuré par nous ». L'objectif « démarrage et RAM au repos ≤ 50 % d'Obsidian » ne
peut donc pas être vérifié directement ; la section 6 dit ce que l'on peut en conclure.

## 1. Résumé

| Objectif (BENCHMARK_PROTOCOL.md) | Résultat | Atteint ? |
|---|---|---|
| Recherche < 50 ms sur 100 000 notes | pire médiane 15,1 ms, pire maximum 28,2 ms sur 18 requêtes | oui |
| Frappe < 16 ms | touche → image qui dessine le caractère : 10 à 11 ms en médiane, p95 17 à 18 ms ; touche → image suivante : 24 à 27 ms en médiane | oui en médiane pour la première mesure ; le p95 dépasse de 1 à 2 ms ; non pour la borne haute (voir 3.3) |
| Graphe à 60 i/s avec 10 000 nœuds | 32 à 35 i/s en zoom, sans GPU | **non vérifié** : pas de GPU dans la machine de mesure |
| Graphe utilisable à 100 000 nœuds | affiché en 3,9 s, zoom à 11,6 i/s sans GPU, disposition stable après 122 s | utilisable, mais lent à se stabiliser |
| Démarrage et RAM au repos ≤ 50 % d'Obsidian | voir section 6 | **non vérifiable directement** |
| Sélecteur rapide < 5 ms sur 100 000 notes (FEATURES F63) | pire médiane 3,6 ms ; un maximum isolé à 15,4 ms | oui en médiane |
| Démarrage (note éditable) | à chaud 1,3 s, 2,0 s et 3,2 s ; à froid 1,4 s, 1,9 s et 4,5 s (1 000, 10 000, 100 000 notes) | mesuré ; pas d'objectif absolu |
| RAM au repos | 414 Mio, 483 Mio et 1 019 Mio (mêmes tailles) | mesuré ; pas d'objectif absolu |
| Zéro télémétrie | aucune connexion réseau sans réglage de l'utilisateur (README, « Vie privée ») | oui |

## 2. Machine et conditions

| | |
|---|---|
| Processeur | Intel Xeon @ 2,10 GHz, 4 cœurs (machine virtuelle) |
| Mémoire | 16 Gio |
| Disque | disque virtuel (`/dev/vda`), non rotatif |
| Système | Ubuntu 24.04.5 LTS, noyau 6.18.44 |
| Affichage | Xvfb (X11 virtuel), 1280×800 pour l'application, 1600×1000 pour le graphe ; **pas de GPU** (pas de `/dev/dri`) : WebGL passe par le rasteriseur logiciel de Mesa |
| Moteur web | WebKitGTK 2.52.6 (libwebkit2gtk-4.1) |
| Version mesurée | application : commit `9a0e00f` ; cœur : commit `de8c28c` (le code du cœur et du banc n'a pas changé depuis) ; graphe, synchronisation et publication : voir leur section |

C'est une machine défavorable pour tout ce qui dessine : sans GPU et sans vrai écran, les
images de la vue web sont produites en logiciel. Les mesures sur un poste Ubuntu réel
restent à faire.

## 3. Application entière

Méthode : `scripts/bench/app.mjs`, selon BENCHMARK_PROTOCOL.md. Chaque série part
de dossiers de configuration, de cache et de données neufs (variables XDG). Chaque
lancement reçoit la première note du coffre en argument, le coffre étant déclaré comme déjà ouvert (comme
pour un utilisateur qui ouvre une note depuis Fichiers). L'application écrit l'instant
où la note est à l'écran et éditable (deux images après la création de l'éditeur) quand
`TESSELLA_BENCH=1`.

Une première version de ce banc ouvrait sans le vouloir un sous-dossier de 50 notes au
lieu du coffre (voir PROGRESS.md, M11). Ses chiffres de démarrage et de RAM au repos
étaient faux pour toutes les tailles ; ils ont été écartés, le banc corrigé et toutes les
mesures de l'application refaites.

- **Première ouverture** : aucun index sur le disque ; l'application le construit avant
  d'afficher la note, puis l'écrit 3 s plus tard. Le banc vérifie qu'un seul index, celui
  du coffre entier, a été écrit.
- **Démarrage à chaud** : lancements suivants, index lu sur le disque, caches du système
  gardés.
- **Démarrage à froid** : `sync; echo 3 > /proc/sys/vm/drop_caches` avant chaque lancement.
- **RAM au repos** : somme du PSS (`/proc/<pid>/smaps_rollup`) de tous les processus de
  l'application (Tessella et les processus WebKit), 60 s après l'ouverture, à chacun des
  10 lancements à froid.
- **RAM en charge** : 20 notes ouvertes en onglets, une recherche, le graphe global ;
  mesurée 10 s après.
- **Frappe** : 1 000 touches dans une note de 5 000 lignes, deux mesures (voir 3.3).

### 3.1 Résultats

| Mesure | 1 000 notes | 10 000 notes | 100 000 notes |
|---|---|---|---|
| Première ouverture (index construit) | 2 505 ms | 3 613 ms | 14 612 ms |
| Démarrage à chaud, médiane (min à max), 10 essais | 1 292 ms (1 264 à 1 410) | 1 978 ms (1 795 à 2 137) | 3 150 ms (3 082 à 3 301) |
| Démarrage à froid, caches vidés, 10 essais | 1 446 ms (1 316 à 1 789) | 1 908 ms (1 602 à 2 263) | 4 490 ms (4 119 à 5 961) |
| RAM au repos (PSS, tous processus, 60 s) | 414,3 Mio (411,8 à 419,0) | 482,7 Mio (480,0 à 489,2) | 1 018,5 Mio (979,5 à 1 021,7) |
| RAM en charge (21 onglets, recherche, graphe) | 748,3 Mio | 789,2 Mio | 1 402,9 Mio |
| Frappe, touche → image qui dessine le caractère | 11 ms (p95 18) | 11 ms (p95 18) | 10 ms (p95 17) |
| Frappe, touche → image suivante (borne haute) | 27 ms (p95 37) | 26 ms (p95 35) | 24 ms (p95 33) |
| Commit mesuré | `9a0e00f` | `9a0e00f` | `9a0e00f` |

### 3.2 Où va la mémoire

Au repos, PSS de chaque processus (premier lancement à froid de chaque série) :

| Processus | 1 000 notes | 10 000 notes | 100 000 notes |
|---|---|---|---|
| `tessella` (Rust : index, recherche, fichiers) | 101 Mio | 128 Mio | 441 Mio |
| Processus web de WebKit (interface, JavaScript) | 291 Mio | 341 Mio | 561 Mio |
| Processus réseau de WebKit | 20 Mio | 20 Mio | 20 Mio |

À 1 000 notes, le processus web de WebKit fait 70 % du total : c'est le coût fixe d'une
interface web (CodeMirror, panneaux, moteur JavaScript). Les deux processus grossissent
avec le coffre. Côté Rust, c'est l'index (55 Mo sur le disque à 100 000 notes, plus
gros en mémoire). Côté page, la part qui croît fait environ 2,8 Kio par note ; la
cause la plus probable est la liste des fichiers que l'interface garde pour
l'explorateur, l'autocomplétion des liens et les propriétés (déduit du code, pas mesuré
séparément). Réduire cette part demanderait de ne charger dans la page que les
dossiers visibles ; ce n'est pas fait.

### 3.3 Latence de frappe : deux mesures

- **Touche → image qui dessine le caractère** : temps entre l'événement clavier et
  l'`requestAnimationFrame` suivant, c'est-à-dire l'image qui contient le caractère tapé.
  C'est la mesure qui correspond à l'objectif de 16 ms.
- **Touche → image suivante** : jusqu'au deuxième `requestAnimationFrame`. C'est une
  borne haute : elle ajoute l'attente d'une image entière à 60 i/s (16,7 ms), qui ne
  dépend pas de Tessella.

Le travail de Tessella par touche est d'environ 4 ms (`BENCH_DIAG=1`). Le reste est
l'attente des images. La première mesure est sous 16 ms en médiane (10 à 11 ms) ; son
p95 est de 17 à 18 ms. La borne haute ne l'est pas (24 à 27 ms en médiane).

Ce résultat tient à un correctif de la dépendance @lezer/markdown (ADR 0020) : sans lui,
une note sans ligne vide était réanalysée depuis le début à chaque touche (45 à 51 ms par
touche avant). Le correctif n'a pas été proposé en amont ; cela demande l'accord de
l'utilisateur, car c'est une publication.

## 4. Cœur (Rust, sans interface)

Méthode : `tessella-bench all <coffre> --runs 10` sur les coffres synthétiques
(`tessella-bench gen --seed 42`). Chaque requête est lancée 10 fois ; on donne la
médiane et le maximum. `scripts/bench_check.py` compare ces chiffres en CI.

| Mesure (cœur seul) | 1 000 notes | 10 000 notes | 100 000 notes |
|---|---|---|---|
| Indexation complète | 120 ms | 1 163 ms | 9 640 ms |
| Mémoire du processus après indexation (RSS) | 46 Mo | 114 Mo | 406 Mo |
| Recherche, pire médiane sur 18 requêtes | 2,02 ms | 2,73 ms | 15,09 ms |
| Recherche, pire maximum sur 18 requêtes | 3,75 ms | 8,42 ms | 28,20 ms |
| Sélecteur rapide, pire médiane (8 requêtes) | 0,14 ms | 0,91 ms | 3,60 ms |
| Sélecteur rapide, pire maximum | 0,39 ms | 5,64 ms | 15,42 ms |
| Requêtes TQL, pire médiane (5 requêtes) | 1,03 ms | 10,29 ms | 142,07 ms |

Détail de la recherche sur 100 000 notes (médiane et maximum sur 10 essais) :

| Requête | Résultats | Médiane | Maximum |
|---|---|---|---|
| `zxqrareone` | 1 | 2,35 ms | 7,34 ms |
| `zxqrareten` | 10 | 2,03 ms | 2,87 ms |
| `zxqrarehundred` | 100 | 3,03 ms | 3,60 ms |
| `kalo` | 73 258 | 7,15 ms | 12,60 ms |
| `ka` | 100 000 | 15,09 ms | 28,20 ms |
| `"rare marker"` | 100 | 6,46 ms | 6,82 ms |
| `tag:#t3` | 12 124 | 2,53 ms | 2,70 ms |
| `tag:area` | 66 920 | 8,04 ms | 11,99 ms |
| `[status:done]` | 24 794 | 1,84 ms | 2,43 ms |
| `[score:<10]` | 10 015 | 1,38 ms | 1,69 ms |
| `file:000123` | 1 | 3,65 ms | 5,16 ms |
| `path:d1/d2` | 2 000 | 2,36 ms | 5,70 ms |
| `zxqrarehundred OR zxqrareten` | 100 | 5,12 ms | 5,88 ms |
| `kalo -mine` | 29 681 | 8,80 ms | 10,46 ms |
| `task-todo:kalo` | 3 708 | 9,89 ms | 10,40 ms |
| `line:(rare marker)` | 100 | 3,04 ms | 3,31 ms |
| `/zxqrare(one|ten)/` | 10 | 8,36 ms | 14,02 ms |
| `section:(zxqrareten marker)` | 10 | 1,91 ms | 2,08 ms |

Les requêtes TQL les plus lourdes (tri ou regroupement de tout le coffre) prennent
115 à 142 ms à 100 000 notes. Aucun objectif chiffré ne porte sur elles ; un bloc de
requête s'affiche sans bloquer la frappe, mais ce temps se voit.

## 5. Autres mesures

Ces mesures ont été faites plus tôt dans le projet, et n'ont pas été refaites sur le
commit final. Vérifié avec `git log` : le code du graphe n'a pas changé depuis ; celui de
la synchronisation et de la publication n'a reçu qu'une réorganisation de la
configuration TLS et un réglage des médias distants, sans effet attendu sur ces temps.
L'index du cœur, qu'elles utilisent, a gagné depuis une clé repliée par fichier pour le
sélecteur rapide.

### 5.1 Graphe

`ui/e2e/graph-bench.mjs`, 13 déc. 2026 (commit `35f611d`), rendu logiciel, fenêtre
1600×1000. WebKit masque le nom du rendu WebGL (`bench-results/graph-*.json` indique
« Apple GPU ») ; le rendu réel est le rasteriseur logiciel de Mesa.

| Coffre | Graphe affiché | Pendant la disposition | Disposition stable après | Zoom sur graphe stable | Sélection au clavier |
|---|---|---|---|---|---|
| 10 000 notes | 0,7 à 1,5 s | 15 à 16 i/s | 6,8 à 6,9 s | 32 à 35 i/s, image 12 ms (p95 16 à 17 ms) | 93 à 112 ms |
| 100 000 notes | 3,9 s | 6,8 i/s | 122 s | 11,6 i/s, image 56 ms (p95 73 ms) | 0,5 s |

Le temps de dessin d'une image (12 ms à 10 000 nœuds) est sous le budget de 16 ms ;
l'écart avec 60 i/s vient de la présentation des images par la vue web sous Xvfb.
**L'objectif de 60 i/s n'est pas vérifié** : il faut une mesure sur une machine avec un
vrai GPU.

### 5.2 Synchronisation chiffrée

`tessella-sync` (bench des 13 et 14 déc. 2026), deux appareils et un serveur sur la même
machine, chiffrement de bout en bout compris.

| Coffre | Premier envoi | Premier téléchargement | Modification → autre appareil (médiane) | Cycle sans changement |
|---|---|---|---|---|
| 1 000 notes | 123 ms | 1,0 s | 59 ms | 5,9 ms |
| 10 000 notes | 1,5 s | 11,9 s | 85 ms | 40 ms |
| 100 000 notes | 11,8 s | 62,7 s | 620 ms | 312 ms |

### 5.3 Publication en site statique

| Coffre | Export (médiane) | Taille du site |
|---|---|---|
| 1 000 notes | 125 ms | 13 Mo |
| 10 000 notes | 1,7 s | 131 Mo |
| 100 000 notes | 25,5 s (1 essai) | 1,08 Go |

## 6. Obsidian : chiffres publics, non mesurés par nous

Ces chiffres viennent de tiers, sur d'autres machines, avec d'autres coffres, d'autres
versions et souvent des extensions. Ils ne se comparent pas directement aux nôtres. Ils
sont donnés pour situer les ordres de grandeur, rien de plus.

| Source (non mesuré par nous) | Contexte | Démarrage | Mémoire |
|---|---|---|---|
| forum.obsidian.md/t/performance-on-large-vaults/114864 | Obsidian 1.12.7, Windows 11, 999 fichiers, 9 extensions | 2 016 ms un jour, 10 317 ms un autre | non donnée |
| mike.bailey.net.au/notes/software/obsidian/performance/ | Obsidian 1.8.0, Fedora 40, 54 199 fichiers | 15 483 ms sans extension, 20 909 ms avec 19 | non donnée |
| note.com/biomatter/n/n1bd56290a730 (31 juil. 2026) | Mac, environ 104 000 fichiers | 8,7 s sans extension, 27,1 s avec | tas JavaScript de 2,6 à 3,3 Go |
| forum.obsidian.md/t/reducing-the-memory-footprint-of-obsidian/102332 (juin 2025) | 20 000 notes et 50 000 images | non donné | souvent 6 Go, jusqu'à 10 Go |

Ce que l'on peut en dire honnêtement :

- **Démarrage.** À taille comparable (1 000 notes), Tessella ouvre une note éditable en
  1,29 s à chaud et 1,45 s à froid. Le seul chiffre public trouvé à cette taille est de
  2 016 ms (ou 10 317 ms un autre jour), sur une autre machine. Contre 2 016 ms, Tessella
  serait à 64 à 72 %, donc **pas sous les 50 %** avec ce seul point ; contre 10 317 ms, il
  le serait largement. À 100 000 notes, Tessella ouvre en 3,2 s à chaud et 4,5 s à froid
  (14,6 s la toute première fois, index construit) ; les chiffres publiés pour
  104 000 fichiers sont de 8,7 s sans extension et 27,1 s avec. Cela irait dans le sens
  de l'objectif, mais la machine, le contenu et la méthode diffèrent.
- **Mémoire.** Aucune source publique ne donne la mémoire d'Obsidian au repos avec la même
  méthode (PSS de tous les processus). Les chiffres publics portent sur de gros coffres
  (2,6 à 3,3 Go de tas JavaScript, 6 à 10 Go au total) ; Tessella est à 1 019 Mio au
  repos à 100 000 notes, tous processus compris. L'écart est grand, mais ce n'est pas une
  mesure de l'objectif « ≤ 50 % » : il faudrait mesurer les deux sur la même machine.
- **Frappe.** Aucun chiffre public exploitable trouvé (seulement des impressions).

Pour vérifier l'objectif « ≤ 50 % », il faudrait qu'une personne qui n'est pas soumise à
la restriction des conditions d'utilisation d'Obsidian mesure les deux logiciels sur la
même machine avec BENCHMARK_PROTOCOL.md. Les scripts de Tessella sont prêts.

## 7. Ce qui n'est pas atteint ou pas vérifié

- **Graphe à 60 i/s** : non vérifié faute de GPU (32 à 35 i/s en rendu logiciel).
- **Frappe** : sous 16 ms en médiane pour l'image qui dessine le caractère, mais p95 à
  17 à 18 ms ; la borne haute (image suivante) est à 24 à 27 ms.
- **≤ 50 % d'Obsidian** : non vérifiable, voir section 6.
- **RAM au repos** : 414 Mio à 1 000 notes, dont 70 % pour le processus web de WebKit
  (coût fixe d'une interface web), et 1 019 Mio à 100 000 notes. La page garde la liste
  de tous les fichiers ; ne charger que les dossiers visibles la réduirait.
- **Démarrage à 100 000 notes** : 3,2 s à chaud, 4,5 s à froid ; la toute première
  ouverture d'un tel coffre construit l'index (14,6 s).
- **Graphe à 100 000 nœuds** : 2 minutes avant une disposition stable.
- **TQL à 100 000 notes** : 115 à 142 ms pour les requêtes qui trient tout le coffre.

## 8. Reproduire

```
cargo build --release -p tessella-bench
for n in 1000 10000 100000; do
  target/release/tessella-bench gen --notes $n --seed 42 --out /tmp/vault-$n
  target/release/tessella-bench all /tmp/vault-$n --runs 10 > bench-results/core-$n.json
done
(cd crates/tessella-app && cargo tauri build --no-bundle)
for n in 1000 10000 100000; do   # en root pour le démarrage à froid
  dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
    node scripts/bench/app.mjs --vault /tmp/vault-$n --runs 10 --idle 60
done
python3 scripts/bench/report_tables.py
```
