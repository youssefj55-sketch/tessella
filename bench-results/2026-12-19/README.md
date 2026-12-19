# Measurements of Dec 19, 2026

Machine: the same as BENCHMARK_REPORT.md (VM, 4 vCPU Xeon, 16 GiB, no GPU, Xvfb),
**loaded at the same time by the endurance test** (another Tessella, a sync
server and continuous writes). Absolute durations are therefore higher than on an
idle machine. To separate the effect of the code from that of the machine, each series alternates or
chains the measured version and a **reference**, on the same vaults and within the
same minutes.

| Files | Measured version (`cur`) | Reference (`ref`) |
|---|---|---|
| `app-*`, `startup-1000/10000/100000`, `graph-*` | `/usr/bin/tessella` 0.2.2, installed by apt | `/tmp/tessella-0.1.2` (package 0.1.2, Dec 18) |
| `startup-prefetch-*` | build of commit `a3f01bc` (index read during WebKit startup) | `/usr/bin/tessella` 0.2.2 |

`app-100000-cur.json` stopped during the loaded measurement (selector timeout on
a loaded machine) after writing the rest; `app-100000-cur2.json` is the redone,
complete series.

Commands:

- `BENCH_XDOTOOL=1 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" node scripts/bench/app.mjs --app APP --vault /tmp/vault-N --runs 5 --idle 30 --keys 500 --out FICHIER`
- `dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" node scripts/bench/startup.mjs --app APP --ref REF --vault /tmp/vault-N --runs 10` (5 at 100,000 notes, 6 for `startup-prefetch-*`)
- `dbus-run-session -- xvfb-run -a -s "-screen 0 1600x1000x24" node ui/e2e/graph-bench.mjs /tmp/vault-N APP`
