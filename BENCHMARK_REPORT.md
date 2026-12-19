# BENCHMARK_REPORT.md — Tessella measurements

This report gives Tessella's measurements, the machine that made them, the method, the
raw results and their limits. Every figure comes from a file in
[`bench-results/`](bench-results/), cited next to it. No figure is estimated.

**Obsidian was neither installed, nor launched, nor measured.** Its terms of use
exclude accessing the software to develop a competing product. Section 6 cites
public third-party figures, marked "not measured by us".

## 0. Measurements of Dec 19, 2026, with a reference in the same minutes

The machine was loaded by the endurance test throughout the series: absolute
durations are higher than when idle. Each measurement was therefore also made on a
**reference version**, in the same minutes and on the same vaults: it is
the difference from it that shows the effect of the code. Files, versions and commands:
[`bench-results/2026-12-19/`](bench-results/2026-12-19/README.md).

Measured version: 0.2.2 installed with apt. Reference: 0.1.2 (package of Dec 18).

| Measurement | 1,000 notes | 10,000 notes | 100,000 notes |
|---|---|---|---|
| Cold start, editable note (median) | 1,265 ms (ref. 1,309), 10 trials | 1,584 ms (ref. 1,633), 10 trials | 4,164 ms (ref. 5,146), 5 trials |
| Idle RAM, PSS of all processes (median, 5 trials) | 335 MiB (ref. 355) | 379 MiB (ref. 396) | 772 MiB (ref. 810) |
| RAM under load (21 tabs, one search, the graph) | 694 MiB (ref. 705) | 775 MiB (ref. 770) | 1,376 MiB (ref. 1,319) |
| Typing, key → frame that draws the character: p99 (median) | 32 ms (ref. 49), med. 9 | **34 ms (ref. 76)**, med. 10 | 44 ms (ref. 76), med. 11 |
| Graph, zooming a settled graph | — | 22.0 fps (ref. 20.0) | 7.8 fps (ref. 7.7) |
| Graph, displayed | — | 1,362 ms (ref. 1,416) | 3,648 ms (ref. 3,832) |

Typing: 500 keys sent by `xdotool` at 10 per second at the end of the vault's
10,000-line note. The 10,000-line note is the same in all three vaults.

**Targets**:

- **typing p99 < 25 ms in a 10,000-line note: not met** (34 ms), on a
  loaded machine where the reference gets 76 ms. Saving and parsing were moved
  out of the typing path (commit `7064a44`); the maximum loss after a hard stop
  has not increased (868 ms at worst, endurance test). When idle, a WebKit page that
  contains only a text area gets p99 19 ms on this machine (section 3.4); I could
  not measure Tessella idle during the endurance test.
- **cold start < 1 s at 10,000 notes: not met** (section 0.1).
- **RAM at 100,000 notes**: 1,018 MiB on Dec 18, 772 MiB now (memory returned to the
  system after opening, commit `9017af9`).

### 0.1 Where startup time goes (10,000 notes, loaded machine)

`scripts/bench/startup.mjs`: the app writes the instant of each phase when
`TESSELLA_BENCH=1`. Medians of 10 cold starts of 0.2.2 (`startup-10000.json`):

| Phase | ms | Who |
|---|---|---|
| launch → `main` (program loading) | 57 | system |
| `main` → `setup` (Tauri, GTK, window) | 130 | Tauri, GTK |
| `setup` → `page` (web process startup) | 599 | **WebKit** |
| `page` → `script` (HTML, CSS, JavaScript loaded) | 134 | WebKit, script size |
| `script` → vault request | 51 | Tessella |
| index read (cache) and disk check | 163 | Tessella |
| file watching | 16 | Tessella |
| interface, file list | 55 | Tessella |
| note editor | 108 | Tessella |
| note on screen, editable | 200 | Tessella, WebKit |

WebKit startup alone (`setup` → `page`) takes 599 ms, more than half of the
one-second budget. Two reductions made:

- Vim mode is loaded only if it is enabled (main script 1,189 → 1,069 kB,
  commit `4fe906d`);
- **the vault index is read while WebKit starts** (commit `a3f01bc`): the app
  opens, as early as `setup`, the vault that the page will request, then, on request, rereads the
  disk for what changed in the meantime. Index phase: 163 → 33 ms at 10,000 notes,
  2,038 → 1,209 ms at 100,000. Full startup alternating with 0.2.2
  (`startup-prefetch-*.json`): **3,054 ms versus 3,549 at 100,000 notes**; at 10,000,
  1,542 versus 1,503 ms, a difference within the noise of the loaded machine.

What remains at 10,000 notes, outside WebKit, is on the order of 500 ms (interface, editor,
first frame). Getting under 1 s would require removing about 400 ms more on an
idle machine (1,345 ms on Dec 17): I did not achieve it.

### 0.2 Graph: from 32 to 21 fps

Explained by measurements on the same machine
([`bench-results/proofs/graph-drop/`](bench-results/proofs/graph-drop/README.md)):
the graph code did not slow down; it is the **drawn area** that grew with the
new layout (graph area 1,060 × 866 on Dec 13, 1,288 × 932 now).
Without a GPU, Mesa's software rendering costs according to the number of pixels: frames per second
× millions of pixels ≈ 26 to 27 in all measurements. Two fixes tried and then
removed because they did not help (reduced-resolution rendering during
movement: 16.6 to 17.2 fps; opaque canvas: 18.4 to 19 fps). **Not fixed**: on
a real GPU, this per-pixel cost is very low, and `scripts/bench/user-machine.sh`
will measure it on the user's machine. The open note is filled with the accent color;
names longer than 30 characters are cut, with the full name in a tooltip.

## 1. Summary: targets of Dec 17, 2026

Measurements of Dec 17 and Dec 18, 2026 on the application **installed from the .deb**
(`/usr/bin/tessella`, commit `573d7ff`).

| Target | Result | Met? | Source |
|---|---|---|---|
| Cold start < 1 s with 10,000 notes | median 1,345 ms (1,279 to 1,464), 10 trials | **no** | `app-10000.json` |
| Idle RAM < 250 MB, all processes, 10,000 notes | median 465 MiB PSS (454 to 467), 10 trials | **no**, and unrealistic with WebKitGTK (3.3) | `app-10000.json`, `webkit-floor.jsonl` |
| Typing < 16 ms at p95 in a 10,000-line note | key → frame that draws the character: median 10 ms, **p95 18 ms** | **no**; unrealistic on this machine (3.4) | `app-10000.json`, `webkit-typing-floor.json` |
| Search < 50 ms over 100,000 notes | worst median 28.3 ms, worst maximum 31.8 ms over 18 queries | **yes** | `core-100000.json` |
| Graph at 60 fps with 10,000 nodes | 20.9 fps while zooming, 10 fps during layout, without a GPU | **no** on this machine; not measured with a GPU | `graph-10000.json` |
| Graph usable with 100,000 nodes | displayed in 3.9 s; zoom at 7.3 fps; keyboard selection in 214 ms; layout stable after 123 s | displayed and keyboard-navigable, but choppy without a GPU | `graph-100000.json` |

## 2. Machine and conditions

| | |
|---|---|
| Processor | Intel Xeon @ 2.10 GHz (2.30 GHz reported on Dec 17), 4 cores, virtual machine |
| Memory | 16 GiB |
| Disk | virtual disk (`/dev/vda`) |
| System | Ubuntu 24.04.5 LTS, kernel 6.18.44 |
| Display | Xvfb (virtual X11); **no GPU** (no `/dev/dri`): WebGL and compositing go through Mesa's software rendering |
| Web engine | WebKitGTK 2.52.6 (libwebkit2gtk-4.1) |
| Vaults | synthetic, `tessella-bench gen --seed 42`: 1,000, 10,000 and 100,000 notes (10,000 notes: 59,776 links, 37.5 MB) |

This is an unfavorable machine for anything that draws. It is also shared: on
Dec 18, the same search binary from commit `de8c28c` (the one in the Dec 14 report)
gave a worst median of 29.2 ms instead of 15.1 ms on Dec 14
(`bench-results/cold-cache-2026-12-18/core-100000-commit-de8c28c-same-day.json`): the
machine was about twice as slow that day. Measurements on a real Ubuntu
machine with a GPU remain to be done.

## 3. Whole application, 10,000 notes

Method: `scripts/bench/app.mjs --app /usr/bin/tessella --vault /tmp/vault-10000
--runs 10 --idle 60`. Each series starts from fresh configuration, cache and
data folders (XDG variables). Each launch receives the vault's first note as an
argument. The application writes the instant when the note is on screen and editable (two
frames after the editor is created) when `TESSELLA_BENCH=1`.

- **Cold start**: `sync; echo 3 > /proc/sys/vm/drop_caches` before each
  launch; index already on disk.
- **Idle RAM**: sum of the PSS (`/proc/<pid>/smaps_rollup`) of all processes
  (Tessella and the WebKit processes), 60 s after opening, at each cold launch.
- **Typing**: 1,000 keys sent by WebDriver at 10 per second, at the end of a
  10,000-line note.

### 3.1 Results

| Measurement | Median | Min to max | p95 | Trials |
|---|---|---|---|---|
| First opening (index built) | 2,622 ms | | | 1 |
| Warm start | 1,243 ms | 1,201 to 1,406 | 1,406 | 10 |
| Cold start | 1,345 ms | 1,279 to 1,464 | 1,464 | 10 |
| Idle RAM (PSS, all processes, 60 s) | 465.2 MiB | 453.6 to 466.5 | | 10 |
| RAM under load (21 tabs, one search, the graph) | 851 MiB | | | 1 |
| Typing, key → frame that draws the character | 10 ms | 6 to 66 | 18 (p99 52) | 1,000 |
| Typing, key → next frame (upper bound) | 25 ms | 17 to 102 | 34 (p99 69) | 1,000 |
| Scrolling, interval between frames | 17 ms | 10 to 24 | 20 | 300 |

Raw values, cold start (ms): 1,464, 1,333, 1,336, 1,280, 1,363, 1,324,
1,279, 1,384, 1,385, 1,353. Idle RAM (MiB): 464.85, 465.75, 465.4, 455.62, 461.52,
464.99, 453.6, 466.05, 466, 466.52. The 1,000 typing latencies are in
`app-10000.json` (`typingRaw`).

### 3.2 Where the memory goes

| Process (idle PSS, 10,000 notes) | MiB |
|---|---|
| `tessella` (Rust: index, search, files) | 128.5 |
| WebKit web process (interface, JavaScript) | 316.4 |
| WebKit network process | 20.0 |

### 3.3 RAM: the WebKitGTK floor

`scripts/bench/webkit_floor.py --idle 60` opens a GTK window with a single web view
that displays a one-line page, nothing else, and measures the PSS of all its processes
60 s later. 5 cold launches (`webkit-floor.jsonl`):

| | Median (5 trials) |
|---|---|
| WebKit web process | 184.5 MiB |
| WebKit network process | 20.1 MiB |
| Host (Python and GTK) | 97.6 MiB |
| **Total** | **295.7 MiB** |
| First frame of the page | 296 to 340 ms |

The two WebKit processes alone cost 204 to 205 MiB for an empty page. With
a native host lighter than Python, only about 45 MiB would remain, under 250 MB, for
the whole interface, its data and the index of 10,000 notes. Tessella uses 260
(128 for the Rust process, 132 above the floor in the web process).
**The 250 MB target is not achievable with a WebKitGTK interface**; it
would require a native interface (GTK or other), which would be a rewrite.

### 3.4 Typing: the frame clock floor

The "key → frame that draws the character" measurement waits for the next frame. At
60 fps, a key arrives at any point within a 16.7 ms interval: even
with no work at all, this wait is spread between 0 and 16.7 ms, and its p95 is already
close to 16 ms.

`scripts/bench/webkit_typing_floor.py --keys 1000` measures the same thing in a page
that contains only an empty `<textarea>`, on the same machine (1,000 keys sent by
`xdotool` at 10 per second, `webkit-typing-floor.json`): **median 10 ms, p95 17 ms,
p99 19 ms**. Tessella, in a 10,000-line note, gets median 10 ms and p95 18 ms:
1 ms above an empty text area. **The "p95 < 16 ms" target is not
achievable on this machine**, even by an empty page. Tessella's p99 (52 ms)
however stays well above that of the empty page (19 ms): a few keys out of a hundred
land on longer work (saving, parsing), which needs to be reduced.

### 3.5 Startup

The WebKitGTK floor (window and first frame of an empty page) is 296 to
340 ms. Tessella opens an editable note in 1,345 ms cold: about 1 s is added to the
floor (loading the interface, reading the index, opening the note).
The 1 s target **is not met**, but these measurements do not prove that it is
impossible.

### 3.6 Other sizes (earlier measurements)

Measured on Dec 14 (commit `9a0e00f`, development binary), not redone on the
.deb.

| Measurement | 1,000 notes | 100,000 notes |
|---|---|---|
| Cold start, median | 1,446 ms | 4,490 ms |
| Idle RAM | 414.3 MiB | 1,018.5 MiB |
| Typing, key → frame that draws the character | 11 ms (p95 18) | 10 ms (p95 17) |

## 4. Search (core, without interface)

Method: `tessella-bench all <coffre> --runs 10`, 18 queries, each run 10 times,
after a first pass that loaded the vault into the system cache. Raw
results: `core-1000.json`, `core-10000.json`, `core-100000.json` (on Dec 18). The same
series with an empty system cache is in `cold-cache-2026-12-18/`.

| Measurement | 1,000 notes | 10,000 notes | 100,000 notes |
|---|---|---|---|
| Full indexing | 132 ms | 876 ms | 11,765 ms |
| Process memory after indexing (RSS) | 46 MB | 113 MB | 403 MB |
| Search, worst median (18 queries) | 1.77 ms | 2.50 ms | **28.28 ms** |
| Search, worst maximum | 3.30 ms | 7.99 ms | **31.82 ms** |
| Quick switcher, worst median | 0.17 ms | 1.20 ms | 7.33 ms |
| TQL queries, worst median | 0.95 ms | 13.79 ms | 175.98 ms |

Detail over 100,000 notes (median and maximum over 10 trials):

| Query | Results | Median | Maximum |
|---|---|---|---|
| `zxqrareone` | 1 | 6.62 ms | 10.76 ms |
| `zxqrareten` | 10 | 6.23 ms | 7.16 ms |
| `zxqrarehundred` | 100 | 7.58 ms | 24.54 ms |
| `kalo` | 73,258 | 17.16 ms | 24.17 ms |
| `ka` | 100,000 | 28.28 ms | 31.82 ms |
| `"rare marker"` | 100 | 12.92 ms | 13.81 ms |
| `tag:#t3` | 12,124 | 2.74 ms | 3.98 ms |
| `tag:area` | 66,920 | 13.65 ms | 15.89 ms |
| `[status:done]` | 24,794 | 2.62 ms | 3.75 ms |
| `[score:<10]` | 10,015 | 1.84 ms | 2.44 ms |
| `file:000123` | 1 | 7.82 ms | 8.96 ms |
| `path:d1/d2` | 2,000 | 5.08 ms | 6.10 ms |
| `zxqrarehundred OR zxqrareten` | 100 | 8.06 ms | 10.31 ms |
| `kalo -mine` | 29,681 | 16.68 ms | 17.18 ms |
| `task-todo:kalo` | 3,708 | 12.28 ms | 14.07 ms |
| `line:(rare marker)` | 100 | 3.42 ms | 4.22 ms |
| `/zxqrare(one|ten)/` | 10 | 18.22 ms | 20.80 ms |
| `section:(zxqrareten marker)` | 10 | 1.74 ms | 2.22 ms |

These times are about twice those of Dec 14 (worst median 15.1 ms). The old code
(commit `de8c28c`), rerun the same day on the same machine, gives 29.2 ms: the difference
comes from the machine, not the code (section 2). The 50 ms target is met in both
cases.

TQL queries that sort or group the whole vault take up to 176 ms at
100,000 notes; no target applies to them.

## 5. Other measurements

### 5.1 Graph

`ui/e2e/graph-bench.mjs <coffre> /usr/bin/tessella`, Dec 18, 2026, 1600×1000 window,
software rendering (WebKit reports "Apple GPU" as the WebGL renderer name; the actual rendering
is Mesa's).

| Vault | Graph displayed | During layout | Layout stable after | Zoom on stable graph | Keyboard selection |
|---|---|---|---|---|---|
| 10,000 notes (59,197 links) | 1.5 s | 10.0 fps, frame 64 ms | 7.5 s | 20.9 fps, frame 15 ms (p95 47 ms) | 135 ms |
| 100,000 notes (596,746 links) | 3.9 s | 4.7 fps, frame 143 ms | 123 s | 7.3 fps, frame 74 ms (p95 502 ms) | 214 ms |

On Dec 13, on the same machine on a faster day, zooming at 10,000 nodes gave
32 fps (frame 12 ms). Since then, the lines have more contrast (list of Dec 17); these
measurements do not separate the effect of that change from that of the machine. Almost all
of a frame's time is spent in WebGL, hence in software rendering: **the 60 fps
target is not met on this machine without a GPU, and has not been measured with a
GPU**.

### 5.2 Encrypted sync

`tessella-sync` (bench of Dec 13 and 14, 2026), two devices and a server on the same
machine, end-to-end encryption included.

| Vault | First upload | First download | Change → other device (median) | Cycle with no change |
|---|---|---|---|---|
| 1,000 notes | 123 ms | 1.0 s | 59 ms | 5.9 ms |
| 10,000 notes | 1.5 s | 11.9 s | 85 ms | 40 ms |
| 100,000 notes | 11.8 s | 62.7 s | 620 ms | 312 ms |

### 5.3 Static site publishing

| Vault | Export (median) | Site size |
|---|---|---|
| 1,000 notes | 125 ms | 13 MB |
| 10,000 notes | 1.7 s | 131 MB |
| 100,000 notes | 25.5 s (1 trial) | 1.08 GB |

## 6. Obsidian: public figures, not measured by us

These figures come from third parties, on other machines, with other vaults, other
versions and often extensions. They are not directly comparable with ours. They
are given to place the orders of magnitude, nothing more.

| Source (not measured by us) | Context | Startup | Memory |
|---|---|---|---|
| forum.obsidian.md/t/performance-on-large-vaults/114864 | Obsidian 1.12.7, Windows 11, 999 files, 9 extensions | 2,016 ms one day, 10,317 ms another | not given |
| mike.bailey.net.au/notes/software/obsidian/performance/ | Obsidian 1.8.0, Fedora 40, 54,199 files | 15,483 ms without extensions, 20,909 ms with 19 | not given |
| note.com/biomatter/n/n1bd56290a730 (Jul 31, 2026) | Mac, about 104,000 files | 8.7 s without extensions, 27.1 s with | JavaScript heap of 2.6 to 3.3 GB |
| forum.obsidian.md/t/reducing-the-memory-footprint-of-obsidian/102332 (June 2025) | 20,000 notes and 50,000 images | not given | often 6 GB, up to 10 GB |

What can honestly be said: these figures are not comparable with ours.
No "faster" or "lighter" comparison is made in this repository or in the
README.

## 7. What is not met or not verified

- **Cold start at 10,000 notes**: 1.35 s instead of under 1 s.
- **Idle RAM**: 465 MiB instead of under 250 MB; WebKitGTK alone takes
  205 for an empty page (3.3).
- **Typing**: p95 18 ms instead of under 16 ms; an empty page gets 17 ms on this
  machine (3.4); p99 at 52 ms, to be reduced.
- **Graph**: 21 fps at 10,000 nodes and 7 fps at 100,000 without a GPU; not measured with a
  GPU; layout stable after 2 minutes at 100,000 nodes.
- **Graph without WebKit compositing** (`WEBKIT_DISABLE_COMPOSITING_MODE=1`): incorrect drawing.
- **Other sizes** (1,000 and 100,000 notes): measured on the development binary
  on Dec 14, not redone on the .deb.
- **arm64**: no performance measurement; the arm64 packages are only tested under
  emulation.

## 8. Reproduce

```
cargo build --release -p tessella-bench
for n in 1000 10000 100000; do
  target/release/tessella-bench gen --notes $n --seed 42 --out /tmp/vault-$n
  target/release/tessella-bench all /tmp/vault-$n --runs 10 > bench-results/core-$n.json
done
(cd crates/tessella-app && cargo tauri build --no-bundle)
sudo apt install ./target/deb/tessella_0.1.0_amd64.deb
# en root pour le démarrage à froid
dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
  node scripts/bench/app.mjs --app /usr/bin/tessella --vault /tmp/vault-10000 \
  --runs 10 --idle 60 --out bench-results/app-10000.json
for i in 1 2 3 4 5; do
  dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
    /usr/bin/python3.12 scripts/bench/webkit_floor.py --idle 60
done > bench-results/webkit-floor.jsonl
dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
  /usr/bin/python3.12 -W ignore scripts/bench/webkit_typing_floor.py --keys 1000 \
  > bench-results/webkit-typing-floor.json
for n in 10000 100000; do
  dbus-run-session -- xvfb-run -a -s "-screen 0 1600x1000x24" \
    node ui/e2e/graph-bench.mjs /tmp/vault-$n /usr/bin/tessella
done
```
