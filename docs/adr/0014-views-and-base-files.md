# ADR 0014 : vues sur les propriétés, fichiers `.tql` et lecture des `.base`

Statut : accepté.

## Contexte

Les vues de type base de données (tableau, cartes, kanban) sont parmi les fonctions les
plus demandées (PAIN_POINTS P04 : le kanban et les tableaux modifiables demandent des
extensions qui stockent leurs données dans des formats à elles). Obsidian a introduit les
fichiers `.base`, dont la syntaxe est décrite publiquement dans sa documentation
(obsidian.md/help/bases/syntax). Contraintes :

- salle blanche (ADR 0002) : seule la documentation publique est utilisée pour comprendre
  le format `.base` ; aucun code n'est consulté ;
- compatibilité octet par octet (ADR 0003) : ouvrir un vault ne doit modifier aucun
  fichier, y compris les `.base` ;
- un seul moteur de requêtes : TQL (ADR 0012) existe déjà, testé et mesuré sur
  100 000 notes. Un second moteur doublerait les défauts et les écarts.

## Décision

- Une vue est une requête TQL précédée d'options en commentaires (`// vue: kanban`,
  `// colonnes: …`, `// date: …`, `// image: …`). Le fichier reste lisible, modifiable à
  la main et sans perte dans n'importe quel éditeur. Les options vivent dans un bloc
  ```` ```tql ```` d'une note ou dans un fichier `.tql`, qui peut contenir plusieurs vues
  séparées par une ligne `---`.
- Modifier une cellule ou déplacer une carte de kanban change la propriété dans la note
  source avec l'édition de propriétés existante (`propedit`), qui ne touche à aucun autre
  octet. Les données restent dans les notes ; la vue n'a pas d'état à elle.
- Un fichier `.base` est lu par `bases.rs`, qui traduit ses filtres, formules, colonnes,
  tris, regroupements et limites en TQL. Le fichier n'est jamais réécrit. Ce qui ne se
  traduit pas (un type de vue inconnu, un résumé, une fonction absente de TQL) est
  signalé dans la vue ; un filtre non traduit empêche d'afficher la vue plutôt que d'en
  montrer une fausse. L'utilisateur peut enregistrer une copie en `.tql`.
- Les images de couverture viennent uniquement du vault, jamais d'une adresse Internet
  (pas de requête réseau implicite, différenciateur de confidentialité).

## Conséquences

- Les `.base` simples s'affichent sans extension ; les plus avancés affichent
  clairement ce qui manque. Le taux de couverture du format dépend de TQL, que l'on peut
  étendre fonction par fonction.
- Un `.base` modifié dans Tessella n'existe pas : la version modifiable est le `.tql`.
  C'est un choix assumé pour ne jamais risquer de corrompre un fichier qu'Obsidian relit.
- Les tests aléatoires vérifient que toute traduction sans erreur donne une requête TQL
  valide.
