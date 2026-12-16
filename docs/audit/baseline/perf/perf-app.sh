#!/bin/bash
cd /home/user/tessella
for n in 1000 10000 100000; do
  timeout 3600 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" node scripts/bench/app.mjs --vault /tmp/vault-$n --app /usr/bin/tessella --runs 10 --out /home/user/audit/baseline/perf/app-$n.json >> /home/user/audit/logs/perf-app.log 2>&1
  echo "app $n done $? $(date +%T)" >> /home/user/audit/logs/perf-app.log
done
echo ALLDONE >> /home/user/audit/logs/perf-app.log
