#!/bin/bash
# A new launch while another Tessella owns the single-instance name but quits
# before taking the files (fakeinstance.py). The new launch must open its note
# itself. Run inside dbus-run-session and xvfb-run:
#   dbus-run-session -- xvfb-run -a ui/e2e/handoff.sh <app> <note> [runs]
app=$1 note=$2 runs=${3:-10}
here=$(dirname "$0")
ok=0
# One X client stays connected all along, as on a desktop: see holdDisplay()
# in harness.mjs and xreset-probe.sh.
xdotool search --sync --name "tessella-display-keeper-$$" > /dev/null 2>&1 &
keeper=$!
trap 'kill $keeper 2>/dev/null' EXIT
for i in $(seq 1 "$runs"); do
  out=$(mktemp) log=$(mktemp)
  "$here/fakeinstance.py" > "$out" &
  fake=$!
  for _ in $(seq 100); do grep -q ready "$out" && break; sleep 0.05; done
  TESSELLA_BENCH=1 "$app" "$note" > "$log" 2>&1 &
  pid=$!
  res=blocked
  for _ in $(seq 300); do
    if grep -q "tessella-bench editable" "$log"; then res=opened; break; fi
    if ! kill -0 "$pid" 2>/dev/null && ! pgrep -f "^$app $note" > /dev/null; then res=exited; break; fi
    sleep 0.1
  done
  called=$(grep -c called "$out")
  echo "run $i: $res (handoff attempted: $called)$(grep -m1 -o 'panicked.*' "$log" | sed 's/^/ /')"
  [ "$res" = opened ] && ok=$((ok + 1))
  pkill -KILL -f "^$app $note" 2>/dev/null
  kill "$fake" 2>/dev/null
  wait "$fake" "$pid" 2>/dev/null
  rm -f "$out" "$log"
done
echo "$ok/$runs opened"
