# Packaging Tessella for Ubuntu

Everything here runs locally; nothing is uploaded or signed with a real key.

| Script | What it does |
|---|---|
| `build-deb.sh` | Builds the app (`cargo tauri build`) and the `.deb` in `target/deb/`, then runs lintian with errors and warnings as failures. |
| `test-deb-container.sh` | Installs, launches (virtual screen), upgrades and purges the package in a clean Ubuntu container, and checks the desktop entry, MIME registration, icons, manual page, that the vault is left untouched and that nothing is left behind. |
| `container-steps.sh` | The steps run inside that container. |
| `apt-repo.sh` | Builds a signed APT repository (suite `stable`, component `main`, amd64 and arm64) from `.deb` files, with the key you name in `KEY_ID`. |
| `build-server-deb.sh` | Builds the `tessella-sync-server` package (sync server alone, for a headless machine, with a systemd unit that is installed but not started), then runs lintian. |
| `test-server-deb.sh` | Boots systemd in a clean Ubuntu container, installs that package, enables the service and checks that it answers, runs under a dynamic user, reads its invite code, stops and uninstalls cleanly. |
| `sync-server/` | `Dockerfile`, `compose.yaml` with Caddy for HTTPS, the systemd unit and the manual page of the sync server (see `docs/SYNC.md`). |
| `test-apt-repo.sh` | Tests `apt-repo.sh` end to end with a throw-away key: install from the repository, upgrade from it, and refusal of a repository signed by another key. |
| `test-key-rotation.sh` | Tests a change of signing key with two throw-away keys: index signed by both, keyring with both, then the new key alone (see `docs/RELEASE.md`). |

## Package contents

- `/usr/bin/tessella` (stripped)
- `/usr/share/applications/org.tessella.Tessella.desktop`: opens `text/markdown` files from Files
- `/usr/share/metainfo/org.tessella.Tessella.metainfo.xml` (AppStream, for Ubuntu Software)
- `/usr/share/icons/hicolor/{16,22,24,32,48,64,128,256,512}x…/apps/` and `scalable/apps/`
- `/usr/share/man/man1/tessella.1.gz`
- `/usr/share/doc/tessella/` (copyright, changelog, licences of every bundled dependency)

Dependencies are computed from the binary with `dpkg-shlibdeps`. The desktop
database, MIME cache and icon cache are refreshed by dpkg triggers, so the
package has no maintainer scripts and leaves nothing behind when purged.

## Build

```sh
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libsoup-3.0-dev \
  librsvg2-bin lintian dpkg-dev
cargo install tauri-cli --version '^2'
(cd ui && pnpm install --frozen-lockfile)
packaging/build-deb.sh
```

### arm64 from an amd64 machine

```sh
sudo dpkg --add-architecture arm64      # and add ports.ubuntu.com for arm64
sudo apt install gcc-aarch64-linux-gnu g++-aarch64-linux-gnu \
  libwebkit2gtk-4.1-dev:arm64 libsoup-3.0-dev:arm64 libgtk-3-dev:arm64
rustup target add aarch64-unknown-linux-gnu
DEB_ARCH=arm64 packaging/build-deb.sh
```

On Ubuntu 24.04, `libpango1.0-dev:arm64` conflicts with the amd64 one over a
GObject introspection file that the build does not use; install it with
`dpkg -i --force-overwrite`. `libwebkit2gtk-4.1-dev` cannot be installed for
both architectures at once, so a cross-build replaces the amd64 one until it
is reinstalled. Building on an arm64 machine (as the CI does) avoids this.

## Test in clean containers

```sh
VERSION=0.1.1 SKIP_BUILD=1 packaging/build-deb.sh        # a newer package for the upgrade step
packaging/test-deb-container.sh ubuntu:24.04 target/deb/tessella_0.1.0_amd64.deb target/deb/tessella_0.1.1_amd64.deb
packaging/test-deb-container.sh ubuntu:26.04 target/deb/tessella_0.1.0_amd64.deb target/deb/tessella_0.1.1_amd64.deb
# arm64, emulated (needs qemu-user-static and binfmt):
PLATFORM=linux/arm64 packaging/test-deb-container.sh ubuntu:24.04 target/deb/tessella_0.1.0_arm64.deb target/deb/tessella_0.1.1_arm64.deb
packaging/test-apt-repo.sh ubuntu:24.04 target/deb/tessella_0.1.0_amd64.deb target/deb/tessella_0.1.1_amd64.deb
```

## Publishing the repository

Publishing needs a real signing key and a web host chosen by the project
owner: every step is in `docs/RELEASE.md`. Create the key on an offline machine, keep it out of this repository,
and run `KEY_ID=<fingerprint> packaging/apt-repo.sh <dir> target/deb/*.deb`.
