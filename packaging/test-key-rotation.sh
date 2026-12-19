#!/usr/bin/env bash
# Rotation of the APT signing key, tested end to end with two throw-away keys
# made for this test and deleted afterwards. It never touches a real key.
#
#   packaging/test-key-rotation.sh ubuntu:24.04 <package.deb>
#
# The steps follow docs/RELEASE.md, "Changer de clé":
#   1. a machine that only knows the old key reads the repository while it is
#      signed by both keys;
#   2. it receives the keyring with both keys (the transition), and still reads
#      the repository once only the new key signs it;
#   3. a machine that never received the new keyring is refused by then, which
#      is why the transition period lasts a while;
#   4. a repository signed with no key it knows is refused.
set -euo pipefail
image=$1 deb=$2
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
server=
cleanup() { [ -n "$server" ] && kill "$server" 2>/dev/null; rm -rf -- "$work"; }
trap cleanup EXIT

export GNUPGHOME=$work/gnupg
mkdir -m 700 "$GNUPGHOME"
gpg --batch --quiet --passphrase '' --quick-gen-key "Tessella TEST ONLY old key <old@invalid>" ed25519 sign 1d
gpg --batch --quiet --passphrase '' --quick-gen-key "Tessella TEST ONLY new key <new@invalid>" ed25519 sign 1d
old=$(gpg --batch --list-keys --with-colons "old@invalid" | awk -F: '/^fpr/ {print $10; exit}')
new=$(gpg --batch --list-keys --with-colons "new@invalid" | awk -F: '/^fpr/ {print $10; exit}')
gpg --batch --export "$old" > "$work/old.gpg"
gpg --batch --export "$old" "$new" > "$work/both.gpg"

KEY_ID="$old $new" "$root/packaging/apt-repo.sh" "$work/repo" "$deb" >/dev/null
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
(cd "$work/repo" && exec python3 -m http.server "$port" --bind 127.0.0.1 >/dev/null 2>&1) &
server=$!
sleep 1

cat > "$work/steps.sh" <<STEPS
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
src() { echo "deb [signed-by=/usr/share/keyrings/tessella-archive-keyring.gpg] http://127.0.0.1:$port stable main" > /etc/apt/sources.list.d/tessella.list; }
src
install -m 0644 /work/old.gpg /usr/share/keyrings/tessella-archive-keyring.gpg
apt-get update -qq
apt-get install -y -qq tessella > /dev/null
echo "1. old keyring, index signed by both keys: installed \$(dpkg-query -W -f '\${Version}' tessella)"
install -m 0644 /work/both.gpg /usr/share/keyrings/tessella-archive-keyring.gpg
touch /work/step1
while [ ! -e /work/step2 ]; do sleep 1; done
apt-get update -qq
echo "2. keyring with both keys, index signed by the new key only: accepted"
install -m 0644 /work/old.gpg /usr/share/keyrings/tessella-archive-keyring.gpg
# A machine that missed the transition: it has never fetched this index (the
# cached copy, already checked with both keys, would be answered 304).
rm -rf /var/lib/apt/lists/*
if apt-get update -qq 2>/tmp/err; then echo "FAIL: old keyring accepted an index signed by the new key only"; exit 1; fi
grep -q "NO_PUBKEY\|not signed\|invalid" /tmp/err
echo "3. old keyring only, index signed by the new key only: refused"
: > /usr/share/keyrings/tessella-archive-keyring.gpg
rm -rf /var/lib/apt/lists/*
if apt-get update -qq 2>/tmp/err; then echo "FAIL: index accepted with an empty keyring"; exit 1; fi
echo "4. no known key: refused"
STEPS

docker run --rm --network host ${PLATFORM:+--platform "$PLATFORM"} -v "$work:/work" "$image" bash /work/steps.sh &
runner=$!
while [ ! -e "$work/step1" ]; do
  kill -0 "$runner" 2>/dev/null || { wait "$runner"; exit 1; }
  sleep 1
done
KEY_ID="$new" "$root/packaging/apt-repo.sh" "$work/repo" >/dev/null
touch "$work/step2"
wait "$runner"
echo "PASS: key rotation on $image"
