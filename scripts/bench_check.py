#!/usr/bin/env python3
"""Performance regression check for CI.

Generates the 10 000-note vault from the fixed seed, runs the core benchmark
and compares it with bench-results/core-10000.json (measured on the reference
machine described in PROGRESS.md). It fails when

  * indexing or any query is more than FACTOR times slower than the baseline
    (CI runners differ from the reference machine, hence a wide margin), or
  * a query breaks the absolute budget of the product goals (50 ms), or
  * a query returns a different number of results (a correctness change).

Usage: scripts/bench_check.py [--factor 2.5] [--notes 10000] [--bin target/release/tessella-bench]
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUDGET_MS = 50.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--factor", type=float, default=2.5)
    ap.add_argument("--notes", type=int, default=10000)
    ap.add_argument("--bin", default=os.path.join(ROOT, "target", "release", "tessella-bench"))
    a = ap.parse_args()
    base = json.load(open(os.path.join(ROOT, "bench-results", f"core-{a.notes}.json")))
    with tempfile.TemporaryDirectory() as d:
        vault = os.path.join(d, "vault")
        subprocess.run([a.bin, "gen", "--notes", str(a.notes), "--out", vault], check=True, stdout=subprocess.DEVNULL)
        now = json.loads(subprocess.check_output([a.bin, "all", vault, "--runs", "5"]))
    problems = []
    bi, ni = base["index"]["index_ms"], now["index"]["index_ms"]
    print(f"index: {ni:.0f} ms (baseline {bi:.0f} ms)")
    if ni > bi * a.factor:
        problems.append(f"indexing {ni:.0f} ms > {a.factor} x {bi:.0f} ms")
    old = {q["query"]: q for q in base["search"]}
    for q in now["search"]:
        b = old.get(q["query"])
        line = f"{q['query']!r}: {q['median_ms']:.2f} ms, {q['results']} results"
        if b:
            line += f" (baseline {b['median_ms']:.2f} ms, {b['results']} results)"
            # Sub-millisecond timings are noise; compare with a 1 ms floor.
            if q["median_ms"] > max(b["median_ms"], 1.0) * a.factor:
                problems.append(f"{q['query']!r} {q['median_ms']:.2f} ms > {a.factor} x baseline")
            if q["results"] != b["results"]:
                problems.append(f"{q['query']!r} returned {q['results']} results instead of {b['results']}")
        if q["median_ms"] > BUDGET_MS:
            problems.append(f"{q['query']!r} {q['median_ms']:.1f} ms > {BUDGET_MS} ms budget")
        print(line)
    # The quick switcher (F63), fuzzy and exact.
    old_sw = {(q["query"], q["exact"]): q for q in base.get("switcher", [])}
    for q in now.get("switcher", []):
        b = old_sw.get((q["query"], q["exact"]))
        kind = "exact" if q["exact"] else "fuzzy"
        line = f"switcher {kind} {q['query']!r}: {q['median_ms']:.2f} ms, {q['results']} results"
        if b:
            line += f" (baseline {b['median_ms']:.2f} ms)"
            if q["median_ms"] > max(b["median_ms"], 1.0) * a.factor:
                problems.append(f"switcher {q['query']!r} {q['median_ms']:.2f} ms > {a.factor} x baseline")
            if q["results"] != b["results"]:
                problems.append(f"switcher {q['query']!r} returned {q['results']} results instead of {b['results']}")
        print(line)
    if problems:
        print("\nperformance check failed:\n  " + "\n  ".join(problems))
        return 1
    print("\nperformance check passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
