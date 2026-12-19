# Endurance run of Dec 19, 2026: 5 h 57 min, not 8 h

Package `tessella_0.2.2_amd64.deb` installed by apt. `ui/e2e/endurance.mjs`, seed
20261219, `DURATION_MIN=480`, `CHECK_MIN=60`. Start 13:09 UTC.

**Duration actually reached: 356.7 min (5 h 57 min).** At about 19:06 UTC, the test
machine itself restarted (cloud environment): all processes were
killed at once, the test included, before its 8 hours and before its final check. This
was not a decision of the user nor a requested stop.

Full checkpoints (sync until both devices are equal, then comparison of
each line with the journal by hash):

| Checkpoint | Minutes | Hard kills (SIGKILL) | Lines | Lost | Damaged | Differing notes | Leftover files |
|---|---|---|---|---|---|---|---|
| 1 | 60 | 7 | 1,546 | 0 | 0 | 0 | 0 |
| 2 | 121 | 15 | 3,098 | 0 | 0 | 0 | 0 |
| 3 | 181 | 22 | 4,526 | 0 | 0 | 0 | 0 |
| 4 | 241 | 31 | 5,899 | 0 | 0 | 0 | 0 |
| 5 | 301 | 41 | 7,317 | 0 | 0 | 0 | 0 |

"Lost" does not count lines typed less than one second before a SIGKILL
(target: loss ≤ 1 s): 4 at checkpoint 5 (2 lines, each counted on both
devices), typed 266 and 226 ms before the kill.

After the machine restart (one more hard kill, of everything at once, at
356.7 min): sync server restarted on its data, each device synced
with `tessella sync now`, then each line of the journal looked up in both vaults
(`postmortem.json`): 8,513 lines, 47 SIGKILLs, **the only 2 missing lines are
the 2 typed less than one second before a SIGKILL**, 0 damaged lines, 77 notes
identical on both devices (SHA-256 hashes in `postmortem.json`), no
temporary file left.

Files: `checkpoints/NN.json` (full checkpoint with hashes), `checkpoints.jsonl`,
`journal.jsonl.gz` (each action and each line with its hash), `run.log`.
