#!/bin/bash
f=0
for i in $(seq 1 100); do
  if target/debug/deps/lan-f3bd9ffad45b7248 devices_sync_directly_over_the_local_network > /tmp/lan-run.log 2>&1 && grep -q "1 passed" /tmp/lan-run.log; then echo "run $i ok"; else f=$((f+1)); echo "run $i FAIL"; cp /tmp/lan-run.log /tmp/lan-fail-$i.log; fi
done
echo "fails $f/100"
