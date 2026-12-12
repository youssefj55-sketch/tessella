# ADR 0004 — Index de recherche maison plutôt que Tantivy
Statut : accepté. Les utilisateurs d'Obsidian attendent une recherche par sous-chaîne
(`ana` trouve `banana`) et des opérateurs structurels (`line:`, `block:`, `section:`, `task:`).
Tantivy est un moteur de pertinence par termes entiers ; il faudrait une deuxième passe
pour tout le reste. Décision : index de trigrammes sur le texte normalisé (minuscules, sans
diacritiques) donnant des candidats, puis vérification exacte et évaluation des opérateurs
sur la structure déjà parsée. Mesure de contrôle : < 50 ms sur 100 000 notes (BENCHMARK_REPORT).
