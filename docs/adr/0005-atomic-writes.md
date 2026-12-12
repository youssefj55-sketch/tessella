# ADR 0005 — Écritures atomiques et historique
Statut : accepté. Écriture = fichier temporaire `.<nom>.tessella-tmp-<rand>` dans le même dossier,
`write_all`, `fsync`, permissions d'origine recopiées, `rename` sur la cible, `fsync` du dossier.
Avant tout écrasement, l'ancienne version est stockée dans l'historique (zstd, dédupliqué par
BLAKE3). Un crash laisse soit l'ancien soit le nouveau fichier, jamais un mélange ; les
temporaires orphelins sont nettoyés à l'ouverture suivante.
