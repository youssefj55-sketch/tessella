#!/usr/bin/env bash
# Opening a .md file from Files (Nautilus), for real: a window manager
# (mutter, X11), GVfs and Nautilus run in the test session. The app's desktop
# entry (the packaged one, with Exec pointed at the binary under test) is the
# default for text/markdown in a throwaway XDG profile. Nautilus shows a vault
# folder, the note is selected by typing its name and opened with Return, as a
# person would. Passes when a Tessella process started by Nautilus has the
# note's address on its command line and a window of its own, and the vault
# is remembered as recent. 3-tessella.png shows the note open in that window.
#
#   dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
#     bash ui/e2e/nautilus.sh [path/to/tessella] [out-dir]
set -u
repo=$(cd "$(dirname "$0")/../.." && pwd)
app=$(realpath "${1:-$repo/target/release/tessella}")
out=$(realpath -m "${2:-$repo/target/audit/nautilus}")
mkdir -p "$out"
base=$(mktemp -d /tmp/tessella-nautilus-XXXXXX)
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null; done; pkill -f "$base" 2>/dev/null; }
trap cleanup EXIT

vault="$base/Mes notes"
mkdir -p "$vault/.tessella" "$base/config/tessella" "$base/data/applications" "$base/cache"
printf '# Liste de courses\n\nPain, lait, pommes.\n' > "$vault/Liste de courses.md"
printf '# Autre\n' > "$vault/Autre.md"
printf '{"theme":"light","language":"fr","recentVaults":[]}' > "$base/config/tessella/settings.json"
sed "s|^Exec=tessella %U|Exec=$app %U|" "$repo/packaging/linux/org.tessella.Tessella.desktop" > "$base/data/applications/org.tessella.Tessella.desktop"
printf '[Default Applications]\ntext/markdown=org.tessella.Tessella.desktop\n' > "$base/config/mimeapps.list"
update-desktop-database "$base/data/applications" 2>/dev/null
export XDG_CONFIG_HOME="$base/config" XDG_DATA_HOME="$base/data" XDG_CACHE_HOME="$base/cache" WEBKIT_DISABLE_COMPOSITING_MODE=1 LANG=C.UTF-8
export XDG_DATA_DIRS="$base/data:/usr/local/share:/usr/share"

json=()
add() { json+=("$1"); }
mime=$(gio info -a standard::content-type "$vault/Liste de courses.md" | sed -n 's/.*standard::content-type: //p')
default=$(gio mime "$mime" 2>/dev/null | head -1)
add "\"contentType\": \"$mime\", \"gioDefault\": \"$default\""

mutter --x11 --replace --sm-disable >/dev/null 2>&1 &
pids+=($!)
sleep 2
/usr/libexec/gvfsd >/dev/null 2>&1 &
pids+=($!)
nautilus --new-window "$vault" >"$base/nautilus.log" 2>&1 &
pids+=($!)
win=""
for _ in $(seq 60); do
  win=$(xdotool search --onlyvisible --name "Mes notes" 2>/dev/null | while read -r w; do xprop -id "$w" WM_CLASS | grep -qi nautilus && echo "$w"; done | head -1)
  [ -n "$win" ] && break
  sleep 0.5
done
if [ -z "$win" ]; then
  echo "FAIL: no Nautilus window"; tail -20 "$base/nautilus.log"; exit 1
fi
sleep 3
xdotool windowactivate --sync "$win"
sleep 0.5
import -window root "$out/1-nautilus.png"
# Typing a name selects the file in Nautilus (its type-ahead), Return opens it.
xdotool type --delay 60 "Liste"
sleep 1
import -window root "$out/2-selection.png"
xdotool key Return

found=""
for _ in $(seq 60); do
  for p in $(pgrep -f "^$app"); do
    if tr '\0' '\n' < "/proc/$p/environ" 2>/dev/null | grep -q "^XDG_CONFIG_HOME=$base/config$"; then found=$p; break; fi
  done
  [ -n "$found" ] && break
  sleep 0.5
done
if [ -z "$found" ]; then
  echo "FAIL: Nautilus did not start Tessella"; tail -20 "$base/nautilus.log"; exit 1
fi
cmd=$(tr '\0' ' ' < "/proc/$found/cmdline")
parent=$(ps -o comm= -p "$(ps -o ppid= -p "$found" | tr -d ' ')" 2>/dev/null)
title=""
for _ in $(seq 40); do
  # Tessella's own window (WM_CLASS tessella) of the process Nautilus started.
  title=$(xdotool search --onlyvisible --class tessella 2>/dev/null | while read -r w; do xprop -id "$w" _NET_WM_PID | grep -q "= $found$" && xdotool getwindowname "$w"; done | head -1)
  [ -n "$title" ] && break
  sleep 0.5
done
sleep 2
import -window root "$out/3-tessella.png"
for w in $(xdotool search --onlyvisible --name . 2>/dev/null); do echo "$w $(xprop -id "$w" WM_CLASS _NET_WM_PID 2>/dev/null | tr '\n' ' ') :: $(xdotool getwindowname "$w")"; done > "$out/windows.txt"
recent=$(grep -c "Mes notes" "$base/config/tessella/settings.json" 2>/dev/null || true)
add "\"tessellaCmdline\": \"$cmd\", \"startedBy\": \"$parent\", \"windowOfThatProcess\": \"$title\", \"vaultRemembered\": ${recent:-0}"

ok=true
case "$default" in *org.tessella.Tessella.desktop*) ;; *) ok=false ;; esac
case "$cmd" in *"Liste%20de%20courses.md"*|*"Liste de courses.md"*) ;; *) ok=false ;; esac
[ -n "$title" ] || ok=false
[ "${recent:-0}" -ge 1 ] || ok=false
printf '{ %s, "ok": %s }\n' "$(IFS=,; echo "${json[*]}")" "$ok" | tee "$out/result.json"
$ok && echo PASS || echo FAIL
$ok
