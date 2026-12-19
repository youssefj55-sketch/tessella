# ADR 0015: global and local graph in WebGL2

Status: accepted.

## Context

The graph is one of the most cited views, and one of the most criticized for its slowness
on large vaults (PAIN_POINTS: graph unreadable and choppy beyond a few
thousand notes). FEATURES goals (F25–F27): 60 frames per second with
10,000 nodes, usable at 100,000, filters with the search syntax, color
groups, local graph with adjustable depth, keyboard navigation and screen reader.

Constraints: no heavy rendering dependency (Tauri's WebView on Ubuntu is
WebKitGTK, which provides WebGL2); the main thread must stay free for the editor;
clean room (ADR 0002): the layout and rendering are designed here.

## Decision

- **Data in the Rust core** (`graph.rs`). The index already provides resolved links;
  `graph::build` produces parallel arrays (identifiers, types, groups, distance
  to the center) and a flat list of edges. Filter and groups use the search
  parser: a single syntax across the whole application. The local graph is a
  breadth-first traversal with directions and depth. The command runs off the
  interface thread.
- **Layout in a Web Worker** (`layout.ts`, `layout.worker.ts`): force
  simulation with springs on links, gravity toward the center, and Barnes–Hut
  repulsion (quadtree in reused typed arrays, no allocation per
  step). It is deterministic (golden-spiral seeds, overlapping points separated
  by a fixed generator). The worker sends positions by transferring the buffer,
  without copying. Without a worker, the same loop runs in 6 ms slices on the main
  thread.
- **Instanced WebGL2 rendering** (`render.ts`): one quad per node drawn as a disk by the
  fragment shader (ring for the selection), links as `GL_LINES` indexed in `u32`, a
  second index buffer for highlighted links. Canvas 2D fallback if WebGL2 is missing.
  Names are drawn on an overlaid 2D canvas, with a collision grid that
  avoids overlaps and shows only the important nodes when zoomed out.
- **Drawing on demand**: no animation loop when nothing moves; a frame is
  requested when positions, the camera, the selection or the size change.
- **Accessibility**: the canvas is a named `application` with the number of nodes and
  links; the arrow keys go from one linked node to another (direction cone), Enter opens,
  each move is announced in a live region (name, type, number of links and
  neighbors).
- **Per-vault settings** (`vaults/<id>.json`, never in the vault, ADR 0008): filter,
  options, groups, forces, node size, name threshold, local graph depth.

## Consequences

- Measurements (bench-results/graph-*.json, `ui/e2e/graph-bench.mjs`) are taken in
  the real application; under Xvfb the GPU is Mesa's software rasterizer, so the
  frames per second there are a minimum.
- WebDriver test scripts run in a different JavaScript world from the page:
  the graph answers a probe through a DOM attribute and event (`tessella-probe`), which
  exposes only statistics.
- No 3D rendering or GPU physics: O(n log n) Barnes–Hut repulsion in a
  worker is enough for the goals; moving to a compute shader remains possible later.

## Addendum: link rendering (decided after measurement)

The first measurements on the software rasterizer showed that links took up
most of a frame (about 33 ms for 60,000 lines), followed by hardware
antialiasing (MSAA). Decisions:

- **No MSAA** (`antialias: false`): the edge of the nodes is smoothed in the shader.
- **Link layer**: links are drawn into a texture.
  - A "fixed" layer at full resolution, with a margin around the view (less than
    9 Mpx), is reused as long as only the camera moves and the zoom stays between
    half and double the zoom it was drawn at. It is placed by a textured quad.
  - A "coarse" layer, at 0.5 or 0.35 of the resolution, is used only when
    nodes move.
  - An exact frame is redrawn 120 ms after movement stops, or as soon as the
    layout settles.
  - Highlighted links (neighbors of the selection) are always drawn sharp.
- **Adaptive resolution**: the level drops when the average interval between frames
  exceeds 22 ms for 6 frames (2 beyond 80 ms); it returns to level 0 with each
  new graph.
- **Link sample**: links are shuffled once, deterministically.
  At the lowest level, during movement, only the first 60,000 are drawn,
  which gives a uniform sample. The exact frame draws them all.

Measurements (software rendering, no GPU, details in PROGRESS.md, M6):

- 10,000 nodes: zoom at 32–35 fps, 12 ms frame.
- 100,000 nodes: zoom at 11.6 fps.

The 60 fps goal is not demonstrated until a measurement on a real GPU is available.
