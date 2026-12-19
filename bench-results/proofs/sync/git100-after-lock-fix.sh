#!/bin/bash
cd /home/user/tessella/ui
pass=0; fail=0
for i in $(seq 1 100); do
  if E2E_ONLY='^git:' timeout 300 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" node e2e/run.mjs /tmp/tessella-gitfix > /tmp/git100e-run.log 2>&1 && grep -q "2/2 end-to-end tests passed" /tmp/git100e-run.log; then pass=$((pass+1)); else fail=$((fail+1)); cp /tmp/git100e-run.log /tmp/git100e-fail-$i.log; fi
  echo "run $i pass $pass fail $fail" >> /tmp/git100e.out
done
echo DONE >> /tmp/git100e.out
