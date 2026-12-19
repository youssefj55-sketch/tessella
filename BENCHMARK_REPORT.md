# BENCHMARK_REPORT.md — mesures de Tessella

Ce rapport donne les mesures de Tessella, la machine qui les a faites, la méthode, les
résultats bruts et leurs limites. Chaque chiffre vient d'un fichier de
[`bench-results/`](bench-results/), cité à côté. Aucun chiffre n'est estimé.

**Obsidian n'a été ni installé, ni lancé, ni mesuré.** Ses conditions d'utilisation
excluent d'accéder au logiciel pour développer un produit concurrent. La section 6 cite
des chiffres publics de tiers, marqués « non mesuré par nous ».

## 0. Mesures du 19 déc. 2026, avec une référence dans les mêmes minutes

La machine était chargée par le test d'endurance pendant toute la série : les durées
absolues sont plus hautes qu'à vide. Chaque mesure a donc été faite aussi sur une
**version de référence**, dans les mêmes minutes et sur les mêmes coffres : c'est
l'écart avec elle qui montre l'effet du code. Fichiers, versions et commandes :
[`bench-results/2026-12-19/`](bench-results/2026-12-19/README.md).

Version mesurée : 0.2.2 installée par apt. Référence : 0.1.2 (paquet du 18 déc.).

| Mesure | 1 000 notes | 10 000 notes | 100 000 notes |
|---|---|---|---|
| Démarrage à froid, note éditable (médiane) | 1 265 ms (réf. 1 309), 10 essais | 1 584 ms (réf. 1 633), 10 essais | 4 164 ms (réf. 5 146), 5 essais |
| RAM au repos, PSS de tous les processus (médiane, 5 essais) | 335 Mio (réf. 355) | 379 Mio (réf. 396) | 772 Mio (réf. 810) |
| RAM en charge (21 onglets, une recherche, le graphe) | 694 Mio (réf. 705) | 775 Mio (réf. 770) | 1 376 Mio (réf. 1 319) |
| Frappe, touche → image qui dessine le caractère : p99 (médiane) | 32 ms (réf. 49), méd. 9 | **34 ms (réf. 76)**, méd. 10 | 44 ms (réf. 76), méd. 11 |
| Graphe, zoom d'un graphe posé | — | 22,0 i/s (réf. 20,0) | 7,8 i/s (réf. 7,7) |
| Graphe, affiché | — | 1 362 ms (réf. 1 416) | 3 648 ms (réf. 3 832) |

Frappe : 500 touches envoyées par `xdotool` à 10 par seconde à la fin de la note de
10 000 lignes du coffre. La note de 10 000 lignes est la même dans les trois coffres.

**Objectifs** :

- **frappe p99 < 25 ms dans une note de 10 000 lignes : non atteint** (34 ms), sur une
  machine chargée où la référence fait 76 ms. L'enregistrement et l'analyse sont sortis
  du chemin de la frappe (commit `7064a44`) ; la perte maximale après un arrêt brutal
  n'a pas augmenté (868 ms au pire, test d'endurance). À vide, une page WebKit qui ne
  contient qu'une zone de texte fait p99 19 ms sur cette machine (section 3.4) ; je n'ai
  pas pu mesurer Tessella à vide pendant le test d'endurance.
- **démarrage à froid < 1 s à 10 000 notes : non atteint** (section 0.1).
- **RAM à 100 000 notes** : 1 018 Mio le 18 déc., 772 Mio maintenant (mémoire rendue au
  système après l'ouverture, commit `9017af9`).

### 0.1 Où va le démarrage (10 000 notes, machine chargée)

`scripts/bench/startup.mjs` : l'app écrit l'instant de chaque phase quand
`TESSELLA_BENCH=1`. Médianes de 10 démarrages à froid de 0.2.2 (`startup-10000.json`) :

| Phase | ms | Qui |
|---|---|---|
| lancement → `main` (chargement du programme) | 57 | système |
| `main` → `setup` (Tauri, GTK, fenêtre) | 130 | Tauri, GTK |
| `setup` → `page` (démarrage du processus web) | 599 | **WebKit** |
| `page` → `script` (HTML, CSS, JavaScript chargés) | 134 | WebKit, taille du script |
| `script` → demande du coffre | 51 | Tessella |
| lecture de l'index (cache) et contrôle du disque | 163 | Tessella |
| surveillance des fichiers | 16 | Tessella |
| interface, liste des fichiers | 55 | Tessella |
| éditeur de la note | 108 | Tessella |
| note à l'écran, éditable | 200 | Tessella, WebKit |

Le démarrage de WebKit seul (`setup` → `page`) prend 599 ms, plus de la moitié du
budget d'une seconde. Deux réductions faites :

- le mode Vim n'est chargé que s'il est activé (script principal 1 189 → 1 069 ko,
  commit `4fe906d`) ;
- **l'index du coffre est lu pendant que WebKit démarre** (commit `a3f01bc`) : l'app
  ouvre dès `setup` le coffre que la page va demander, puis, à la demande, relit le
  disque pour ce qui a changé entre-temps. Phase de l'index : 163 → 33 ms à 10 000 notes,
  2 038 → 1 209 ms à 100 000. Démarrage complet en alternance avec 0.2.2
  (`startup-prefetch-*.json`) : **3 054 ms contre 3 549 à 100 000 notes** ; à 10 000,
  1 542 contre 1 503 ms, un écart dans le bruit de la machine chargée.

Ce qui reste à 10 000 notes, hors WebKit, est de l'ordre de 500 ms (interface, éditeur,
première image). Passer sous 1 s demanderait de retirer environ 400 ms de plus sur une
machine à vide (1 345 ms le 17 déc.) : je ne l'ai pas obtenu.

### 0.2 Graphe : de 32 à 21 i/s

Expliqué par des mesures sur la même machine
([`bench-results/proofs/graph-drop/`](bench-results/proofs/graph-drop/README.md)) :
le code du graphe n'a pas ralenti ; c'est la **surface dessinée** qui a grandi avec la
nouvelle mise en page (zone du graphe 1 060 × 866 le 13 déc., 1 288 × 932 maintenant).
Sans GPU, le rendu logiciel de Mesa coûte selon le nombre de pixels : images par seconde
× millions de pixels ≈ 26 à 27 dans toutes les mesures. Deux corrections essayées puis
retirées parce qu'elles n'aidaient pas (rendu à résolution réduite pendant le
mouvement : 16,6 à 17,2 i/s ; canevas opaque : 18,4 à 19 i/s). **Non corrigé** : sur
un vrai GPU, ce coût par pixel est très faible, et `scripts/bench/user-machine.sh`
le mesurera sur le poste de l'utilisateur. La note ouverte est remplie de l'accent ;
les noms de plus de 30 caractères sont coupés, avec le nom entier en infobulle.

## 1. Résumé : objectifs du 17 déc. 2026

Mesures du 17 et du 18 déc. 2026 sur l'application **installée depuis le .deb**
(`/usr/bin/tessella`, commit `573d7ff`).

| Objectif | Résultat | Atteint ? | Source |
|---|---|---|---|
| Démarrage à froid < 1 s avec 10 000 notes | médiane 1 345 ms (1 279 à 1 464), 10 essais | **non** | `app-10000.json` |
| RAM au repos < 250 Mo, tous processus, 10 000 notes | médiane 465 Mio PSS (454 à 467), 10 essais | **non**, et irréaliste avec WebKitGTK (3.3) | `app-10000.json`, `webkit-floor.jsonl` |
| Frappe < 16 ms au p95 dans une note de 10 000 lignes | touche → image qui dessine le caractère : médiane 10 ms, **p95 18 ms** | **non** ; irréaliste sur cette machine (3.4) | `app-10000.json`, `webkit-typing-floor.json` |
| Recherche < 50 ms sur 100 000 notes | pire médiane 28,3 ms, pire maximum 31,8 ms sur 18 requêtes | **oui** | `core-100000.json` |
| Graphe à 60 i/s avec 10 000 nœuds | 20,9 i/s en zoom, 10 i/s pendant la disposition, sans GPU | **non** sur cette machine ; non mesuré avec un GPU | `graph-10000.json` |
| Graphe utilisable avec 100 000 nœuds | affiché en 3,9 s ; zoom à 7,3 i/s ; sélection au clavier en 214 ms ; disposition stable après 123 s | affiché et navigable au clavier, mais saccadé sans GPU | `graph-100000.json` |

## 2. Machine et conditions

| | |
|---|---|
| Processeur | Intel Xeon @ 2,10 GHz (2,30 GHz annoncés le 17 déc.), 4 cœurs, machine virtuelle |
| Mémoire | 16 Gio |
| Disque | disque virtuel (`/dev/vda`) |
| Système | Ubuntu 24.04.5 LTS, noyau 6.18.44 |
| Affichage | Xvfb (X11 virtuel) ; **pas de GPU** (pas de `/dev/dri`) : WebGL et la composition passent par le rendu logiciel de Mesa |
| Moteur web | WebKitGTK 2.52.6 (libwebkit2gtk-4.1) |
| Coffres | synthétiques, `tessella-bench gen --seed 42` : 1 000, 10 000 et 100 000 notes (10 000 notes : 59 776 liens, 37,5 Mo) |

C'est une machine défavorable pour tout ce qui dessine. Elle est aussi partagée : le
18 déc., le même binaire de recherche du commit `de8c28c` (celui du rapport du 14 déc.)
a donné une pire médiane de 29,2 ms au lieu de 15,1 ms le 14 déc.
(`bench-results/cold-cache-2026-12-18/core-100000-commit-de8c28c-same-day.json`) : la
machine était environ deux fois plus lente ce jour-là. Les mesures sur un poste
Ubuntu réel avec GPU restent à faire.

## 3. Application entière, 10 000 notes

Méthode : `scripts/bench/app.mjs --app /usr/bin/tessella --vault /tmp/vault-10000
--runs 10 --idle 60`. Chaque série part de dossiers de configuration, de cache et de
données neufs (variables XDG). Chaque lancement reçoit la première note du coffre en
argument. L'application écrit l'instant où la note est à l'écran et éditable (deux
images après la création de l'éditeur) quand `TESSELLA_BENCH=1`.

- **Démarrage à froid** : `sync; echo 3 > /proc/sys/vm/drop_caches` avant chaque
  lancement ; index déjà sur le disque.
- **RAM au repos** : somme du PSS (`/proc/<pid>/smaps_rollup`) de tous les processus
  (Tessella et les processus WebKit), 60 s après l'ouverture, à chaque lancement à froid.
- **Frappe** : 1 000 touches envoyées par WebDriver à 10 par seconde, en fin d'une note de
  10 000 lignes.

### 3.1 Résultats

| Mesure | Médiane | Min à max | p95 | Essais |
|---|---|---|---|---|
| Première ouverture (index construit) | 2 622 ms | | | 1 |
| Démarrage à chaud | 1 243 ms | 1 201 à 1 406 | 1 406 | 10 |
| Démarrage à froid | 1 345 ms | 1 279 à 1 464 | 1 464 | 10 |
| RAM au repos (PSS, tous processus, 60 s) | 465,2 Mio | 453,6 à 466,5 | | 10 |
| RAM en charge (21 onglets, une recherche, le graphe) | 851 Mio | | | 1 |
| Frappe, touche → image qui dessine le caractère | 10 ms | 6 à 66 | 18 (p99 52) | 1 000 |
| Frappe, touche → image suivante (borne haute) | 25 ms | 17 à 102 | 34 (p99 69) | 1 000 |
| Défilement, intervalle entre images | 17 ms | 10 à 24 | 20 | 300 |

Valeurs brutes, démarrage à froid (ms) : 1 464, 1 333, 1 336, 1 280, 1 363, 1 324,
1 279, 1 384, 1 385, 1 353. RAM au repos (Mio) : 464,85, 465,75, 465,4, 455,62, 461,52,
464,99, 453,6, 466,05, 466, 466,52. Les 1 000 latences de frappe sont dans
`app-10000.json` (`typingRaw`).

### 3.2 Où va la mémoire

| Processus (PSS au repos, 10 000 notes) | Mio |
|---|---|
| `tessella` (Rust : index, recherche, fichiers) | 128,5 |
| Processus web de WebKit (interface, JavaScript) | 316,4 |
| Processus réseau de WebKit | 20,0 |

### 3.3 RAM : le plancher de WebKitGTK

`scripts/bench/webkit_floor.py --idle 60` ouvre une fenêtre GTK avec une seule vue web
qui affiche une page d'une ligne, rien d'autre, et mesure le PSS de tous ses processus
60 s après. 5 lancements à froid (`webkit-floor.jsonl`) :

| | Médiane (5 essais) |
|---|---|
| Processus web de WebKit | 184,5 Mio |
| Processus réseau de WebKit | 20,1 Mio |
| Hôte (Python et GTK) | 97,6 Mio |
| **Total** | **295,7 Mio** |
| Première image de la page | 296 à 340 ms |

Les deux processus de WebKit coûtent à eux seuls 204 à 205 Mio pour une page vide. Avec
un hôte natif plus léger que Python, il ne resterait qu'environ 45 Mio, sous 250 Mo, pour
toute l'interface, ses données et l'index de 10 000 notes. Tessella en utilise 260
(128 pour le processus Rust, 132 de plus que le plancher dans le processus web).
**L'objectif de 250 Mo n'est pas atteignable avec une interface WebKitGTK** ; il
demanderait une interface native (GTK ou autre), ce qui serait une refonte.

### 3.4 Frappe : le plancher de l'horloge d'images

La mesure « touche → image qui dessine le caractère » attend la prochaine image. À
60 i/s, une touche arrive à un instant quelconque d'un intervalle de 16,7 ms : même
sans aucun travail, cette attente est répartie entre 0 et 16,7 ms, et son p95 est déjà
proche de 16 ms.

`scripts/bench/webkit_typing_floor.py --keys 1000` mesure la même chose dans une page
qui ne contient qu'un `<textarea>` vide, sur la même machine (1 000 touches envoyées par
`xdotool` à 10 par seconde, `webkit-typing-floor.json`) : **médiane 10 ms, p95 17 ms,
p99 19 ms**. Tessella, dans une note de 10 000 lignes, fait médiane 10 ms et p95 18 ms :
1 ms au-dessus d'une zone de texte vide. **L'objectif « p95 < 16 ms » n'est pas
atteignable sur cette machine**, même par une page vide. Le p99 de Tessella (52 ms)
reste, lui, bien au-dessus de celui de la page vide (19 ms) : quelques touches sur cent
tombent sur un travail plus long (enregistrement, analyse), ce qui est à réduire.

### 3.5 Démarrage

Le plancher de WebKitGTK (fenêtre et première image d'une page vide) est de 296 à
340 ms. Tessella ouvre une note éditable en 1 345 ms à froid : environ 1 s s'ajoute au
plancher (chargement de l'interface, lecture de l'index, ouverture de la note).
L'objectif de 1 s **n'est pas atteint**, mais ces mesures ne prouvent pas qu'il est
impossible.

### 3.6 Autres tailles (mesures antérieures)

Mesurées le 14 déc. (commit `9a0e00f`, binaire de développement), pas refaites sur le
.deb.

| Mesure | 1 000 notes | 100 000 notes |
|---|---|---|
| Démarrage à froid, médiane | 1 446 ms | 4 490 ms |
| RAM au repos | 414,3 Mio | 1 018,5 Mio |
| Frappe, touche → image qui dessine le caractère | 11 ms (p95 18) | 10 ms (p95 17) |

## 4. Recherche (cœur, sans interface)

Méthode : `tessella-bench all <coffre> --runs 10`, 18 requêtes, chacune lancée 10 fois,
après une première passe qui a chargé le coffre dans le cache du système. Résultats
bruts : `core-1000.json`, `core-10000.json`, `core-100000.json` (le 18 déc.). La même
série avec le cache du système vide est dans `cold-cache-2026-12-18/`.

| Mesure | 1 000 notes | 10 000 notes | 100 000 notes |
|---|---|---|---|
| Indexation complète | 132 ms | 876 ms | 11 765 ms |
| Mémoire du processus après indexation (RSS) | 46 Mo | 113 Mo | 403 Mo |
| Recherche, pire médiane (18 requêtes) | 1,77 ms | 2,50 ms | **28,28 ms** |
| Recherche, pire maximum | 3,30 ms | 7,99 ms | **31,82 ms** |
| Sélecteur rapide, pire médiane | 0,17 ms | 1,20 ms | 7,33 ms |
| Requêtes TQL, pire médiane | 0,95 ms | 13,79 ms | 175,98 ms |

Détail sur 100 000 notes (médiane et maximum sur 10 essais) :

| Requête | Résultats | Médiane | Maximum |
|---|---|---|---|
| `zxqrareone` | 1 | 6,62 ms | 10,76 ms |
| `zxqrareten` | 10 | 6,23 ms | 7,16 ms |
| `zxqrarehundred` | 100 | 7,58 ms | 24,54 ms |
| `kalo` | 73 258 | 17,16 ms | 24,17 ms |
| `ka` | 100 000 | 28,28 ms | 31,82 ms |
| `"rare marker"` | 100 | 12,92 ms | 13,81 ms |
| `tag:#t3` | 12 124 | 2,74 ms | 3,98 ms |
| `tag:area` | 66 920 | 13,65 ms | 15,89 ms |
| `[status:done]` | 24 794 | 2,62 ms | 3,75 ms |
| `[score:<10]` | 10 015 | 1,84 ms | 2,44 ms |
| `file:000123` | 1 | 7,82 ms | 8,96 ms |
| `path:d1/d2` | 2 000 | 5,08 ms | 6,10 ms |
| `zxqrarehundred OR zxqrareten` | 100 | 8,06 ms | 10,31 ms |
| `kalo -mine` | 29 681 | 16,68 ms | 17,18 ms |
| `task-todo:kalo` | 3 708 | 12,28 ms | 14,07 ms |
| `line:(rare marker)` | 100 | 3,42 ms | 4,22 ms |
| `/zxqrare(one|ten)/` | 10 | 18,22 ms | 20,80 ms |
| `section:(zxqrareten marker)` | 10 | 1,74 ms | 2,22 ms |

Ces temps sont environ deux fois ceux du 14 déc. (pire médiane 15,1 ms). L'ancien code
(commit `de8c28c`), relancé le même jour sur la même machine, donne 29,2 ms : l'écart
vient de la machine, pas du code (section 2). L'objectif de 50 ms est tenu dans les deux
cas.

Les requêtes TQL qui trient ou regroupent tout le coffre prennent jusqu'à 176 ms à
100 000 notes ; aucun objectif ne porte sur elles.

## 5. Autres mesures

### 5.1 Graphe

`ui/e2e/graph-bench.mjs <coffre> /usr/bin/tessella`, 18 déc. 2026, fenêtre 1600×1000,
rendu logiciel (WebKit annonce « Apple GPU » comme nom de rendu WebGL ; le rendu réel
est celui de Mesa).

| Coffre | Graphe affiché | Pendant la disposition | Disposition stable après | Zoom sur graphe stable | Sélection au clavier |
|---|---|---|---|---|---|
| 10 000 notes (59 197 liens) | 1,5 s | 10,0 i/s, image 64 ms | 7,5 s | 20,9 i/s, image 15 ms (p95 47 ms) | 135 ms |
| 100 000 notes (596 746 liens) | 3,9 s | 4,7 i/s, image 143 ms | 123 s | 7,3 i/s, image 74 ms (p95 502 ms) | 214 ms |

Le 13 déc., sur la même machine un jour plus rapide, le zoom à 10 000 nœuds donnait
32 i/s (image 12 ms). Depuis, les traits sont plus contrastés (liste du 17 déc.) ; ces
mesures ne séparent pas l'effet de ce changement de celui de la machine. Presque tout le
temps d'une image est passé dans WebGL, donc dans le rendu logiciel : **l'objectif de
60 i/s n'est pas atteint sur cette machine sans GPU, et n'a pas été mesuré avec un
GPU**.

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

Ce que l'on peut en dire honnêtement : ces chiffres ne se comparent pas aux nôtres.
Aucune comparaison « plus rapide » ou « plus léger » n'est faite dans ce dépôt ni dans le
README.

## 7. Ce qui n'est pas atteint ou pas vérifié

- **Démarrage à froid à 10 000 notes** : 1,35 s au lieu de moins de 1 s.
- **RAM au repos** : 465 Mio au lieu de moins de 250 Mo ; WebKitGTK seul en prend
  205 pour une page vide (3.3).
- **Frappe** : p95 18 ms au lieu de moins de 16 ms ; une page vide fait 17 ms sur cette
  machine (3.4) ; p99 à 52 ms, à réduire.
- **Graphe** : 21 i/s à 10 000 nœuds et 7 i/s à 100 000 sans GPU ; non mesuré avec un
  GPU ; disposition stable après 2 minutes à 100 000 nœuds.
- **Graphe sans composition WebKit** (`WEBKIT_DISABLE_COMPOSITING_MODE=1`) : dessin faux.
- **Autres tailles** (1 000 et 100 000 notes) : mesurées sur le binaire de développement
  le 14 déc., pas refaites sur le .deb.
- **arm64** : aucune mesure de performance ; les paquets arm64 ne sont testés qu'en
  émulation.

## 8. Reproduire

```
cargo build --release -p tessella-bench
for n in 1000 10000 100000; do
  target/release/tessella-bench gen --notes $n --seed 42 --out /tmp/vault-$n
  target/release/tessella-bench all /tmp/vault-$n --runs 10 > bench-results/core-$n.json
done
(cd crates/tessella-app && cargo tauri build --no-bundle)
sudo apt install ./target/deb/tessella_0.1.0_amd64.deb
# en root pour le démarrage à froid
dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
  node scripts/bench/app.mjs --app /usr/bin/tessella --vault /tmp/vault-10000 \
  --runs 10 --idle 60 --out bench-results/app-10000.json
for i in 1 2 3 4 5; do
  dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
    /usr/bin/python3.12 scripts/bench/webkit_floor.py --idle 60
done > bench-results/webkit-floor.jsonl
dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
  /usr/bin/python3.12 -W ignore scripts/bench/webkit_typing_floor.py --keys 1000 \
  > bench-results/webkit-typing-floor.json
for n in 10000 100000; do
  dbus-run-session -- xvfb-run -a -s "-screen 0 1600x1000x24" \
    node ui/e2e/graph-bench.mjs /tmp/vault-$n /usr/bin/tessella
done
```
