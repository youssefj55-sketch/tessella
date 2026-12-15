#!/usr/bin/env bash
# Runs inside a clean Ubuntu container (see test-deb-container.sh).
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }

. /etc/os-release
step "System: $PRETTY_NAME ($(dpkg --print-architecture))"
# Docker images of Ubuntu are "minimized": dpkg skips manual pages and
# documentation. A real installation keeps them, so the test does too.
rm -f /etc/dpkg/dpkg.cfg.d/excludes
apt-get update -qq
# What a desktop installation already has; the package must bring the rest.
apt-get install -y -qq --no-install-recommends desktop-file-utils shared-mime-info hicolor-icon-theme xvfb xauth x11-utils >/dev/null

step "Install"
apt-get install -y -qq /pkg/old.deb >/dev/null
dpkg -s tessella | grep -E '^(Status|Version):'
dpkg -L tessella > /tmp/files
tessella --version
tessella --help | head -1
man_page=$(dpkg -L tessella | grep man1/tessella.1.gz)
[ -s "$man_page" ] || fail "manual page"
grep -q 'text/markdown=org.tessella.Tessella.desktop' /usr/share/applications/mimeinfo.cache || fail "desktop entry not registered for text/markdown"
grep -q 'x-scheme-handler/tessella=org.tessella.Tessella.desktop' /usr/share/applications/mimeinfo.cache || fail "desktop entry not registered for tessella:// links"
for s in 16 32 48 128 256 512; do [ -f /usr/share/icons/hicolor/${s}x${s}/apps/org.tessella.Tessella.png ] || fail "icon $s"; done
echo "desktop entry, MIME type, icons and manual page in place"

step "Launch on a vault (virtual screen)"
mkdir -p /tmp/vault/.obsidian /tmp/home
printf '# Hello\n\nA [[link]] and #tag.\n' > /tmp/vault/Hello.md
printf 'caf\xe9\n' > /tmp/vault/latin1.md
before=$(cd /tmp/vault && find . -type f -print0 | sort -z | xargs -0 sha256sum)
export HOME=/tmp/home XDG_CONFIG_HOME=/tmp/home/.config XDG_CACHE_HOME=/tmp/home/.cache XDG_DATA_HOME=/tmp/home/.local/share
export WEBKIT_DISABLE_COMPOSITING_MODE=1 NO_AT_BRIDGE=1
xvfb-run -a -s "-screen 0 1280x800x24" bash -c '
  tessella /tmp/vault/Hello.md > /tmp/app.log 2>&1 &
  pid=$!
  for i in $(seq 1 60); do
    if xwininfo -root -tree 2>/dev/null | grep -q "\"Tessella"; then break; fi
    sleep 0.5
  done
  xwininfo -root -tree | grep "\"Tessella" || { cat /tmp/app.log; exit 1; }
  # Give the page time to load the vault (up to 2 minutes: an emulated arm64
  # run is slow; a native one is done in a second), then check it is alive.
  for i in $(seq 1 240); do ls /tmp/home/.cache/tessella/vaults/*/ >/dev/null 2>&1 && break; sleep 0.5; done
  sleep 2
  kill -0 $pid || { cat /tmp/app.log; exit 1; }
  kill $pid; wait $pid 2>/dev/null || true
' || fail "the application did not start"
ls -d /tmp/home/.local/share/tessella/vaults/* >/dev/null 2>&1 || ls -d /tmp/home/.cache/tessella/vaults/* >/dev/null || fail "the vault was not opened"
after=$(cd /tmp/vault && find . -type f -print0 | sort -z | xargs -0 sha256sum)
[ "$before" = "$after" ] || fail "opening the vault changed its files"
echo "window shown, vault opened, vault files unchanged"

step "Upgrade"
apt-get install -y -qq /pkg/new.deb >/dev/null
dpkg -s tessella | grep -E '^Version:'
tessella --version

step "Remove"
apt-get purge -y -qq tessella >/dev/null
left=0
while read -r f; do
  if [ -f "$f" ]; then echo "left behind: $f"; left=1; fi
done < /tmp/files
[ "$left" = 0 ] || fail "files left after purge"
hash -r; [ ! -e /usr/bin/tessella ] && ! command -v tessella >/dev/null || fail "tessella still on PATH"
grep -q 'org.tessella.Tessella' /usr/share/applications/mimeinfo.cache && fail "MIME cache still names Tessella"
echo "no file left behind"

step "PASS on $PRETTY_NAME"
