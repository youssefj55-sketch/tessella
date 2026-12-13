#!/usr/bin/env bash
# Build a signed APT repository from .deb files.
#
#   KEY_ID=<gpg key id> packaging/apt-repo.sh <output dir> <package.deb>...
#
# The repository has one suite, "stable", and one component, "main", for amd64
# and arm64. Publish the output directory on any static web server, together
# with the public key exported by:
#
#   gpg --export <key id> > tessella-archive-keyring.gpg
#
# Users then install with:
#
#   sudo install -m 0644 tessella-archive-keyring.gpg /usr/share/keyrings/
#   echo "deb [signed-by=/usr/share/keyrings/tessella-archive-keyring.gpg] https://<host>/<path> stable main" \
#     | sudo tee /etc/apt/sources.list.d/tessella.list
#   sudo apt update && sudo apt install tessella
#
# GNUPGHOME and KEY_ID choose the signing key; nothing is signed without them.
set -euo pipefail
[ $# -ge 2 ] || { sed -n '2,19p' "$0"; exit 2; }
: "${KEY_ID:?set KEY_ID to the signing key}"
out=$1
shift

mkdir -p "$out/pool/main/t/tessella"
for deb in "$@"; do
  cp -- "$deb" "$out/pool/main/t/tessella/"
done

cd "$out"
for arch in amd64 arm64; do
  dir=dists/stable/main/binary-$arch
  mkdir -p "$dir"
  apt-ftparchive --arch "$arch" packages pool > "$dir/Packages"
  gzip -9nk -f "$dir/Packages"
  xz -9k -f "$dir/Packages"
done

apt-ftparchive \
  -o APT::FTPArchive::Release::Origin=Tessella \
  -o APT::FTPArchive::Release::Label=Tessella \
  -o APT::FTPArchive::Release::Suite=stable \
  -o APT::FTPArchive::Release::Codename=stable \
  -o APT::FTPArchive::Release::Architectures="amd64 arm64" \
  -o APT::FTPArchive::Release::Components=main \
  -o APT::FTPArchive::Release::Description="Tessella Markdown notes" \
  release dists/stable > dists/stable/Release

rm -f dists/stable/InRelease dists/stable/Release.gpg
gpg --batch --yes --local-user "$KEY_ID" --digest-algo SHA512 --clearsign -o dists/stable/InRelease dists/stable/Release
gpg --batch --yes --local-user "$KEY_ID" --digest-algo SHA512 --armor --detach-sign -o dists/stable/Release.gpg dists/stable/Release
echo "repository ready in $out (signed by $KEY_ID)"
