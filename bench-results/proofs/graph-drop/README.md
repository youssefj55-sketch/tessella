# Graph frame rate: 32 → 21 frames per second, explained

`ui/e2e/graph-bench.mjs /tmp/vault-10000 <binary>`, 10 000 notes, 59 197 links,
window 1600 × 1000, Mesa software rendering (no GPU), 19 Dec. 2026, on the same
machine and in alternation, while the 8-hour endurance run loaded it (so the
figures are lower than on a quiet machine; only the comparisons count).
Measure: zoom on the settled graph, 5 s ("camera" in the JSON files).

| Binary | Commit | Graph canvas (CSS px) | Frames per second | Draw (p50) |
|---|---|---|---|---|
| 13 Dec. (the 32 fps report) | 35f611d | 1060 × 866 (0.92 Mpx) | 29.9, 32.1, 29.6 | 12-13 ms |
| 16 Dec. (before "stronger lines") | 5439926 | — | 21.0, 21.8 | 15 ms |
| now | 4fe906d + this tree | 1288 × 932 (1.20 Mpx) | 20.3, 22.4, 22.0, 22.6, 24.9 | 13-16 ms |
| now, side bars hidden by a style rule | same | 1584 × 1000 (1.58 Mpx) | 16.2 | 19 ms |

Frames per second × canvas megapixels stays close to 26-27 in every case:
without a GPU the cost of a frame follows the canvas's pixels (drawing, then
copying it to the screen). The 13 Dec. graph was drawn in a smaller pane; the
redesign of 15-16 Dec. made the page wider. Neither the stronger lines nor the
graph code changed the rate (5439926 and now: same figures).

Tried, and taken out because they were slower here:
- a lower resolution for the whole picture while it moves (0.75 then 0.5):
  16.6-17.2 fps, because the cached image of the links no longer matches;
- an opaque WebGL canvas painted with the page's colour: 18.4-19.0 fps.
- With every shadow, radius and filter of the page removed by a style rule:
  26.6 fps once, 24.0 with radii alone, 19.6 with shadows alone: within the
  noise of this loaded machine, so not acted on.

Not measured: a real GPU, where drawing and copying are
done by the graphics card; `scripts/bench/user-machine.sh` measures it.
