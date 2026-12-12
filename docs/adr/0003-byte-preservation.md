# ADR 0003 — Préservation octet par octet
Statut : accepté. Ouvrir, indexer, rechercher ou afficher une note ne l'écrit jamais.
L'éditeur n'enregistre que si le contenu a changé (comparaison du hash). L'édition d'une
propriété réécrit uniquement la plage d'octets de cette clé. Fins de ligne (LF/CRLF), BOM
et absence de saut de ligne final sont conservés. Test : `vault_is_untouched_after_full_index`.
