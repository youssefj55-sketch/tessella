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
- `.obsidian/` sert seulement à reconnaître la racine d'un vault ; aucun de ses fichiers
  n'est lu. L'utilisateur règle une fois le dossier et le format ; le format par défaut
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
