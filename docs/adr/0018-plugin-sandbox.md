# ADR 0018 — Extensions : Web Worker, permissions vérifiées par l'hôte

Statut : accepté (précise l'ADR 0006).

## Contexte

Les extensions doivent pouvoir ajouter des commandes, du texte dans la barre d'état,
des blocs de code dessinés et des automatismes sur les notes, sans pouvoir lire le
disque, joindre le réseau ou lancer des programmes au-delà de ce que l'utilisateur a
accepté. Une extension bloquée ne doit pas figer l'interface.

## Décision

### Où vivent les extensions

- Installées une fois par ordinateur dans `$XDG_DATA_HOME/tessella/plugins/<id>/`
  (`manifest.json` et un seul script). L'installation copie un dossier choisi par
  l'utilisateur : seulement des fichiers ordinaires, pas de lien symbolique ni de
  sous-dossier, 4 Mio par script et 16 Mio au total, dans un dossier temporaire puis
  remplacé d'un coup.
- Activées coffre par coffre, hors du coffre :
  `$XDG_DATA_HOME/tessella/vaults/<coffre>/plugins.json` garde, pour chaque extension
  active, la liste exacte des permissions acceptées. Rien n'est écrit dans le coffre et
  `.obsidian/` n'est jamais lu (ADR 0013).
- Une mise à jour qui demande une permission de plus désactive l'extension jusqu'à ce
  que l'utilisateur relise et accepte la nouvelle liste. Il n'y a pas de mise à jour
  automatique.

### Permissions

`vault:read`, `vault:write`, `editor`, `network:<hôte>` et `network:*.<domaine>`
(au moins deux étiquettes, une étiquette finale avec une lettre : pas d'adresse IP, pas
de `*` seul). Commandes, barre d'état, notifications, blocs de code et données propres
n'en demandent pas.

### Bac à sable

- Chaque extension tourne dans son propre Web Worker, créé à partir d'un Blob : le
  script d'amorçage de Tessella puis le script de l'extension, dans une fonction qui
  reçoit l'objet `tessella`. Le texte de l'extension n'est jamais évalué par la page.
- Le worker hérite de la politique de sécurité de la page : `connect-src` ne permet que
  l'IPC de Tauri, `script-src 'self'` interdit `eval` et `new Function`, et seul
  `worker-src 'self' blob:` a été ajouté.
- L'IPC de Tauri exige une clé que seule la page connaît : un worker ne peut pas appeler
  les commandes Rust lui-même.
- L'amorçage retire en plus `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`,
  `importScripts`, `indexedDB`, `caches`, `Worker`, `BroadcastChannel`, WebRTC et le
  stockage du navigateur, sur l'objet global et ses prototypes.
- Tout le reste passe par des messages. L'hôte (`ui/src/plugins/host.ts`) vérifie chaque
  appel : permission, type et taille des arguments, chemin relatif sans `..` ni segment
  caché (`.git/hooks` reste hors d'atteinte), fichiers texte seulement, 64 appels en
  cours au plus, 3 notifications par 10 s.
- Le réseau passe par la commande Rust `plugin_fetch`, qui revérifie la permission puis
  n'accepte que `https://` vers un nom d'hôte, sans redirection, vers une adresse IP
  publique seulement (résolveur maison : ni réseau local, ni boucle locale, ni adresses
  réservées), sans en-tête qui change la cible ou les cookies, réponse de 10 Mio au plus.
- Un bloc de code dessiné par une extension est du Markdown, rendu et nettoyé par le
  même moteur que les notes, avec les médias distants interdits : une adresse d'image
  ne peut pas emporter le texte d'une note.

### Surveillance

L'hôte envoie un « ping » toutes les 5 s ; une extension qui ne répond pas à deux pings
de suite est arrêtée (`Worker.terminate()`), ses commandes, blocs et texte de barre
d'état sont retirés, et l'utilisateur est prévenu. Un bloc de code a 5 s pour être
dessiné. À la désactivation, l'extension a 1 s pour exécuter ses `onUnload`.

## Conséquences

- Les extensions Obsidian ne fonctionnent pas : l'API est différente et ne donne pas
  accès au DOM. C'est le prix de l'isolation.
- Une extension ne peut pas ajouter de panneau ni de vue : seulement des commandes, du
  texte dans la barre d'état, des notifications et des blocs de code.
- Une extension qui consomme beaucoup de mémoire tout en répondant aux pings n'est pas
  arrêtée.
