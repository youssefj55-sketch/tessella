# ADR 0007 — Synchronisation chiffrée de bout en bout
Statut : accepté. Clé de vault dérivée d'une phrase secrète par Argon2id ; chaque objet
(contenu de fichier) chiffré par XChaCha20-Poly1305 avec nonce aléatoire ; les chemins sont
chiffrés aussi (le serveur ne voit que des identifiants opaques et des tailles). Serveur
= stockage d'objets append-only + journal de versions ; il ne peut ni lire ni fusionner.
La fusion se fait chez le client (3 voies avec l'ancêtre commun conservé dans l'historique).
Bibliothèques RustCrypto (MIT/Apache-2.0).
