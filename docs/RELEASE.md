# Publier une version de Tessella

Ce document liste les étapes que **toi seul** peux faire : créer le dépôt
GitHub, créer la vraie clé de signature, choisir l'hébergement du dépôt APT et
publier. Rien de cela n'a été fait ; tout le reste est prêt et testé avec des
clés jetables.

## Ce qui est prêt

| Élément | Où | Testé |
|---|---|---|
| CI à chaque push et pull request : lint, tests Rust et UI, e2e, .deb amd64 et arm64, installation et mise à jour dans Ubuntu 24.04 et 26.04 vierges | `.github/workflows/ci.yml` | `actionlint` sans erreur ; les mêmes commandes passent ici |
| Paquets d'une version, attachés à un **brouillon** de release (invisible du public) | `.github/workflows/release.yml` | `actionlint` sans erreur ; jamais lancé sur GitHub (pas de dépôt) |
| Dépôt APT signé (suite `stable`, composant `main`, amd64 et arm64) | `packaging/apt-repo.sh` | `packaging/test-apt-repo.sh` : installation, mise à jour, refus d'une autre clé |
| Signature par deux clés pour changer de clé | `KEY_ID="<ancienne> <nouvelle>" packaging/apt-repo.sh` | `packaging/test-key-rotation.sh` sur 24.04 et 26.04 (voir plus bas) |

Le paquet arm64 n'a jamais tourné sur du vrai matériel arm64 : ici il est
construit en compilation croisée et testé sous émulation qemu ; sur GitHub, il
sera construit et testé sur un runner arm64 réel.

## 1. Créer le dépôt GitHub (une fois)

1. Crée un dépôt vide sur GitHub, sans README ni licence (ils existent déjà).
   **Décision** : public ou privé. Les runners arm64 de GitHub sont gratuits
   pour un dépôt public ; pour un dépôt privé ils sont disponibles depuis
   janvier 2026 mais consomment les minutes de ton forfait.
2. Dans le dossier `tessella` :
   ```sh
   git remote add origin git@github.com:<ton-compte>/tessella.git
   git push -u origin main
   ```
3. Ouvre l'onglet *Actions* : le workflow **CI** démarre tout seul. Il doit
   finir au vert. S'il échoue, la cause est dans le journal de l'étape rouge.

## 2. Préparer une version

1. Mets le numéro dans `Cargo.toml` (`[workspace.package] version`), par
   exemple `0.3.0`.
2. Ajoute une entrée en tête de `packaging/linux/changelog` et de `PROGRESS.md`.
3. Commit, puis étiquette et pousse :
   ```sh
   git commit -am "Tessella 0.3.0"
   git tag v0.3.0
   git push origin main v0.3.0
   ```
4. Le workflow **Release packages** construit les deux `.deb`, les vérifie
   (lintian, installation, mise à jour, désinstallation sur 24.04 et 26.04) et
   crée un **brouillon** de release avec les paquets et leurs empreintes
   `SHA256SUMS-amd64` et `SHA256SUMS-arm64`. Le tag doit être `v` suivi du
   numéro de `Cargo.toml`, sinon le workflow s'arrête.
5. Relis le brouillon (page *Releases*), puis clique sur *Publish release*
   quand tu es prêt. **Décision** : c'est la publication.

## 3. Créer la clé de signature APT (une fois)

Sur une machine hors ligne si possible. La clé privée ne va jamais dans le dépôt.

```sh
gpg --quick-gen-key "Tessella archive <ton-adresse>" ed25519 sign 2y
gpg --list-keys --with-colons "Tessella archive" | awk -F: '/^fpr/ {print $10; exit}'   # l'empreinte
gpg --export <empreinte> > tessella-archive-keyring.gpg        # la clé publique, à publier
gpg --export-secret-keys --armor <empreinte> > cle-privee.asc  # sauvegarde, sur un support hors ligne
gpg --gen-revoke <empreinte> > revocation.asc                  # à garder hors ligne, ne sert qu'en cas de vol
```

La clé expire au bout de 2 ans (`2y`) : avant l'échéance, suis « Changer de
clé » ci-dessous, ou prolonge-la avec `gpg --quick-set-expire <empreinte> 2y`
et republie la clé publique.

## 4. Construire et publier le dépôt APT

1. Récupère les `.deb` de la release (amd64 et arm64) dans un dossier, vérifie
   les empreintes avec `sha256sum -c SHA256SUMS-amd64` (et arm64).
2. Construis le dépôt :
   ```sh
   KEY_ID=<empreinte> packaging/apt-repo.sh depot/ tessella_0.3.0_amd64.deb tessella_0.3.0_arm64.deb
   ```
   Pour une version suivante, relance la même commande sur le même dossier
   `depot/` avec les nouveaux paquets : les anciens restent dans `pool/`.
3. **Décision** : l'hébergement. Il suffit d'un serveur web statique en HTTPS
   (GitHub Pages, un serveur à toi…). Copie tout le dossier `depot/` et le
   fichier `tessella-archive-keyring.gpg` à la racine.
4. Vérifie depuis une machine Ubuntu vierge les commandes données aux
   utilisateurs (section 5).

## 5. Ce que les utilisateurs tapent

```sh
sudo install -d /usr/share/keyrings
curl -fsSL https://<ton-hôte>/tessella-archive-keyring.gpg | sudo tee /usr/share/keyrings/tessella-archive-keyring.gpg > /dev/null
echo "deb [signed-by=/usr/share/keyrings/tessella-archive-keyring.gpg] https://<ton-hôte> stable main" \
  | sudo tee /etc/apt/sources.list.d/tessella.list
sudo apt update && sudo apt install tessella
```

## Changer de clé

À faire avant l'expiration, ou tout de suite si la clé a fuité (dans ce cas,
publie aussi `revocation.asc` et annonce-le).

1. Crée la nouvelle clé (section 3).
2. Publie un fichier de clés qui contient **les deux** :
   ```sh
   gpg --export <ancienne> <nouvelle> > tessella-archive-keyring.gpg
   ```
   et remplace celui de l'hébergement.
3. Signe le dépôt avec les deux clés :
   ```sh
   KEY_ID="<ancienne> <nouvelle>" packaging/apt-repo.sh depot/
   ```
   (sans paquet nouveau, la commande re-signe l'index existant ; ajoute les
   `.deb` d'une nouvelle version si tu en as).
4. Annonce aux utilisateurs de relancer la commande `curl … | sudo tee …` de
   la section 5, qui installe le fichier aux deux clés. Garde cette période de
   transition plusieurs mois.
5. Ensuite seulement, signe avec la nouvelle clé seule :
   `KEY_ID=<nouvelle> packaging/apt-repo.sh depot/`, et publie un fichier de
   clés qui ne contient plus que la nouvelle.

Ce que prouve `packaging/test-key-rotation.sh` (deux clés jetables, dans des
conteneurs Ubuntu 24.04 et 26.04 vierges) :

1. une machine qui ne connaît que l'ancienne clé lit le dépôt signé par les deux ;
2. avec le fichier aux deux clés, elle lit le dépôt signé par la nouvelle seule ;
3. une machine qui n'a jamais reçu le nouveau fichier est refusée à ce
   moment-là (d'où la période de transition) ;
4. un dépôt signé par aucune clé connue est refusé.

## Récapitulatif des décisions qui t'attendent

- Dépôt GitHub public ou privé.
- Publication du brouillon de release.
- Création et garde de la vraie clé de signature.
- Hébergement du dépôt APT (et donc son adresse).

Sources : disponibilité des runners arm64 —
https://github.blog/changelog/2025-08-07-arm64-hosted-runners-for-public-repositories-are-now-generally-available/
et https://github.blog/changelog/2026-01-29-arm64-standard-runners-are-now-available-in-private-repositories
