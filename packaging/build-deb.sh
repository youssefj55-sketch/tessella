#!/usr/bin/env bash
# Build the Tessella .deb for the architecture of this machine.
#
#   packaging/build-deb.sh            build the app, then the package
#   SKIP_BUILD=1 packaging/build-deb.sh   package an already built binary
#   MAINTAINER="Name <mail>"          maintainer field (default: the project's GitHub address)
#   VERSION=0.1.1                     override the version (upgrade tests)
#   DEB_ARCH=arm64                    cross-build for arm64 (needs the aarch64
#                                     toolchain and arm64 -dev packages, see
#                                     packaging/README.md)
#
# Output: target/deb/tessella_<version>_<arch>.deb, checked with lintian.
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
if [ "$arch" = "$native" ]; then
  bin=${BINARY:-target/release/tessella}
  strip=strip
  build=(cargo tauri build --no-bundle)
else
  bin=${BINARY:-target/$triple/release/tessella}
  strip=$gnu-strip
  build=(cargo tauri build --no-bundle --target "$triple")
  export PKG_CONFIG_ALLOW_CROSS=1 PKG_CONFIG_PATH=/usr/lib/$gnu/pkgconfig PKG_CONFIG_LIBDIR=/usr/lib/$gnu/pkgconfig:/usr/share/pkgconfig
  triple_env=$(echo "$triple" | tr 'a-z-' 'A-Z_')
  export "CARGO_TARGET_${triple_env}_LINKER=$gnu-gcc" "CC_${triple//-/_}=$gnu-gcc" "CXX_${triple//-/_}=$gnu-g++"
  export DEB_HOST_ARCH=$arch DEB_HOST_MULTIARCH=$gnu DEB_HOST_GNU_TYPE=$gnu
fi

if [ -z "${SKIP_BUILD:-}" ]; then
  (cd crates/tessella-app && "${build[@]}")
fi
[ -x "$bin" ] || { echo "missing $bin" >&2; exit 1; }

out=target/deb
stage=$out/tessella_${version}_${arch}
rm -rf -- "$root/$stage"
mkdir -p "$stage/DEBIAN"

# Program, stripped of debugging data.
install -D -m 0755 "$bin" "$stage/usr/bin/tessella"
"$strip" --strip-unneeded --remove-section=.comment --remove-section=.note "$stage/usr/bin/tessella"

# Desktop entry, AppStream metadata, icons.
install -D -m 0644 packaging/linux/org.tessella.Tessella.desktop "$stage/usr/share/applications/org.tessella.Tessella.desktop"
install -D -m 0644 packaging/linux/org.tessella.Tessella.metainfo.xml "$stage/usr/share/metainfo/org.tessella.Tessella.metainfo.xml"
for size in 16 22 24 32 48 64 128 256 512; do
  dir="$stage/usr/share/icons/hicolor/${size}x${size}/apps"
  mkdir -p "$dir"
  rsvg-convert -w "$size" -h "$size" assets/logo.svg -o "$dir/org.tessella.Tessella.png"
done
install -D -m 0644 assets/logo.svg "$stage/usr/share/icons/hicolor/scalable/apps/org.tessella.Tessella.svg"

# Manual page and documentation.
mkdir -p "$stage/usr/share/man/man1" "$stage/usr/share/doc/tessella"
gzip -9n < packaging/linux/tessella.1 > "$stage/usr/share/man/man1/tessella.1.gz"
install -m 0644 packaging/linux/copyright "$stage/usr/share/doc/tessella/copyright"
sed "s|@MAINTAINER@|$maintainer|; s|^tessella (0.1.0)|tessella ($version)|" packaging/linux/changelog \
  | gzip -9n > "$stage/usr/share/doc/tessella/changelog.gz"
gzip -9n < THIRD_PARTY.md > "$stage/usr/share/doc/tessella/THIRD_PARTY.md.gz"

install -D -m 0644 packaging/linux/lintian-overrides "$stage/usr/share/lintian/overrides/tessella"

# Shared-library dependencies, computed from the binary itself.
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/debian"
printf 'Source: tessella\n\nPackage: tessella\nArchitecture: any\n' > "$work/debian/control"
shlibs=$(cd "$work" && dpkg-shlibdeps -O -e"$root/$stage/usr/bin/tessella" 2>/dev/null | sed -n 's/^shlibs:Depends=//p')

installed=$(du -sk --exclude=DEBIAN "$stage" | cut -f1)
cat > "$stage/DEBIAN/control" <<CONTROL
Package: tessella
Version: $version
Architecture: $arch
Maintainer: $maintainer
Installed-Size: $installed
Depends: $shlibs
Recommends: gstreamer1.0-plugins-good, gstreamer1.0-pipewire | gstreamer1.0-pulseaudio, git
Section: editors
Priority: optional
Description: private Markdown notes with links, search and history
 Tessella keeps notes as plain Markdown files in a folder of your choice and
 links them with wikilinks. It shows backlinks and unlinked mentions,
 searches the whole vault with operators, keeps a version history outside
 the vault and merges changes made by other programs without losing text.
 .
 It opens existing Obsidian vaults without changing any file that is not
 edited. It has no account and no telemetry and works offline.
CONTROL

(cd "$stage" && find usr -type f -print0 | sort -z | xargs -0 md5sum) > "$stage/DEBIAN/md5sums"
chmod 0644 "$stage/DEBIAN/control" "$stage/DEBIAN/md5sums"
find "$stage" -type d -exec chmod 0755 {} +

deb=$out/tessella_${version}_${arch}.deb
dpkg-deb --root-owner-group -Zxz --build "$stage" "$deb" >/dev/null
echo "$deb"
if command -v lintian >/dev/null && [ -z "${SKIP_LINTIAN:-}" ]; then
  lintian --fail-on error,warning --display-info "$deb"
fi
