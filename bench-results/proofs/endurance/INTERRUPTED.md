# Run of 2026-12-18, interrupted

Started 17:10 UTC on the installed 0.2.0 .deb (SEED 20261218, 480 min planned).
Stopped by hand after about 55 minutes, at the user's request to pause.
The run had no early-stop path then, so the final sync and the hash comparison
did not happen: this journal proves nothing about integrity. The 8-hour run
must be started again from the beginning. `endurance.mjs` now ends cleanly,
with the final comparison, when a file named STOP appears in its output folder.
