# Extensions

Une extension ajoute à Tessella des commandes, du texte dans la barre d'état, des
notifications, des blocs de code dessinés et des automatismes sur les notes. Elle tourne
isolée : elle ne voit que ce que vous lui avez permis, et une extension bloquée est
arrêtée sans figer l'application. Le choix de conception est expliqué dans l'ADR 0018.

Les extensions écrites pour Obsidian ne fonctionnent pas dans Tessella : l'API est
différente, et elle ne donne pas accès à l'interface.

## Installer, activer, retirer

Réglages → Extensions :

1. **Parcourir** et choisir le dossier de l'extension (il contient `manifest.json` et son
   script), puis **Installer**. Tessella copie le dossier dans
   `~/.local/share/tessella/plugins/<id>/`.
2. Tessella affiche ce que l'extension demande, en clair (« lire toutes les notes du
   coffre », « joindre en.wikipedia.org »…). **Activer** l'active pour ce coffre
   seulement.
3. **Désactiver** l'arrête. **Retirer** la supprime de l'ordinateur.

Le choix est gardé hors du coffre, dans `~/.local/share/tessella/vaults/<coffre>/plugins.json` :
ouvrir le même coffre sur un autre appareil n'active rien sans votre accord.

Il n'y a pas de catalogue ni de mise à jour automatique. Pour mettre à jour une extension,
installez la nouvelle version par-dessus. Si elle demande une permission de plus, elle reste
arrêtée jusqu'à ce que vous relisiez et acceptiez la nouvelle liste (bouton **Revoir**).

## Écrire une extension

Un dossier avec deux fichiers :

```json
{
  "id": "progress",
  "name": "Progress bars",
  "version": "1.0.0",
  "description": "Draws progress blocks as a bar.",
  "author": "Vous",
  "api": 1,
  "permissions": []
}
```

| Champ | Règle |
|---|---|
| `id` | 2 à 64 caractères : minuscules, chiffres, `-` |
| `name` | 1 à 80 caractères |
| `version` | lettres, chiffres, `.`, `-`, `+` ; 32 caractères au plus |
| `description`, `author` | 500 et 120 caractères au plus |
| `api` | `1` |
| `main` | facultatif, `main.js` par défaut ; un fichier `.js` à la racine du dossier |
| `permissions` | voir plus bas ; 32 au plus, sans doublon |

Le script est du JavaScript ordinaire (pas de module, pas d'`import`). Il reçoit un objet
global `tessella`. Ses types sont dans `examples/plugins/tessella.d.ts` : copiez ce fichier
à côté de `main.js` et ajoutez `// @ts-check` en tête pour avoir la complétion et les
vérifications dans votre éditeur.

```js
// @ts-check
tessella.codeBlocks.register("progress", (source) =>
  source.split("\n").map((l) => `**${l}**`).join("\n\n"));
```

Le dossier entier fait 16 Mio au plus, le script 4 Mio. Seuls des fichiers ordinaires sont
copiés (pas de lien symbolique ni de sous-dossier).

## Permissions

| Permission | Donne accès à |
|---|---|
| *(aucune)* | commandes, barre d'état, notifications, blocs de code, `data` |
| `vault:read` | `vault.list`, `vault.read`, `vault.search`, `events` |
| `vault:write` | `vault.write`, `vault.delete` (corbeille) |
| `editor` | la note ouverte : chemin, texte, sélection, remplacer la sélection |
| `network:hôte` | `net.fetch` vers cet hôte exactement, par exemple `network:en.wikipedia.org` |
| `network:*.domaine` | `net.fetch` vers tous les sous-domaines, par exemple `network:*.example.org` |

Une adresse IP, `*` seul ou un domaine d'un seul mot sont refusés.

## API

| Appel | Ce qu'il fait |
|---|---|
| `tessella.plugin` | `id`, `name`, `version`, `permissions` accordées |
| `notice(texte)` | message bref ; 3 au plus toutes les 10 s |
| `commands.add({id, name, run})` | commande dans la palette, sous le nom de l'extension ; 100 au plus |
| `statusBar.set(texte)` | texte dans la barre d'état, 80 caractères au plus ; `""` le cache |
| `codeBlocks.register(langage, rendu)` | dessine les blocs ```` ```langage ````. `rendu(source, {path})` renvoie du Markdown, que Tessella rend et nettoie ; 5 s au plus. 20 langages au plus |
| `vault.list()`, `vault.read(chemin)`, `vault.search(requête, limite)` | lire le coffre (avec les changements non enregistrés d'une note ouverte) |
| `vault.write(chemin, texte)`, `vault.delete(chemin)` | écrire un fichier texte (4 Mio au plus) ; mettre un fichier à la corbeille |
| `editor.activePath()`, `getText()`, `getSelection()`, `replaceSelection(texte)` | la note ouverte ; `null` si aucune |
| `events.on("note-open" \| "note-save" \| "vault-change", f)` | suivre les ouvertures, les enregistrements et les changements du coffre |
| `data.get()`, `data.set(valeur)` | données JSON propres à l'extension et au coffre, 1 Mio au plus |
| `net.fetch(url, {method, headers, body})` | requête `https://` ; renvoie `{status, headers, body}` |
| `onUnload(f)` | appelée à la désactivation ou à la fermeture du coffre ; 1 s au plus |

Les chemins sont relatifs au coffre. Sont refusés : un chemin absolu, `..`, `.`, un segment
vide ou caché (`.git`, `.obsidian`…), une barre oblique inverse. L'écriture n'accepte que
les fichiers `.md`, `.canvas`, `.base`, `.tql`, `.txt`, `.csv` et `.json`.

64 appels au plus peuvent être en cours à la fois. Un appel refusé rejette sa promesse avec
un message clair, par exemple « needs the vault:write permission ».

## Ce qu'une extension ne peut pas faire

- **Lire ou écrire hors du coffre**, ni dans un dossier caché du coffre.
- **Joindre un autre hôte** que ceux de sa liste. `net.fetch` n'accepte que `https://`
  vers un nom d'hôte, ne suit pas les redirections, refuse les adresses du réseau local ou
  de la machine (même quand un nom public y mène), refuse les en-têtes qui changent la
  cible ou portent des cookies (`Host`, `Cookie`, `Proxy-*`…), et coupe une réponse de plus
  de 10 Mio. Le corps envoyé fait 2 Mio au plus.
- **Contourner ces vérifications** : elle tourne dans un Web Worker. La politique de
  sécurité de l'application y interdit toute connexion et `eval` ; Tessella retire en plus
  `fetch`, `XMLHttpRequest`, `WebSocket`, `importScripts`, IndexedDB, le cache et les
  autres accès au stockage. Elle n'a pas la clé qui permet d'appeler le cœur de Tessella :
  tout passe par l'application, qui vérifie chaque appel.
- **Faire sortir le texte d'une note par une image** : un bloc dessiné par une extension
  n'affiche jamais d'image ou de média distant.
- **Toucher l'interface** : pas de panneau, pas de vue, pas de CSS.
- **Figer Tessella** : l'application interroge chaque extension toutes les 5 s. Une
  extension qui ne répond pas deux fois de suite est arrêtée ; ses commandes, blocs et
  texte disparaissent, et les réglages indiquent « a cessé de répondre ».

## Exemples

Dans `examples/plugins/` :

- **progress** : dessine les blocs ```` ```progress ```` (« 3/8 Chapitres ») en barres.
  Aucune permission.
- **reading-time** : temps de lecture de la note ouverte dans la barre d'état, et une
  commande qui compte les mots de la sélection. Permissions `editor` et `vault:read`.
- **wikipedia** : remplace le titre sélectionné par le résumé de son article de Wikipédia en
  anglais, en citation avec sa source. Permissions `editor` et `network:en.wikipedia.org`.

Pour vérifier les types des exemples : `cd ui && npm run typecheck`.
