# Vues : tableau, cartes, kanban, calendrier

Une vue montre le résultat d'une requête TQL (voir [TQL.md](TQL.md)) sous la
forme la plus utile. On l'écrit dans un fichier `.tql` (commande **Nouvelle
vue**) ou dans un bloc ```` ```tql ```` d'une note. Les options sont des
commentaires placés avant la requête : la requête reste utilisable telle quelle.

```
// view: kanban
// name: Projets
// columns: idée, en cours, fini
TABLE échéance FROM #projet GROUP BY statut
---
// view: cards
// cover: couverture
TABLE couverture, auteur FROM "Lectures"
```

Un fichier `.tql` peut contenir plusieurs vues séparées par une ligne `---` ;
chacune a son onglet. **Modifier la requête** affiche le texte du fichier.

| Option | Valeurs | Effet |
|---|---|---|
| `view` (`vue`) | `table`, `cards`, `list`, `kanban`, `calendar` (aussi en français) | forme de la vue |
| `name` (`nom`) | texte | titre de l'onglet |
| `columns` (`colonnes`) | valeurs séparées par des virgules ; `-` pour « sans valeur » | ordre des colonnes du kanban, affichées même vides |
| `date` | nom d'une colonne | colonne qui place chaque note dans le calendrier |
| `cover` (`couverture`) | nom d'une colonne | image en tête de chaque carte |

## Tableau

Les colonnes qui montrent une propriété telle quelle (`statut`,
`prop("Mon statut")`) se modifient sur place : double-clic, Entrée ou F2, puis
Entrée pour enregistrer et Échap pour annuler. Une cellule vidée retire la
propriété. Seule la ligne de cette propriété change dans la note ; le reste du
fichier reste identique à l'octet près.

## Kanban

Une colonne par valeur de la propriété de `GROUP BY`. Glisser une carte dans
une autre colonne, ou Alt+← / Alt+→ quand le titre de la carte a le focus,
change la propriété de la note. La colonne « sans valeur » retire la propriété.

## Calendrier

Chaque note est placée au jour de la colonne `date`, ou de la première colonne
qui contient des dates. Le pied indique combien de notes n'ont pas de date.

## Cartes

Une carte par note avec ses champs. Une image n'est affichée que si elle est
dans le vault : aucune image n'est chargée depuis le web.

## Fichiers `.base` d'Obsidian

Un fichier `.base` s'ouvre en lecture seule, chaque vue dans son onglet. Tessella
lit les filtres (`and`, `or`, `not`, comparaisons, `&&`, `||`, `!`,
`file.hasTag`, `file.inFolder`, `file.hasLink`, `file.hasProperty`,
`.contains`, `.startsWith`, `.endsWith`, `.isEmpty`, `date()`, `today()`,
`now()`, `if()`, durées comme `"1 week"`), les formules (recopiées dans la
requête), `order`, `displayName`, `groupBy`, `sort` et `limit`, pour les vues
`table`, `cards` et `list`.

Ce qui ne peut pas être traduit est dit, jamais ignoré en silence : une colonne
non traduite est retirée avec un avertissement ; un filtre non traduit empêche
la vue de s'afficher, avec la raison, plutôt que de montrer de mauvaises notes.
**Enregistrer en vue Tessella** écrit un fichier `.tql` à côté ; le `.base`
n'est jamais modifié.
