#!/usr/bin/env bash
# Build the tessella-sync-server .deb for the architecture of this machine:
# the sync server alone, for a headless machine, with a systemd unit that is
# installed but not started.
#
#   packaging/build-server-deb.sh              build, then package
#   SKIP_BUILD=1 packaging/build-server-deb.sh  package an already built binary
#   MAINTAINER, VERSION, DEB_ARCH              as for build-deb.sh
#
# Output: target/deb/tessella-sync-server_<version>_<arch>.deb, checked with
# lintian.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
arch=${DEB_ARCH:-$(dpkg --print-architecture)}
case "$arch" in
  amd64) triple=x86_64-unknown-linux-gnu; gnu=x86_64-linux-gnu ;;
  arm64) triple=aarch64-unknown-linux-gnu; gnu=aarch64-linux-gnu ;;
  *) echo "unsupported architecture $arch" >&2; exit 1 ;;
esac
native=$(dpkg --print-architecture)
version=${VERSION:-$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)}
maintainer=${MAINTAINER:-"Tessella maintainers <youssefj55-sketch@users.noreply.github.com>"}
build=(cargo build --release --locked -p tessella-sync --bin tessella-sync-server)
if [ "$arch" = "$native" ]; then
  bin=${BINARY:-target/release/tessella-sync-server}
  strip=strip
else
  bin=${BINARY:-target/$triple/release/tessella-sync-server}
  strip=$gnu-strip
  build+=(--target "$triple")
  triple_env=$(echo "$triple" | tr 'a-z-' 'A-Z_')
  export "CARGO_TARGET_${triple_env}_LINKER=$gnu-gcc" "CC_${triple//-/_}=$gnu-gcc"
fi

if [ -z "${SKIP_BUILD:-}" ]; then
  "${build[@]}"
fi
[ -x "$bin" ] || { echo "missing $bin" >&2; exit 1; }

name=tessella-sync-server
out=target/deb
stage=$out/${name}_${version}_${arch}
rm -rf -- "$root/$stage"
mkdir -p "$stage/DEBIAN"

install -D -m 0755 "$bin" "$stage/usr/bin/$name"
"$strip" --strip-unneeded --remove-section=.comment --remove-section=.note "$stage/usr/bin/$name"
install -D -m 0644 packaging/sync-server/$name.service "$stage/usr/lib/systemd/system/$name.service"

mkdir -p "$stage/usr/share/man/man1" "$stage/usr/share/doc/$name/examples"
gzip -9n < packaging/sync-server/$name.1 > "$stage/usr/share/man/man1/$name.1.gz"
install -m 0644 packaging/linux/copyright "$stage/usr/share/doc/$name/copyright"
sed "s|@MAINTAINER@|$maintainer|; s|^$name (0.1.0)|$name ($version)|" packaging/sync-server/changelog \
  | gzip -9n > "$stage/usr/share/doc/$name/changelog.gz"
gzip -9n < THIRD_PARTY.md > "$stage/usr/share/doc/$name/THIRD_PARTY.md.gz"
gzip -9n < docs/SYNC.md > "$stage/usr/share/doc/$name/SYNC.md.gz"
for f in Caddyfile compose.yaml Dockerfile; do
  install -m 0644 "packaging/sync-server/$f" "$stage/usr/share/doc/$name/examples/$f"
done

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/debian"
printf 'Source: tessella\n\nPackage: %s\nArchitecture: any\n' "$name" > "$work/debian/control"
shlibs=$(cd "$work" && dpkg-shlibdeps -O -e"$root/$stage/usr/bin/$name" 2>/dev/null | sed -n 's/^shlibs:Depends=//p')

installed=$(du -sk --exclude=DEBIAN "$stage" | cut -f1)
cat > "$stage/DEBIAN/control" <<CONTROL
Package: $name
Version: $version
Architecture: $arch
Maintainer: $maintainer
Installed-Size: $installed
Depends: $shlibs
Section: net
Priority: optional
Description: end-to-end encrypted sync server for Tessella notes
 This server lets the devices of a Tessella vault sync through it. Devices
 encrypt notes before sending them, with a key derived from a passphrase
 that never leaves them: the server never sees note contents, file names
 or passphrases. Each request is signed by a device of the vault.
 .
 The package installs a systemd unit, tessella-sync-server.service, that
 listens on 127.0.0.1:8080 behind an HTTPS proxy. It is not started until
 you enable it.
CONTROL

(cd "$stage" && find usr -type f -print0 | sort -z | xargs -0 md5sum) > "$stage/DEBIAN/md5sums"
chmod 0644 "$stage/DEBIAN/control" "$stage/DEBIAN/md5sums"
find "$stage" -type d -exec chmod 0755 {} +

deb=$out/${name}_${version}_${arch}.deb
dpkg-deb --root-owner-group -Zxz --build "$stage" "$deb" >/dev/null
echo "$deb"
if command -v lintian >/dev/null && [ -z "${SKIP_LINTIAN:-}" ]; then
  lintian --fail-on error,warning --display-info "$deb"
fi
