#!/bin/sh
# Shows why GTK sometimes could not open the test display: Xvfb resets when
# its last client leaves, and refuses a client that connects at that moment.
#   xvfb-run -a ui/e2e/xreset-probe.sh                 (refusals)
#   xvfb-run -a -s "-noreset" ui/e2e/xreset-probe.sh   (none)
# Three loops connect to the X server and leave at the same time, so one often
# arrives just as the other, the last client, leaves; counts refused connections.
probe() { f=0; for i in $(seq 1 1000); do xdotool getmouselocation >/dev/null 2>&1 || f=$((f+1)); done; echo "loop $1 refused: $f / 1000"; }
probe A & probe B & probe C & wait
