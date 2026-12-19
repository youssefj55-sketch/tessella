# Publishing a Tessella release

This document lists the steps that **only you** can do: create the GitHub
repository, create the real signing key, choose where to host the APT
repository, and publish. None of this has been done; everything else is ready
and tested with throwaway keys.

## What is ready

| Item | Where | Tested |
|---|---|---|
| CI on every push and pull request: lint, Rust and UI tests, e2e, amd64 and arm64 .deb, install and upgrade in clean Ubuntu 24.04 and 26.04 | `.github/workflows/ci.yml` | `actionlint` with no errors; the same commands pass here |
| Packages for a release, attached to a **draft** release (not visible to the public) | `.github/workflows/release.yml` | `actionlint` with no errors; never run on GitHub (no repository) |
| Signed APT repository (suite `stable`, component `main`, amd64 and arm64) | `packaging/apt-repo.sh` | `packaging/test-apt-repo.sh`: install, upgrade, rejection of another key |
| Signing with two keys to change keys | `KEY_ID="<ancienne> <nouvelle>" packaging/apt-repo.sh` | `packaging/test-key-rotation.sh` on 24.04 and 26.04 (see below) |

The arm64 package has never run on real arm64 hardware: here it is
cross-compiled and tested under qemu emulation; on GitHub, it will be built
and tested on a real arm64 runner.

## 1. Create the GitHub repository (once)

1. Create an empty repository on GitHub, without a README or license (they
   already exist).
   **Decision**: public or private. GitHub's arm64 runners are free for a
   public repository; for a private repository they have been available since
   January 2026 but use the minutes of your plan.
2. In the `tessella` folder:
   ```sh
   git remote add origin git@github.com:<ton-compte>/tessella.git
   git push -u origin main
   ```
3. Open the *Actions* tab: the **CI** workflow starts on its own. It must
   finish green. If it fails, the cause is in the log of the red step.

## 2. Prepare a release

1. Put the number in `Cargo.toml` (`[workspace.package] version`), for
   example `0.3.0`.
2. Add an entry at the top of `packaging/linux/changelog` and of `PROGRESS.md`.
3. Commit, then tag and push:
   ```sh
   git commit -am "Tessella 0.3.0"
   git tag v0.3.0
   git push origin main v0.3.0
   ```
4. The **Release packages** workflow builds both `.deb` files, checks them
   (lintian, install, upgrade, uninstall on 24.04 and 26.04) and creates a
   **draft** release with the packages and their checksums
   `SHA256SUMS-amd64` and `SHA256SUMS-arm64`. The tag must be `v` followed by
   the number in `Cargo.toml`, otherwise the workflow stops.
5. Review the draft (*Releases* page), then click *Publish release* when you
   are ready. **Decision**: this is the publication.

## 3. Create the APT signing key (once)

On an offline machine if possible. The private key never goes into the repository.

```sh
gpg --quick-gen-key "Tessella archive <ton-adresse>" ed25519 sign 2y
gpg --list-keys --with-colons "Tessella archive" | awk -F: '/^fpr/ {print $10; exit}'   # l'empreinte
gpg --export <empreinte> > tessella-archive-keyring.gpg        # la clé publique, à publier
gpg --export-secret-keys --armor <empreinte> > cle-privee.asc  # sauvegarde, sur un support hors ligne
gpg --gen-revoke <empreinte> > revocation.asc                  # à garder hors ligne, ne sert qu'en cas de vol
```

(In the block above, the comments mean: the fingerprint; the public key, to
publish; backup, on offline media; keep offline, used only if the key is
stolen.)

The key expires after 2 years (`2y`): before it does, follow "Changing the
key" below, or extend it with `gpg --quick-set-expire <empreinte> 2y` and
publish the public key again.

## 4. Build and publish the APT repository

1. Download the release's `.deb` files (amd64 and arm64) into a folder, and
   check the checksums with `sha256sum -c SHA256SUMS-amd64` (and arm64).
2. Build the repository:
   ```sh
   KEY_ID=<empreinte> packaging/apt-repo.sh depot/ tessella_0.3.0_amd64.deb tessella_0.3.0_arm64.deb
   ```
   For a later release, run the same command again on the same `depot/`
   folder with the new packages: the old ones stay in `pool/`.
3. **Decision**: hosting. A static web server over HTTPS is enough (GitHub
   Pages, a server of your own…). Copy the whole `depot/` folder and the
   `tessella-archive-keyring.gpg` file to the root.
4. From a clean Ubuntu machine, check the commands given to users
   (section 5).

## 5. What users type

```sh
sudo install -d /usr/share/keyrings
curl -fsSL https://<ton-hôte>/tessella-archive-keyring.gpg | sudo tee /usr/share/keyrings/tessella-archive-keyring.gpg > /dev/null
echo "deb [signed-by=/usr/share/keyrings/tessella-archive-keyring.gpg] https://<ton-hôte> stable main" \
  | sudo tee /etc/apt/sources.list.d/tessella.list
sudo apt update && sudo apt install tessella
```

## Changing the key

Do this before the key expires, or right away if the key has leaked (in that
case, also publish `revocation.asc` and announce it).

1. Create the new key (section 3).
2. Publish a keyring file that contains **both** keys:
   ```sh
   gpg --export <ancienne> <nouvelle> > tessella-archive-keyring.gpg
   ```
   and replace the one on the host.
3. Sign the repository with both keys:
   ```sh
   KEY_ID="<ancienne> <nouvelle>" packaging/apt-repo.sh depot/
   ```
   (with no new package, the command re-signs the existing index; add the
   `.deb` files of a new release if you have any).
4. Tell users to run the `curl … | sudo tee …` command from section 5 again,
   which installs the file with both keys. Keep this transition period for
   several months.
5. Only then, sign with the new key alone:
   `KEY_ID=<nouvelle> packaging/apt-repo.sh depot/`, and publish a keyring
   file that contains only the new key.

What `packaging/test-key-rotation.sh` proves (two throwaway keys, in clean
Ubuntu 24.04 and 26.04 containers):

1. a machine that knows only the old key reads the repository signed by both;
2. with the file containing both keys, it reads the repository signed by the new key alone;
3. a machine that never received the new file is rejected at that point
   (hence the transition period);
4. a repository signed by no known key is rejected.

## Summary of the decisions waiting for you

- Public or private GitHub repository.
- Publishing the draft release.
- Creating and keeping the real signing key.
- Hosting the APT repository (and therefore its address).

Sources: availability of arm64 runners —
https://github.blog/changelog/2025-08-07-arm64-hosted-runners-for-public-repositories-are-now-generally-available/
and https://github.blog/changelog/2026-01-29-arm64-standard-runners-are-now-available-in-private-repositories
