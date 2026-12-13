# Notes du jour, calendrier et modèles

## Notes périodiques

Réglages → **Notes périodiques**. Chaque période (jour, semaine, mois, trimestre,
année) a son interrupteur, son dossier, son format de nom et son modèle. L'aperçu sous
le format montre le nom qu'aurait la note d'aujourd'hui.

| Période | Format par défaut | Exemple |
|---|---|---|
| Jour | `YYYY-MM-DD` | `2026-12-13` |
| Semaine | `gggg-[W]ww` | `2026-W50` |
| Mois | `YYYY-MM` | `2026-12` |
| Trimestre | `YYYY-[Q]Q` | `2026-Q4` |
| Année | `YYYY` | `2026` |

Un format peut contenir des dossiers : `YYYY/MM/YYYY-MM-DD` range les notes par mois.
Un nom de fichier n'est reconnu comme note périodique que si le format redonne
exactement ce nom : `2026-12-13 brouillon.md` reste une note ordinaire.

Les réglages sont rangés hors du vault (`~/.config/tessella/vaults/`), jamais dans
`.obsidian/` ni dans les notes.

### Commandes

| Commande | Raccourci |
|---|---|
| Note du jour | Alt+D |
| Note d'hier / de demain | — |
| Note périodique précédente / suivante qui existe | Alt+Maj+← / Alt+Maj+→ |
| Période précédente / suivante (crée la note) | — |
| Note de la semaine, du mois, du trimestre, de l'année | — |
| Afficher le calendrier | — |

Tous les raccourcis se changent dans la palette de commandes.

### Calendrier

Le panneau **Calendrier** de la barre latérale droite montre le mois : un point par
tranche de 250 mots (trois au plus), un cercle quand la note a des tâches ouvertes. Un
clic ouvre ou crée la note du jour ; Ctrl+clic l'ouvre dans un nouvel onglet. Le
numéro de semaine et le titre du mois ouvrent les notes de la semaine et du mois si
elles sont activées. Au clavier : flèches (jour, semaine), Page précédente/suivante
(mois), Début/Fin (début et fin de semaine).

## Modèles

Un modèle est une note du dossier des modèles (`Templates` par défaut). Alt+T l'insère
au curseur, Alt+N crée une note à partir d'un modèle. Un modèle choisi dans les
réglages d'une période sert à chaque création de note de cette période.

### Variables

| Variable | Donne |
|---|---|
| `{{title}}` | le nom de la note |
| `{{date}}` | la date de la note (le début de sa période pour une note périodique, sinon aujourd'hui), au format des réglages |
| `{{date:dddd D MMMM}}` | la même date dans un autre format |
| `{{date+1d}}`, `{{date-1w:YYYY-MM-DD}}` | une date décalée : `d`/`j` jours, `w`/`sem` semaines, `m`/`mo`/`mois` mois, `y`/`a`/`an` années |
| `{{time}}`, `{{time:HH[h]mm}}` | l'heure actuelle |
| `{{now}}` | date et heure actuelles (`YYYY-MM-DD HH:mm`) |
| `{{cursor}}` | où placer le curseur après l'insertion |
| `{{prompt:Sujet}}`, `{{prompt:Lieu\|Bureau}}` | une question posée à l'insertion, avec réponse par défaut |
| `{{choice:Humeur\|bien\|moyen}}` | une liste de choix |
| `{{previous}}`, `{{next}}` | un lien vers la note périodique précédente ou suivante |

Une même question (même libellé) n'est posée qu'une fois. Une variable inconnue reste
telle quelle : aucun code n'est exécuté.

### Propriétés

Si le modèle commence par un frontmatter, ses propriétés sont ajoutées à celles de la
note. Une propriété que la note a déjà garde sa valeur.

### Formats de date

| Jeton | Exemple (fr) | Jeton | Exemple (fr) |
|---|---|---|---|
| `YYYY` / `YY` | 2026 / 26 | `dddd` / `ddd` / `dd` | dimanche / dim. / di |
| `MMMM` / `MMM` | décembre / déc. | `d` / `E` | 0 (dimanche) / 7 (ISO) |
| `MM` / `M` / `Mo` | 12 / 12 / 12 (1er en janvier) | `ww` / `w` / `wo` | semaine (début réglé) |
| `DD` / `D` / `Do` | 13 / 13 / 13 (1er) | `WW` / `W` / `Wo` | semaine ISO |
| `DDDD` / `DDD` | jour de l'année | `gggg` / `GGGG` | année de la semaine / ISO |
| `Q` / `Qo` | trimestre | `HH` `hh` `mm` `ss` `A` `a` | heure |
| `X` | horodatage Unix | `[texte]` | texte tel quel |
