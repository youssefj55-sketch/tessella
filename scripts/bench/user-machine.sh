#!/usr/bin/env bash
# Measures the installed Tessella on this computer and writes everything to
# one JSON file: the session (Wayland or X11), the GPU and the versions, then
# start-up time, memory, typing and the graph's frame rate at 10,000 notes.
#
#   bash scripts/bench/user-machine.sh [result.json]
#
# - Uses the app installed by the .deb (/usr/bin/tessella, or $TESSELLA).
# - Creates its own test vault and settings in a new folder under /tmp, and
#   deletes them at the end: your notes and your settings are never opened.
# - Makes no network connection (the app starts with empty settings, so sync
#   is off).
# - Takes about 5 minutes. Leave the computer alone meanwhile: the app's
#   window opens and closes several times.
set -euo pipefail

APP=${TESSELLA:-/usr/bin/tessella}
OUT=${1:-"$PWD/tessella-mesures-$(date +%Y%m%d-%H%M%S).json"}
NOTES=${NOTES:-10000}
LINES=${LINES:-10000}
STARTS=${STARTS:-5}

[ -x "$APP" ] || { echo "Tessella not found at $APP (install the .deb, or set TESSELLA=/path/to/tessella)" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 is needed" >&2; exit 1; }
[ -n "${WAYLAND_DISPLAY:-}${DISPLAY:-}" ] || { echo "run this from a graphical session (no WAYLAND_DISPLAY or DISPLAY)" >&2; exit 1; }

WORK=$(mktemp -d /tmp/tessella-bench-XXXXXX)
APP_PID=""
cleanup() {
  if [ -n "$APP_PID" ]; then kill "$APP_PID" 2>/dev/null || true; wait "$APP_PID" 2>/dev/null || true; fi
  rm -rf -- "$WORK"
}
trap cleanup EXIT
VAULT="$WORK/vault"
mkdir -p "$WORK/config/tessella" "$WORK/cache" "$WORK/data" "$WORK/logs"
export XDG_CONFIG_HOME="$WORK/config" XDG_CACHE_HOME="$WORK/cache" XDG_DATA_HOME="$WORK/data"

echo "1/4 test vault: $NOTES notes and one note of $LINES lines in $VAULT"
python3 - "$VAULT" "$NOTES" "$LINES" <<'PY'
import json, os, random, sys
root, n, lines = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
rng = random.Random(20261218)
os.makedirs(os.path.join(root, ".tessella"), exist_ok=True)
syll = ["ka", "lo", "mi", "ra", "te", "su", "no", "vi", "pa", "de", "zu", "fe", "ri", "go", "la", "be"]
vocab = ["".join(rng.choice(syll) for _ in range(rng.randint(1, 4))) for _ in range(5000)]
def word():  # frequent words come up more often, as in real text
    return vocab[min(len(vocab) - 1, int(rng.paretovariate(1.1)) - 1)]
def sentence(k):
    return " ".join(word() for _ in range(k)).capitalize() + "."
def path(i):
    return f"Dossier {i % 50:02d}/Note {i}.md", f"Note {i}"
links = 0
for i in range(n):
    rel, title = path(i)
    s = ["---", f"created: 2026-{rng.randint(1, 12):02d}-{rng.randint(1, 28):02d}", f"status: {rng.choice(['todo', 'doing', 'done', 'draft'])}", f"tags: [t{rng.randrange(40)}]", "---", f"# {title}", ""]
    for h in range(rng.randint(2, 5)):
        s += [f"## {word()} {h}", ""]
        for _ in range(rng.randint(2, 8)):
            p = sentence(rng.randint(8, 30))
            if rng.random() < 0.35:
                p += f" See [[Note {min(n - 1, int(n * rng.random() ** 3))}]]."
                links += 1
            s += [p, ""]
    full = os.path.join(root, rel)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w") as f:
        f.write("\n".join(s))
with open(os.path.join(root, "Accueil.md"), "w") as f:
    f.write("# Accueil\n\nLa note ouverte au démarrage.\n")
with open(os.path.join(root, "Longue note.md"), "w") as f:
    # Same shape as the long note of scripts/bench/app.mjs: a heading every
    # 25 lines, a link on each line.
    f.write("\n".join(f"## Section {i // 25}" if i % 25 == 0 else f"Ligne {i} : {sentence(10)} [[Note {i % n}]]." for i in range(lines)) + "\n")
json.dump({"notes": n, "longNoteLines": lines, "links": links}, open(os.path.join(os.path.dirname(root), "vault.json"), "w"))
PY

now_ms() { date +%s%3N; }
# Starts the app on $1 with extra environment $2..., logs to $WORK/logs/$RUN_NAME.
start_app() {
  local file=$1; shift
  env TESSELLA_BENCH=1 "$@" "$APP" "$file" >"$WORK/logs/$RUN_NAME.out" 2>"$WORK/logs/$RUN_NAME.err" &
  APP_PID=$!
}
stop_app() {
  kill "$APP_PID" 2>/dev/null || true
  wait "$APP_PID" 2>/dev/null || true
  APP_PID=""
  sleep 2
}
# Waits up to $2 seconds for a line starting with $1 in the app's output.
wait_line() {
  local end=$(( $(date +%s) + $2 ))
  while [ "$(date +%s)" -lt "$end" ]; do
    if grep -q "^$1 " "$WORK/logs/$RUN_NAME.out" 2>/dev/null; then grep -m1 "^$1 " "$WORK/logs/$RUN_NAME.out"; return 0; fi
    kill -0 "$APP_PID" 2>/dev/null || return 1
    sleep 0.05
  done
  return 1
}
# PSS of the app and every process it started (WebKit's included), as JSON.
pss_json() {
  python3 - "$1" <<'PY'
import json, os, sys
root = int(sys.argv[1])
kids = {}
for d in os.listdir("/proc"):
    if d.isdigit():
        try:
            ppid = int(open(f"/proc/{d}/stat").read().rsplit(")", 1)[1].split()[1])
            kids.setdefault(ppid, []).append(int(d))
        except OSError:
            pass
todo, procs, kb = [root], [], 0
while todo:
    p = todo.pop()
    todo += kids.get(p, [])
    try:
        for line in open(f"/proc/{p}/smaps_rollup"):
            if line.startswith("Pss:"):
                k = int(line.split()[1]); kb += k
                procs.append({"name": open(f"/proc/{p}/comm").read().strip(), "pssMiB": round(k / 1024, 1)})
                break
    except OSError:
        pass
print(json.dumps({"mib": round(kb / 1024, 1), "processes": procs}))
PY
}

echo "2/4 start-up, $STARTS times"
: >"$WORK/starts.txt"
for i in $(seq 1 "$STARTS"); do
  RUN_NAME="start$i"
  t0=$(now_ms)
  start_app "$VAULT/Accueil.md"
  if line=$(wait_line tessella-bench 120); then
    echo $(( ${line##* } - t0 )) >>"$WORK/starts.txt"
    echo "   start $i: $(( ${line##* } - t0 )) ms"
  else
    echo "   start $i: no answer within 120 s" >&2
    echo "null" >>"$WORK/starts.txt"
  fi
  stop_app
done

echo "3/4 memory, typing in the $LINES-line note, graph of $NOTES notes"
RUN_NAME="run"
start_app "$VAULT/Longue note.md" TESSELLA_BENCH_RUN=user
wait_line tessella-bench 120 >/dev/null || echo "   the long note did not open within 120 s" >&2
sleep 10
pss_json "$APP_PID" >"$WORK/pss-rest.json"
if ! wait_line tessella-bench-report 900 >/dev/null; then echo "   the app's own measurements did not finish within 15 min" >&2; fi
sleep 5
pss_json "$APP_PID" >"$WORK/pss-graph.json"
grep -m1 "^tessella-bench-report " "$WORK/logs/run.out" | cut -d' ' -f2- >"$WORK/report.json" || true
stop_app

echo "4/4 writing $OUT"
{
  echo "session=${XDG_SESSION_TYPE:-}"
  echo "desktop=${XDG_CURRENT_DESKTOP:-}"
  echo "wayland_display=${WAYLAND_DISPLAY:-}"
  echo "x_display=${DISPLAY:-}"
  echo "gdk_backend=${GDK_BACKEND:-}"
  echo "os=$( . /etc/os-release && echo "$PRETTY_NAME")"
  echo "kernel=$(uname -r)"
  echo "cpu=$(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2- | sed 's/^ *//')"
  echo "cpus=$(nproc)"
  echo "mem_kib=$(awk '/MemTotal/ {print $2}' /proc/meminfo)"
  echo "power_profile=$(powerprofilesctl get 2>/dev/null || true)"
  echo "on_ac=$(cat /sys/class/power_supply/A*/online 2>/dev/null | head -1 || true)"
  echo "gnome_shell=$(gnome-shell --version 2>/dev/null || true)"
  echo "text_scaling=$(gsettings get org.gnome.desktop.interface text-scaling-factor 2>/dev/null || true)"
  for pkg in tessella libwebkit2gtk-4.1-0 libgtk-3-0t64 libgtk-3-0 libgl1-mesa-dri mesa-vulkan-drivers; do
    v=$(dpkg-query -W -f='${Version}\n' "$pkg" 2>/dev/null | head -1 || true)
    [ -n "$v" ] && echo "pkg_$pkg=$v"
  done
  echo "opengl=$(glxinfo -B 2>/dev/null | grep -m1 'OpenGL renderer' | cut -d: -f2- | sed 's/^ *//' || true)"
  echo "nvidia=$(nvidia-smi --query-gpu=name,driver_version --format=csv,noheader 2>/dev/null | head -1 || true)"
  lspci -nn 2>/dev/null | grep -E 'VGA|3D|Display' | sed 's/^/gpu=/' || true
} >"$WORK/system.txt"

python3 - "$WORK" "$OUT" <<'PY'
import json, sys, datetime
work, out = sys.argv[1], sys.argv[2]
def load(name, default=None):
    try:
        return json.load(open(f"{work}/{name}"))
    except (OSError, ValueError):
        return default
system, gpus = {}, []
for line in open(f"{work}/system.txt"):
    k, _, v = line.rstrip("\n").partition("=")
    if k == "gpu":
        gpus.append(v)
    elif v:
        system[k] = v
system["gpus"] = gpus
starts = [None if l.strip() == "null" else int(l) for l in open(f"{work}/starts.txt") if l.strip()]
ok = sorted(x for x in starts if x is not None)
result = {
    "tool": "scripts/bench/user-machine.sh 1",
    "date": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
    "system": system,
    "vault": load("vault.json"),
    "startupMs": {
        "runs": starts,
        "first": starts[0] if starts else None,
        "medianOfOthers": (lambda r: r[len(r) // 2] if r else None)(sorted(x for x in starts[1:] if x is not None)),
        "method": "launch to the first note on screen and editable (two frames after its editor exists); the first run builds the index, the others reuse it; files are in the system's cache after the first run",
    },
    "memory": {
        "atRest": load("pss-rest.json"),
        "afterTypingAndGraph": load("pss-graph.json"),
        "method": "PSS of the app and the processes it started, 10 s after the long note opened, then 5 s after the graph measurements",
    },
    "inApp": load("report.json"),
}
json.dump(result, open(out, "w"), indent=2, ensure_ascii=False)
t = (result["inApp"] or {}).get("typing", {}).get("ms", {})
g = (result["inApp"] or {}).get("graph", {})
print(f"start-up: {starts} ms; typing p99: {t.get('p99')} ms; graph: {(g.get('moving') or {}).get('fps')} fps moving, {(g.get('camera') or {}).get('fps')} fps zooming; memory at rest: {(result['memory']['atRest'] or {}).get('mib')} MiB")
PY
echo "done: $OUT"
