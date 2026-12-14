# Liens `tessella://`

Un lien `tessella://` permet à un autre programme, un script, un lanceur ou une page web
d'ouvrir une note, d'en proposer une nouvelle ou de lancer une recherche. Le schéma est
propre à Tessella (il n'imite celui d'aucune autre application).

Le paquet `.deb` enregistre Tessella comme gestionnaire de `x-scheme-handler/tessella`.
Si Tessella est déjà ouvert, le lien va à la fenêtre ouverte.

## Forme

`tessella://ACTION?clé=valeur&clé=valeur` ; les valeurs sont encodées en pourcentage
(`%20` ou `+` pour une espace).

| Action | Paramètres | Effet |
|---|---|---|
| `open` | `vault`, `file` (facultatif) | Ouvre le coffre, puis la note `file` (chemin dans le coffre). |
| `open` | `path` | Ouvre un fichier ou un dossier par son chemin complet. |
| `new` | `vault`, `name`, `content` (facultatif) | **Propose** de créer la note `name` (`.md` ajouté au besoin) avec le texte `content`. Rien n'est écrit sans accord ; si la note existe, elle est ouverte. |
| `search` | `vault`, `query` | Ouvre le coffre et cherche `query` (même syntaxe que la recherche). |

`vault` est le nom du dossier du coffre ou son chemin complet. **Seuls les coffres déjà
ouverts dans Tessella** (la liste des coffres récents) sont acceptés : un lien ne peut pas
faire ouvrir un dossier quelconque. Si deux coffres ont le même nom, il faut le chemin
complet. Un chemin de note avec `..` ou absolu est refusé. Un lien de plus de 64 Kio est
refusé.

## Exemples

```sh
tessella 'tessella://open?vault=Notes&file=Projets%2FPlan.md'
tessella 'tessella://search?vault=Notes&query=tag%3Atodo'
xdg-open 'tessella://new?vault=Notes&name=Inbox%2FIdée&content=Penser+%C3%A0+%5B%5BPlan%5D%5D'
```

Un lien refusé affiche la raison dans la fenêtre et ne fait rien d'autre.
