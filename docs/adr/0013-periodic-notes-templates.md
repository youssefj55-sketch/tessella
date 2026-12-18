# ADR 0013 : notes périodiques et modèles, réglages hors du vault

Statut : accepté. Remplace, dans l'ADR 0008, la phrase sur la création de `.tessella/`.

## Contexte

Les notes du jour et les modèles sont parmi les fonctions les plus utilisées. Il faut
un dossier, un format de date et un modèle par période, et des variables dans les
modèles. Trois contraintes :

- la règle de salle blanche (ADR 0002) : les fichiers de réglages de `.obsidian/` ne
  sont pas décrits publiquement ; lire leurs clés reviendrait à les deviner ou à
  étudier le code d'Obsidian ;
- rien n'est écrit dans le vault sans action de l'utilisateur (ADR 0008), et un vault
  ouvert doit rester identique octet par octet (ADR 0003) ;
- un modèle ne doit jamais exécuter de code (les extensions de modèles scriptées sont
  une source de plaintes de sécurité, PAIN_POINTS).

## Décision

- Les réglages propres à un vault (notes périodiques, modèles) sont rangés dans
  `$XDG_CONFIG_HOME/tessella/vaults/<id>.json`, où `<id>` dérive du chemin du vault comme
  pour le cache et l'historique. Le vault n'est jamais modifié par un réglage.
- `.obsidian/` reconnaît la racine d'un vault. Depuis la révision du 18 décembre 2026
  (voir plus bas), quelques réglages y sont lus en lecture seule ; aucun fichier n'y
  est jamais créé, modifié ni supprimé. Sans réglage lu, le format par défaut
  (`YYYY-MM-DD`) est celui que la plupart des vaults utilisent déjà.
- Le cœur écrit son propre moteur de formats de date (`periodic.rs`) : jetons usuels
  documentés publiquement par les bibliothèques de dates, noms FR/EN, semaines ISO ou
  commençant le dimanche. La lecture d'un nom de fichier est stricte : un fichier n'est
  une note périodique que si le format redonne exactement son nom.
- Les modèles (`template.rs`) sont du texte avec des variables fixes : titre, dates avec
  décalage et format, heure, curseur, invites, choix, liens vers les notes voisines. Une
  variable inconnue reste telle quelle. Aucun code n'est évalué.
- Insérer un modèle fusionne ses propriétés dans le frontmatter de la note sans écraser
  les clés existantes, puis place le corps au curseur.

## Conséquences

- Déplacer un vault fait perdre ses réglages périodiques (comme le cache) ; ils tiennent
  en quelques lignes et se refont en une minute.
- Deux appareils synchronisés gardent chacun leurs réglages : c'est voulu, les dossiers
  de notes du jour diffèrent parfois d'un appareil à l'autre. La synchronisation (M8)
  pourra transporter ces réglages si l'utilisateur le demande.
- Un modèle Obsidian qui n'utilise que `{{title}}`, `{{date}}`, `{{time}}` (avec ou sans
  format) fonctionne tel quel ; un modèle scripté ne s'exécute pas, ses balises restent
  visibles.

## Révision du 18 décembre 2026 : réglages d'Obsidian lus en lecture seule

Demande : un vault Obsidian doit marcher sans réglage à la main. Tessella lit donc, à
chaque ouverture, les réglages qui décident où vont les fichiers
(`tessella-core/src/obsidian.rs`) :

| Fichier de `.obsidian/` | Clé | Usage dans Tessella |
|---|---|---|
| `app.json` | `attachmentFolderPath` | dossier des pièces jointes (`/` racine, `./` dossier de la note, `./nom` dossier à côté de la note, sinon dossier du vault) |
| `app.json` | `useMarkdownLinks` | format des liens des pièces jointes (`[texte](chemin)` si vrai) |
| `app.json` | `newFileLocation` = `folder` + `newFileFolderPath` | dossier des nouvelles notes |
| `daily-notes.json` | `folder`, `format`, `template` | dossier, format de date et modèle de la note du jour |
| `daily-notes.json` | `autorun` | ouvrir la note du jour au démarrage |
| `templates.json` | `folder` | dossier des modèles |

Sources, toutes publiques, aucune n'est du code d'Obsidian ni d'une extension :
- aide officielle : obsidian.md/help/attachments (les quatre choix du dossier des
  pièces jointes), obsidian.md/help/plugins/daily-notes (format de date, emplacement,
  modèle) ;
- forum : forum.obsidian.md/t/daily-notes-format-not-saving/81308 (les réglages de la
  note du jour sont dans `.obsidian/daily-notes.json`),
  forum.obsidian.md/t/template-folder-getting-removed/76344 (le dossier des modèles est
  dans `.obsidian/templates.json`) ;
- fichiers de vaults publiés par leurs propriétaires : un `daily-notes.json` sur GitHub
  (clés `folder`, `format`, `template`, `autorun`), des `app.json` montrés sur
  discourse.gohugo.io (`attachmentFolderPath`, `newFileLocation: "folder"`,
  `newFileFolderPath`, `newLinkFormat`, `useMarkdownLinks`), site.aaronhsyong.com et
  wikidocs.net ;
- documentation d'un outil tiers qui lit ces fichiers sans les écrire
  (voicebraindump.com/learn/export-to-obsidian) : sens de `/`, `.` et `./…` dans
  `attachmentFolderPath`, clé `folder` de `templates.json`.

Ce qui n'est pas lu, faute de source publique sûre : les autres valeurs de
`newFileLocation` (Tessella garde alors son comportement : la nouvelle note va à côté
de la note ouverte) et `newLinkFormat` (Tessella écrit déjà le lien le plus court quand
il est sans ambiguïté).

Règles :
- lecture seule : `std::fs::read` sur trois fichiers nommés ; un fichier absent, vide,
  illisible ou de type inattendu ne donne rien et Tessella garde son réglage ;
- priorité : un réglage que l'utilisateur a changé dans Tessella reste le sien ; un
  réglage encore égal à la dernière valeur prise dans `.obsidian/` suit le vault quand
  celui-ci change (`VaultSettings::follow_obsidian`) ; à la première ouverture, les
  réglages d'Obsidian passent avant les indices tirés de la forme du vault (`guess.rs`) ;
- preuve que `.obsidian/` n'est jamais modifié : tests de `obsidian.rs` et parcours
  e2e qui compare l'empreinte SHA-256 de chaque fichier de `.obsidian/` avant et après
  une session complète.
