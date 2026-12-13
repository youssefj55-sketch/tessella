# Pièces jointes

Collez (Ctrl+V) ou déposez un ou plusieurs fichiers dans une note : Tessella les
enregistre dans le vault et insère un lien à l'endroit du curseur, ou là où le fichier a
été lâché.

- Une image copiée depuis une capture d'écran (sans vrai nom) reçoit un nom daté :
  `Image 2026-12-13 091502.png`. Un fichier déposé depuis Fichiers garde son nom.
- Si le nom est déjà pris, un numéro est ajouté (`photo 2.png`) : aucun fichier n'est
  jamais remplacé.
- Les caractères qui gêneraient un lien (`[ ] | # ^ :` …) sont remplacés par `-`.
- Images, sons, vidéos et PDF sont intégrés (`![[…]]`) ; les autres fichiers sont
  liés (`[[…]]`).
- Coller du texte reste un collage de texte ordinaire, même quand le presse-papiers
  contient aussi une image.

## Réglages (Réglages → Fichiers collés et déposés)

| Dossier | Où vont les fichiers |
|---|---|
| (vide) | à la racine du vault |
| `./` | dans le dossier de la note |
| `./images` | dans un sous-dossier `images` du dossier de la note (créé au besoin) |
| `Pièces jointes` | dans ce dossier du vault |

Un dossier qui sortirait du vault (`../`) est refusé.

Format des liens : `![[nom.png]]` (wiki, par défaut) ou `![nom](chemin%20relatif.png)`
(Markdown, chemin relatif à la note). En lien wiki, le chemin complet n'est écrit que si
un autre fichier porte le même nom.

Ces réglages sont rangés hors du vault, comme les autres réglages propres à un vault
(ADR 0013).
