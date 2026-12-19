# Sync: proofs of Dec 18, 2026

- `compaction-100000.json`: `tessella-bench compact` on 100,000 notes, 3 rounds in which
  20% of the notes are modified. Device A's journal: 358.9 MB (160,001 entries)
  before, 225.3 MB (100,001 entries) after; server 358.9 → 226.1 MB. Both devices
  still have the same content afterwards (`devices_agree_after: true`): the latest
  version of each file remains.
- `git-e2e-100-before-fix.txt`: 100 runs of the Git e2e test before the fix,
  99 passed. The failure (run 59, `git-e2e-before-fix-failure-run59.log`) came from the
  test's cleanup, which deleted the folders before the app had finished: the cause was in
  the test tool, not in the app.
- `git-e2e-100-after-fix.txt`: 100 consecutive runs after the test fix,
  100 passed (`git100.sh`).
- `lan-100.txt`: 100 consecutive runs of
  `devices_sync_directly_over_the_local_network`, 0 failures. The cause of the isolated failures
  was in the app: the connection to a device on the local network went through the
  system proxy. It no longer goes through it (commit `ead460c`).

The binary of these runs is not the installed .deb (Rust and e2e tests on the
build binary of the same commit).

## Dec 19, 2026: a second Git test failure, in the app this time

On the machine loaded by the endurance test, the Git e2e test failed 6 times out of 37
(on the current version and on the 0.2.2 .deb). The failure report added to the test
showed the app's message: `git: fatal: Unable to create '.git/index.lock': File
exists`. Cause in the app: the panel was re-reading the repository state (`git status`, which takes
the index lock to refresh it) while the sync was making its
commit. Fix: the state is read without a lock (`GIT_OPTIONAL_LOCKS=0`) and Tessella's Git
commands run one at a time. Test added:
`git::tests::a_state_read_during_commits_never_breaks_them` (fails without the fix,
passes with it). 100 runs after the fix: `git-e2e-100-after-lock-fix.txt`.
