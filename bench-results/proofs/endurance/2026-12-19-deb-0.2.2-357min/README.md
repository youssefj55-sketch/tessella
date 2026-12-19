# Endurance du 19 déc. 2026 : 5 h 57 min, pas 8 h

Paquet `tessella_0.2.2_amd64.deb` installé par apt. `ui/e2e/endurance.mjs`, graine
20261219, `DURATION_MIN=480`, `CHECK_MIN=60`. Départ 13:09 UTC.

**Durée réellement atteinte : 356,7 min (5 h 57 min).** À environ 19:06 UTC, la machine
de test elle-même a redémarré (environnement en nuage) : tous les processus ont été
tués d'un coup, le test compris, avant ses 8 heures et avant son contrôle final. Ce
n'est pas une décision de l'utilisateur ni un arrêt demandé.

Bilans complets (synchro jusqu'à l'égalité des deux appareils, puis comparaison de
chaque ligne au journal par empreinte) :

| Bilan | Minutes | Arrêts brutaux (SIGKILL) | Lignes | Perdues | Abîmées | Notes différentes | Fichiers restants |
|---|---|---|---|---|---|---|---|
| 1 | 60 | 7 | 1 546 | 0 | 0 | 0 | 0 |
| 2 | 121 | 15 | 3 098 | 0 | 0 | 0 | 0 |
| 3 | 181 | 22 | 4 526 | 0 | 0 | 0 | 0 |
| 4 | 241 | 31 | 5 899 | 0 | 0 | 0 | 0 |
| 5 | 301 | 41 | 7 317 | 0 | 0 | 0 | 0 |

« Perdues » ne compte pas les lignes tapées moins d'une seconde avant un SIGKILL
(objectif : perte ≤ 1 s) : 4 au bilan 5 (2 lignes, chacune comptée sur les deux
appareils), tapées 266 et 226 ms avant l'arrêt.

Après le redémarrage de la machine (un arrêt brutal de plus, de tout à la fois, à
356,7 min) : serveur de synchro relancé sur ses données, chaque appareil synchronisé
avec `tessella sync now`, puis chaque ligne du journal cherchée dans les deux coffres
(`postmortem.json`) : 8 513 lignes, 47 SIGKILL, **les 2 seules lignes absentes sont
les 2 tapées moins d'une seconde avant un SIGKILL**, 0 ligne abîmée, 77 notes
identiques sur les deux appareils (empreintes SHA-256 dans `postmortem.json`), aucun
fichier temporaire restant.

Fichiers : `checkpoints/NN.json` (bilan complet avec empreintes), `checkpoints.jsonl`,
`journal.jsonl.gz` (chaque action et chaque ligne avec son empreinte), `run.log`.
