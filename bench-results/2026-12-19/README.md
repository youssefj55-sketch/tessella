# Mesures du 19 déc. 2026

Machine : la même que BENCHMARK_REPORT.md (VM, 4 vCPU Xeon, 16 Gio, sans GPU, Xvfb),
**chargée en même temps par le test d'endurance** (une autre Tessella, un serveur de
synchro et des écritures en continu). Les durées absolues sont donc plus hautes qu'à
vide. Pour séparer l'effet du code de celui de la machine, chaque série alterne ou
enchaîne la version mesurée et une **référence**, sur les mêmes coffres et dans les
mêmes minutes.

| Fichiers | Version mesurée (`cur`) | Référence (`ref`) |
|---|---|---|
| `app-*`, `startup-1000/10000/100000`, `graph-*` | `/usr/bin/tessella` 0.2.2, installé par apt | `/tmp/tessella-0.1.2` (paquet 0.1.2, 18 déc.) |
| `startup-prefetch-*` | build du commit `a3f01bc` (index lu pendant le démarrage de WebKit) | `/usr/bin/tessella` 0.2.2 |

`app-100000-cur.json` s'est arrêté pendant la mesure en charge (délai du sélecteur sur
une machine chargée) après avoir écrit le reste ; `app-100000-cur2.json` est la série
refaite, complète.

Commandes :

- `BENCH_XDOTOOL=1 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" node scripts/bench/app.mjs --app APP --vault /tmp/vault-N --runs 5 --idle 30 --keys 500 --out FICHIER`
- `dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" node scripts/bench/startup.mjs --app APP --ref REF --vault /tmp/vault-N --runs 10` (5 à 100 000 notes, 6 pour `startup-prefetch-*`)
- `dbus-run-session -- xvfb-run -a -s "-screen 0 1600x1000x24" node ui/e2e/graph-bench.mjs /tmp/vault-N APP`
