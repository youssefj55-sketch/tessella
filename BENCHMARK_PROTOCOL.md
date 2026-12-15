# BENCHMARK_PROTOCOL.md — protocole de mesure reproductible

> **Décision du 15 déc. 2026.** La colonne « Obsidian (boîte noire) » ci-dessous n'a pas
> été appliquée. Les conditions d'utilisation d'Obsidian (obsidian.md/terms) interdisent
> d'accéder au logiciel pour développer un produit concurrent, ce qu'est Tessella ; la
> consigne du projet demande de les respecter. BENCHMARK_REPORT.md compare donc Tessella
> à ses propres objectifs chiffrés, et cite à part des mesures d'Obsidian publiées par
> des tiers, marquées « non mesuré par nous ».

But : comparer Tessella et Obsidian **sur la même machine**, avec les mêmes vaults,
Obsidian étant mesuré uniquement en **boîte noire** (utilisation normale, aucune
inspection de son code, de sa console ou de son trafic).

## 1. Machine et environnement

Consigner dans chaque rapport : modèle CPU, nombre de cœurs, RAM, type de disque,
version du noyau, distribution, session (Wayland/X11), résolution et facteur d'échelle,
version exacte de Tessella (commit) et d'Obsidian.

Préparation avant chaque série :
1. Fermer toutes les autres applications.
2. Gouverneur CPU fixé : `sudo cpupower frequency-set -g performance` (si disponible).
3. Démarrage **à froid** = caches disque vidés : `sync; echo 3 | sudo tee /proc/sys/vm/drop_caches`.
4. Démarrage **à chaud** = deuxième lancement sans vider les caches.
5. Chaque mesure est répétée **10 fois** ; on publie médiane, min, max et écart-type, et les chiffres bruts en CSV.

## 2. Vaults synthétiques

Générés par notre propre générateur, déterministe (graine fixée) :

```
tessella-bench gen --notes 1000   --seed 42 --out /tmp/vault-1k
tessella-bench gen --notes 10000  --seed 42 --out /tmp/vault-10k
tessella-bench gen --notes 100000 --seed 42 --out /tmp/vault-100k
```

Contenu de chaque note (distribution fixe) : frontmatter (tags, date, statut, nombre),
2 à 6 titres, 5 à 40 paragraphes de texte pseudo-aléatoire tiré d'un vocabulaire
de 5 000 mots, 0 à 12 wikilinks vers d'autres notes (loi de puissance : quelques
notes très liées), 0 à 5 tags dont imbriqués, 0 à 6 tâches, blocs de code et callouts
occasionnels. Dossiers sur 3 niveaux, ~50 notes par dossier. Le générateur publie
dans `manifest.json` le nombre de notes, de liens, d'octets et un mot rare
garanti présent dans exactement 1, 10 et 100 notes (pour les recherches).

## 3. Mesures

| Mesure | Tessella (outil) | Obsidian (boîte noire) |
|---|---|---|
| **Démarrage à froid** : lancement → note visible et éditable | `scripts/bench/startup.sh` : horodatage au `exec`, l'app écrit l'instant « première frame éditable » sur stdout (`TESSELLA_BENCH=1`) | Chronométrage vidéo à 60 i/s (`wf-recorder`/`ffmpeg x11grab`) du clic au curseur clignotant dans la note ; 10 essais |
| **RAM au repos** | Somme du PSS (`/proc/<pid>/smaps_rollup`) de tous les processus de l'app (dont WebKit) 60 s après ouverture du vault | Même méthode : somme du PSS de tous les processus `obsidian` |
| **RAM en charge** | Après : ouvrir 20 notes en onglets, une recherche, le graphe global | Mêmes actions manuelles |
| **Latence de frappe** | Temps entre l'événement clavier et la frame peinte : instrumentation `performance.now()` keydown → `requestAnimationFrame` ×2, 1 000 frappes dans une note de 5 000 lignes | Mesure externe : `typometer`-like — injection `xdotool type` + capture d'écran à haute fréquence, ou caméra 240 i/s. Résultat donné avec sa méthode, car moins précis |
| **Indexation** | `tessella-bench index <vault>` (cœur seul) et temps jusqu'à « index prêt » dans l'app | Temps jusqu'à disparition de l'indicateur d'indexation au premier ouverture du vault (vidéo) |
| **Recherche** | `tessella-bench search <vault> <requête>` : 100 requêtes (mot rare, mot fréquent, phrase, `tag:`, `[prop:valeur]`, regex) | Temps entre Entrée et affichage des résultats (vidéo), mêmes requêtes |
| **Graphe** | Ouverture du graphe global → première frame ; puis i/s mesurés par `requestAnimationFrame` pendant 10 s de simulation | Ouverture et fluidité observée (vidéo, i/s comptés sur la capture) |

## 4. Règles d'honnêteté

- Aucun chiffre n'est publié sans les données brutes et la machine.
- Si une mesure Obsidian n'a pas pu être faite (par exemple pas d'écran), le rapport le dit et ne la remplace par rien.
- Si Obsidian est meilleur sur un point, le rapport l'écrit avec l'explication.
- Les seuils de non-régression en CI ne portent que sur Tessella (mesures du cœur), avec une tolérance de 15 %.

## 5. Objectifs Tessella

| Mesure | Objectif |
|---|---|
| Démarrage à froid, RAM au repos | ≤ 50 % d'Obsidian |
| Latence de frappe | < 16 ms |
| Recherche sur 100 000 notes | < 50 ms |
| Graphe | 60 i/s à 10 000 nœuds, utilisable à 100 000 |
