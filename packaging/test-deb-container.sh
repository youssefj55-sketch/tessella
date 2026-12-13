#!/usr/bin/env bash
# Install, launch, upgrade and remove the Tessella package in a clean Ubuntu
# container. Run on the host (needs Docker):
#
#   packaging/test-deb-container.sh ubuntu:24.04 target/deb/tessella_0.1.0_amd64.deb target/deb/tessella_0.1.1_amd64.deb
#   PLATFORM=linux/arm64 packaging/test-deb-container.sh ubuntu:24.04 ...arm64.deb ...arm64.deb  (under qemu)
#
# The second package must have a higher version; it is installed over the first.
set -euo pipefail
image=$1 old=$2 new=$3
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cp -- "$old" "$work/old.deb"
cp -- "$new" "$work/new.deb"
cp -- "$root/packaging/container-steps.sh" "$work/steps.sh"
docker run --rm --network host ${PLATFORM:+--platform "$PLATFORM"} -v "$work:/pkg:ro" "$image" bash /pkg/steps.sh
