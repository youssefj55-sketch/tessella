#!/usr/bin/env python3
"""Regenerate THIRD_PARTY.md from the dependency graph and check that every
dependency's licence can be combined with GPL-3.0-or-later.

Usage: scripts/third_party.py [--check]
  --check  exit 1 if THIRD_PARTY.md is out of date or a licence is not allowed.
"""
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Licences that may be combined with GPL-3.0 (FSF list of GPL-compatible licences).
COMPATIBLE = {
    "MIT", "MIT-0", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause",
    "BSD-3-Clause", "ISC", "Zlib", "Unlicense", "CC0-1.0", "Unicode-3.0",
    "Unicode-DFS-2016", "MPL-2.0", "LGPL-2.1-or-later", "LGPL-3.0-or-later",
    "GPL-3.0-or-later", "GPL-3.0-only", "0BSD", "BSL-1.0", "Python-2.0", "BlueOak-1.0.0",
}


def options(expr):
    """Split an SPDX expression into its alternatives, each a set of licences that all apply."""
    expr = expr.replace("/", " OR ")
    expr = re.sub(r"\s+", " ", expr).strip()

    def parse_or(s):
        parts, depth, cur = [], 0, ""
        for tok in re.split(r"(\(|\)| OR )", s):
            if tok == "(":
                depth += 1
            elif tok == ")":
                depth -= 1
            if tok == " OR " and depth == 0:
                parts.append(cur)
                cur = ""
            else:
                cur += tok
        parts.append(cur)
        result = []
        for p in parts:
            p = p.strip()
            ands = [a.strip() for a in split_and(p)]
            combos = [set()]
            for a in ands:
                if a.startswith("(") and a.endswith(")"):
                    sub = parse_or(a[1:-1])
                    combos = [c | s for c in combos for s in sub]
                else:
                    combos = [c | {a} for c in combos]
            result.extend(combos)
        return result

    def split_and(s):
        parts, depth, cur = [], 0, ""
        for tok in re.split(r"(\(|\)| AND )", s):
            if tok == "(":
                depth += 1
            elif tok == ")":
                depth -= 1
            if tok == " AND " and depth == 0:
                parts.append(cur)
                cur = ""
            else:
                cur += tok
        parts.append(cur)
        return parts

    return parse_or(expr)


# Fonts under the SIL Open Font License, shipped beside the program as separate
# works (an aggregate), never linked into its code. Each one is named here.
FONTS_OFL = {"@fontsource-variable/inter"}


def compatible(expr, name=""):
    if expr == "OFL-1.1" and name in FONTS_OFL:
        return True
    return any(all(l in COMPATIBLE for l in opt) for opt in options(expr))


def cargo_deps():
    meta = json.loads(subprocess.check_output(
        ["cargo", "metadata", "--format-version", "1", "--locked", "--filter-platform", "x86_64-unknown-linux-gnu"], cwd=ROOT))
    pkgs = {p["id"]: p for p in meta["packages"]}
    ws = set(meta["workspace_members"])
    nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
    kind_of = {}

    def walk(pid, kind):
        for dep in nodes[pid]["deps"]:
            kinds = {k["kind"] or "normal" for k in dep["dep_kinds"]}
            for k in kinds:
                if pid not in ws and k == "dev":
                    continue
                use = kind if pid not in ws else {"normal": "runtime", "build": "build", "dev": "tests"}[k]
                if use == "runtime" and k == "build":
                    use = "build"
                prev = kind_of.get(dep["pkg"])
                rank = {"runtime": 0, "build": 1, "tests": 2}
                if prev is None or rank[use] < rank[prev]:
                    kind_of[dep["pkg"]] = use
                    if dep["pkg"] not in ws:
                        walk(dep["pkg"], use)

    for w in ws:
        walk(w, "runtime")
    out = []
    for pid, use in kind_of.items():
        if pid in ws:
            continue
        p = pkgs[pid]
        out.append((p["name"], p["version"], p.get("license") or "UNKNOWN", use, "crates.io"))
    return sorted(out)


# Packages whose package.json has no "license" field. Each entry was checked
# by reading the licence file shipped inside the package.
LICENCE_FILE_CHECKED = {
    ("khroma", "2.1.0"): "MIT",  # node_modules/khroma/license: "The MIT License (MIT)"
}


def npm_deps():
    lock = os.path.join(ROOT, "ui", "pnpm-lock.yaml")
    if not os.path.exists(lock):
        return []
    data = json.loads(subprocess.check_output(
        ["pnpm", "licenses", "list", "--json", "--prod"], cwd=os.path.join(ROOT, "ui")))
    out = []
    for lic, items in data.items():
        for it in items:
            for v in it.get("versions", [it.get("version")]):
                out.append((it["name"], v, LICENCE_FILE_CHECKED.get((it["name"], v), lic), "runtime (UI)", "npm"))
    dev = json.loads(subprocess.check_output(
        ["pnpm", "licenses", "list", "--json", "--dev"], cwd=os.path.join(ROOT, "ui")))
    for lic, items in dev.items():
        for it in items:
            for v in it.get("versions", [it.get("version")]):
                out.append((it["name"], v, LICENCE_FILE_CHECKED.get((it["name"], v), lic), "build/tests (UI)", "npm"))
    return sorted(set(out))


def render(deps):
    lines = [
        "# Third-party software",
        "",
        "Tessella is licensed under GPL-3.0-or-later. It uses the open-source",
        "components below; each licence is compatible with the GPL-3.0. This file is",
        "generated by `scripts/third_party.py` from the lock files and checked in CI.",
        "",
        "No code from Obsidian or from its community plugins is used (see CLEANROOM.md).",
        "",
        "Sites exported with `tessella publish` (or Publish as a static site) carry the",
        "site script built from `ui/src/site` together with KaTeX, Mermaid, the",
        "CodeMirror language packages (@codemirror/language-data and its @lezer",
        "grammars) and the packages they bundle, in their `_site/` folder, with the",
        "licence text of every bundled package in `_site/LICENSES.txt` (written by",
        "`ui/scripts/build-site.mjs`). They are listed below as runtime (UI).",
        "",
        "One dependency is patched: @lezer/markdown 1.8.3 (MIT), by",
        "`ui/patches/@lezer__markdown@1.8.3.patch`, so that an edit reuses the tree up",
        "to the last heading before it (ADR 0020). The patch is under the MIT licence of",
        "the package it changes.",
        "",
        "The interface font, Inter (@fontsource-variable/inter), is under the SIL Open",
        "Font License 1.1. It is shipped inside the application as a separate work, not",
        "combined with Tessella's code, which the OFL and the GPL both allow; its licence",
        "text is in `node_modules/@fontsource-variable/inter/LICENSE` and in the",
        "package's `/usr/share/doc/tessella/copyright`.",
        "",
        "| Component | Version | Licence | Used for | Source |",
        "|---|---|---|---|---|",
    ]
    for name, ver, lic, use, src in deps:
        lines.append(f"| {name} | {ver} | {lic} | {use} | {src} |")
    lines.append("")
    lines.append(f"{len(deps)} components.")
    lines.append("")
    return "\n".join(lines)


def main():
    deps = cargo_deps() + npm_deps()
    bad = [(n, v, l) for n, v, l, _, _ in deps if not compatible(l, n)]
    text = render(deps)
    path = os.path.join(ROOT, "THIRD_PARTY.md")
    if "--check" in sys.argv:
        current = open(path).read() if os.path.exists(path) else ""
        if current != text:
            print("THIRD_PARTY.md is out of date: run scripts/third_party.py", file=sys.stderr)
            sys.exit(1)
    else:
        with open(path, "w") as f:
            f.write(text)
    if bad:
        for n, v, l in bad:
            print(f"licence not allowed: {n} {v}: {l}", file=sys.stderr)
        sys.exit(1)
    print(f"{len(deps)} dependencies, all licences compatible")


if __name__ == "__main__":
    main()
