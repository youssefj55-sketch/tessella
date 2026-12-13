# TQL : interroger ses notes

TQL (Tessella Query Language) affiche dans une note un tableau, une liste ou
une liste de tâches calculés à partir de tout le vault. On l'écrit dans un bloc
de code :

````markdown
```tql
TABLE statut, échéance AS "Pour le", échéance - today() AS "Reste"
FROM #projet AND "Travail"
WHERE statut != "fini"
SORT échéance ASC
```
````

Le résultat se met à jour quand une note du vault change. En aperçu en
direct, placer le curseur dans le bloc (ou cliquer sur `</>`) montre la
requête ; en mode lecture, seul le résultat est affiché.

Un bloc ```` ```query ```` contient une recherche (même syntaxe que le panneau
Recherche) et affiche les notes et les lignes trouvées. Les blocs
```` ```dataview ```` d'un vault existant sont lus comme du TQL : la forme de
base (`TABLE`/`LIST`/`TASK`, `FROM`, `WHERE`, `SORT`, `GROUP BY`, `LIMIT`) est
la même. Le JavaScript (blocs `dataviewjs`) n'est jamais exécuté.

L'exécution se fait dans le cœur Rust, à partir de l'index : aucune note n'est
relue sur le disque, une requête ne peut ni écrire ni lancer de programme.

## Forme d'une requête

```
TABLE [WITHOUT ID] expr [AS "nom"], …   |   LIST [expr]   |   TASK
[FROM source]
[WHERE condition]          (peut être répété)
[SORT expr [ASC|DESC], …]
[GROUP BY expr]
[LIMIT n]
```

Les clauses peuvent venir dans n'importe quel ordre. Les mots-clés ne tiennent
pas compte de la casse. `//` commence un commentaire jusqu'à la fin de la ligne.

- `TABLE` : une ligne par note, une colonne par expression. La première colonne
  est la note, sauf avec `WITHOUT ID`.
- `LIST` : une note par ligne, suivie de la valeur de l'expression s'il y en a
  une.
- `TASK` : une ligne par tâche (`- [ ]`). Cocher une case dans le résultat
  modifie la ligne dans la note d'origine, même si elle n'est pas ouverte ;
  si la ligne a changé entre-temps, rien n'est modifié. Une tâche qui porte une
  date (`📅`, `⏳`, `🛫`, `due::`…) reçoit `✅ AAAA-MM-JJ` quand on la coche, et
  la perd quand on la décoche.

## Sources (`FROM`)

| Source | Notes retenues |
|---|---|
| `#projet` | notes avec le tag (sous-tags `#projet/…` compris) |
| `"Travail"` | notes du dossier (sous-dossiers compris) ou la note `Travail.md` |
| `[[Note]]` | notes qui ont un lien vers Note |
| `outgoing([[Note]])` | notes vers lesquelles Note a un lien |
| `search("…")` | notes trouvées par une recherche |

Les sources se combinent avec `AND`, `OR`, `NOT` (ou `-`, `!`) et des
parenthèses : `FROM #projet AND -"Archives"`.

## Valeurs

- Texte : `"…"` ou `'…'`. Nombre : `12`, `3.5`. Booléen : `true`/`false`
  (`vrai`/`faux`). Absence de valeur : `null`.
- Date : `2026-12-31`, `2026-12-31T08:30`. Durée : `7d`, `2w`, `3h`, `30min`,
  `1mo`, `1y` (aussi `j`, `jours`, `semaines`, `mois`, `ans`).
- Lien : `[[Note]]`.
- Propriété : son nom (`statut`), `prop("nom avec espaces")` pour tout nom,
  `auteur.nom` dans une propriété composée. Une propriété texte écrite comme
  une date est une date.
- Note contenant la requête : `this.statut`, `this.file.name`.

### Champs de fichier

`file.name`, `file.path`, `file.folder`, `file.ext`, `file.link`, `file.size`,
`file.mtime` (date et heure de modification), `file.mday` (jour de
modification), `file.tags`, `file.aliases`, `file.headings`, `file.words`,
`file.lines`, `file.outlinks`, `file.inlinks` (nombre de notes qui y mènent),
`file.tasks`, `file.day` (date tirée d'un nom comme `2026-12-13`).

### Champs de tâche (requêtes `TASK`)

`text`, `status`, `completed` (`[x]`), `checked` (toute case non vide), `due`,
`scheduled`, `start`, `done`, `priority` (0 à 5, de `⏬` à `🔺`),
`recurrence`, `line` (à partir de 1), `tags`. On peut aussi écrire `task.due`.

## Opérateurs

`+ - * /`, `= != < <= > >=`, `contains` (et `not contains`), `AND`, `OR`,
`NOT`/`!`, parenthèses.

- La comparaison de textes ignore la casse ; les nombres dans un texte sont
  comparés par valeur (« note 2 » avant « note 10 »).
- Une valeur absente n'est ni plus petite ni plus grande que rien :
  `WHERE échéance < today()` ne retient pas les notes sans échéance.
- Date ± durée donne une date, date − date donne une durée.
- `liste contains x` : un élément vaut x (`file.tags contains #projet` compte
  les sous-tags). `texte contains x` : x apparaît dans le texte.

## Fonctions

| Fonction | Résultat |
|---|---|
| `today()`, `now()` | date du jour, date et heure (fuseau de l'ordinateur) |
| `date(x)` | date depuis un texte, un lien de note quotidienne, ou `today`, `tomorrow`, `yesterday` (`demain`, `hier`) |
| `dur("1 week")` | durée depuis un texte |
| `year(d)`, `month(d)`, `day(d)` | parties d'une date |
| `number(x)`, `string(x)` | conversions |
| `lower`, `upper`, `length`, `replace(t, a, b)` | textes et listes |
| `contains(a, b)`, `startswith`, `endswith`, `regextest(motif, texte)` | tests |
| `default(x, sinon)`, `choice(cond, si, sinon)` | valeurs de repli |
| `round(n, chiffres)`, `min(…)`, `max(…)`, `sum(…)` | calculs (sur des valeurs ou une liste) |
| `join(liste, séparateur)`, `list(…)`, `link(chemin, texte)` | listes et liens |

## Résultats

Le tri place les valeurs absentes en dernier, dans les deux sens. Avec
`GROUP BY`, les groupes sont triés par clé, le groupe sans valeur en dernier.
Au-delà de 5 000 résultats, l'affichage s'arrête et indique le total.

Une erreur de syntaxe est affichée à la place du résultat, avec la position
du problème.
