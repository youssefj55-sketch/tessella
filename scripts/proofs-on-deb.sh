#!/usr/bin/env bash
# Runs every end-to-end proof on the Tessella installed by apt, one after the
# other, and keeps each result under bench-results/proofs/<name>/deb-<version>/.
#
#   sudo scripts/proofs-on-deb.sh 0.3.0
#
# Needs: the package installed (/usr/bin/tessella), Xvfb, mutter, weston,
# notification-daemon, nautilus and gvfs, as the scripts themselves say.
# Each proof's exit status goes to bench-results/proofs/deb-<version>.txt.
set -uo pipefail
version=${1:?version of the installed package}
root=$(cd "$(dirname "$0")/.." && pwd)
app=/usr/bin/tessella
x=(dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24")
summary=$root/bench-results/proofs/deb-$version.txt
: > "$summary"
installed=$(dpkg-query -W -f '${Version}' tessella)
[ "$installed" = "$version" ] || { echo "tessella $installed is installed, not $version" >&2; exit 1; }
echo "tessella $installed, $(sha256sum "$app" | cut -c1-16)… /usr/bin/tessella, $(date -u +%FT%TZ)" >> "$summary"

run() {
  local name=$1; shift
  local out=$root/bench-results/proofs/$name/deb-$version
  mkdir -p "$out"
  echo "== $name $(date +%T)"
  ( cd "$root" && "$@" ) > "$out/run.log" 2>&1
  local rc=$?
  echo "$name: exit $rc" >> "$summary"
  echo "   exit $rc"
}
out() { echo "$root/bench-results/proofs/$1/deb-$version"; }

run e2e bash -c "cd ui && ${x[*]@Q} node e2e/run.mjs $app"
run journeys bash -c "cd ui && ${x[*]@Q} node e2e/journeys.mjs $app"
run daily "${x[@]}" node ui/e2e/daily.mjs $app "$(out daily)"
run opendialog "${x[@]}" node ui/e2e/opendialog.mjs $app "$(out opendialog)"
run notify env WD_PORT=4450 "${x[@]}" node ui/e2e/notify.mjs $app "$(out notify)"
run nautilus "${x[@]}" bash ui/e2e/nautilus.sh $app "$(out nautilus)"
run wayland dbus-run-session -- node ui/e2e/wayland.mjs $app "$(out wayland)"
run colors "${x[@]}" node ui/e2e/colors.mjs $app "$(out colors)/result.json"
run a11y env WD_PORT=4450 "${x[@]}" node ui/e2e/a11y.mjs $app "$(out a11y)"
run final-shots env WD_PORT=4450 "${x[@]}" node ui/e2e/final-shots.mjs $app "$(out final-shots)"
run write-errors setpriv --bounding-set=-dac_override,-dac_read_search -- "${x[@]}" node ui/e2e/write-errors.mjs $app "$(out write-errors)/result.json"
echo "== done"
cat "$summary"
