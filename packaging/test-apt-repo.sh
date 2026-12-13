#!/usr/bin/env bash
# End-to-end test of the APT repository scripts with a throw-away key that is
# made for this test and deleted afterwards. It never touches a real key.
#
#   packaging/test-apt-repo.sh ubuntu:24.04 <old.deb> <new.deb>
#
# Serves the repository on 127.0.0.1, installs tessella from it in a clean
# container, then publishes the newer package and upgrades with apt.
set -euo pipefail
image=$1 old=$2 new=$3
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
server=
cleanup() { [ -n "$server" ] && kill "$server" 2>/dev/null; rm -rf -- "$work"; }
trap cleanup EXIT

export GNUPGHOME=$work/gnupg
mkdir -m 700 "$GNUPGHOME"
gpg --batch --quiet --passphrase '' --quick-gen-key "Tessella TEST ONLY key <test@invalid>" ed25519 sign 1d
key=$(gpg --batch --list-keys --with-colons | awk -F: '/^fpr/ {print $10; exit}')
gpg --batch --export "$key" > "$work/keyring.gpg"

KEY_ID=$key "$root/packaging/apt-repo.sh" "$work/repo" "$old"
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
(cd "$work/repo" && exec python3 -m http.server "$port" --bind 127.0.0.1 >/dev/null 2>&1) &
server=$!
sleep 1

cat > "$work/steps.sh" <<STEPS
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
install -m 0644 /work/keyring.gpg /usr/share/keyrings/tessella-archive-keyring.gpg
echo "deb [signed-by=/usr/share/keyrings/tessella-archive-keyring.gpg] http://127.0.0.1:$port stable main" > /etc/apt/sources.list.d/tessella.list
apt-get update -qq
apt-get install -y -qq tessella > /dev/null
echo "installed from the repository: \$(dpkg-query -W -f '\${Version}' tessella)"
touch /work/installed
while [ ! -e /work/published ]; do sleep 1; done
apt-get update -qq
apt-get install -y -qq --only-upgrade tessella > /dev/null
echo "upgraded from the repository: \$(dpkg-query -W -f '\${Version}' tessella)"
# A repository signed by another key must be refused.
cp /usr/share/keyrings/tessella-archive-keyring.gpg /tmp/k && : > /usr/share/keyrings/tessella-archive-keyring.gpg
if apt-get update -qq 2>/tmp/err; then grep -q "NO_PUBKEY\|not signed\|invalid" /tmp/err || { echo "FAIL: unsigned repository accepted"; exit 1; }; fi
echo "a repository without the right key is refused"
STEPS

docker run --rm --network host ${PLATFORM:+--platform "$PLATFORM"} -v "$work:/work" "$image" bash /work/steps.sh &
runner=$!
while [ ! -e "$work/installed" ]; do
  kill -0 "$runner" 2>/dev/null || { wait "$runner"; exit 1; }
  sleep 1
done
KEY_ID=$key "$root/packaging/apt-repo.sh" "$work/repo" "$new"
touch "$work/published"
wait "$runner"
echo "PASS: signed APT repository on $image"
