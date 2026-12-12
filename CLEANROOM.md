# CLEANROOM.md — règles de conception en salle blanche

Tessella est conçu et écrit de zéro. Règles appliquées à chaque commit :

**Interdit** : décompiler, désassembler ou lire le code d'Obsidian (app.asar, JS minifié,
binaires, console développeur, trafic réseau) ; copier son code, son CSS, ses icônes,
ses textes d'interface, son nom, son logo ou son identité visuelle ; copier du code
de plugins communautaires.

**Autorisé et utilisé** : documentation publique (obsidian.md/help), changelog et forum
publics, descriptions publiques des plugins, formats ouverts documentés (CommonMark,
GFM, JSON Canvas, YAML), bibliothèques open source compatibles GPL-3.0 listées dans
THIRD_PARTY.md.

**Identité propre** : nom « Tessella » (une tesselle est un petit carreau de mosaïque :
chaque note est une tesselle, le vault est la mosaïque). Logo : trois tesselles
hexagonales décalées, dessinées pour ce projet (assets/logo.svg). Palette, icônes
d'interface et textes écrits pour ce projet.

Sources consultées pendant la phase 0 :
- https://obsidian.md/help/Plugins/Core%20plugins (liste et rôle des modules)
- https://obsidian.md/help/plugins/search (syntaxe de recherche)
- https://forum.obsidian.md/c/feature-requests/8 (demandes des utilisateurs)
