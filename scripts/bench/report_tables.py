#!/usr/bin/env python3
"""Print the Markdown tables of BENCHMARK_REPORT.md from bench-results/*.json.

Every number in the report's tables comes from this script, so that none is
typed by hand. Sizes with no result file are left out.

With 10 runs, the 95th percentile by nearest rank is the slowest run, so
"p95" below is the maximum of 10 runs where a result file gives no p95.

Usage: scripts/bench/report_tables.py [--dir DIR]   (bench-results by default)
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
RES = sys.argv[sys.argv.index("--dir") + 1] if "--dir" in sys.argv else os.path.join(ROOT, "bench-results")
SIZES = [1000, 10000, 100000]


def load(name):
    p = os.path.join(RES, name)
    return json.load(open(p)) if os.path.exists(p) else None


def fr(x, digits=0):
    """French number: thin space for thousands, comma for decimals."""
    s = f"{x:,.{digits}f}".replace(",", " ").replace(".", ",")
    return s


def stat(d, unit, digits=0):
    return f"{fr(d['median'], digits)} {unit} (p95 {fr(d['p95'], digits)})"


def p95(q):
    return q.get("p95_ms", q["max_ms"])


def app_tables():
    rows = [(n, load(f"app-{n}.json")) for n in SIZES]
    rows = [(n, d) for n, d in rows if d]
    if not rows:
        return
    print("| Mesure | " + " | ".join(f"{fr(n)} notes" for n, _ in rows) + " |")
    print("|---|" + "---|" * len(rows))
    line = lambda label, f: print(f"| {label} | " + " | ".join(f(d) for _, d in rows) + " |")
    line("Première ouverture (index construit)", lambda d: f"{fr(d['firstOpenMs'])} ms")
    line("Démarrage à chaud, médiane (p95), 10 essais", lambda d: stat(d["startWarmMs"], "ms"))
    line("Démarrage à froid, caches vidés, médiane (p95), 10 essais", lambda d: stat(d["startColdMs"], "ms"))
    line("RAM au repos (PSS, tous processus, 60 s), médiane (p95)", lambda d: stat(d["idlePssMiB"], "Mio", 1))
    line("RAM en charge (21 onglets, recherche, graphe)", lambda d: f"{fr(d['loadPssMiB']['mib'], 1)} Mio")
    line("Frappe, touche → image qui dessine le caractère", lambda d: f"{fr(d['typingFirstFrameMs']['median'])} ms (p95 {fr(d['typingFirstFrameMs']['p95'])})")
    line("Frappe, touche → image suivante (borne haute)", lambda d: f"{fr(d['typingMs']['median'])} ms (p95 {fr(d['typingMs']['p95'])})")
    line("Commit mesuré", lambda d: f"`{d['commit']}`")
    print()


def core_tables():
    rows = [(n, load(f"core-{n}.json")) for n in SIZES]
    rows = [(n, d) for n, d in rows if d]
    print("| Mesure (cœur seul) | " + " | ".join(f"{fr(n)} notes" for n, _ in rows) + " |")
    print("|---|" + "---|" * len(rows))
    line = lambda label, f: print(f"| {label} | " + " | ".join(f(d) for _, d in rows) + " |")
    line("Indexation complète", lambda d: stat({"median": d["index"]["runs"]["median_ms"], "p95": d["index"]["runs"]["p95_ms"]}, "ms") if "runs" in d["index"] else f"{fr(d['index']['index_ms'])} ms (1 essai)")
    line("Mémoire du processus après indexation (RSS)", lambda d: f"{fr(d['index']['rss_mb'])} Mo")
    line("Recherche, pire médiane sur 18 requêtes", lambda d: f"{fr(max(q['median_ms'] for q in d['search']), 2)} ms")
    line("Recherche, pire p95 sur 18 requêtes", lambda d: f"{fr(max(p95(q) for q in d['search']), 2)} ms")
    line("Sélecteur rapide, pire médiane (8 requêtes)", lambda d: f"{fr(max(q['median_ms'] for q in d['switcher']), 2)} ms")
    line("Sélecteur rapide, pire p95", lambda d: f"{fr(max(p95(q) for q in d['switcher']), 2)} ms")
    line("Requêtes TQL, pire médiane (5 requêtes)", lambda d: f"{fr(max(q['median_ms'] for q in d['tql']), 2)} ms")
    print()
    big = rows[-1]
    print(f"Détail de la recherche sur {fr(big[0])} notes (médiane et p95 sur 10 essais) :")
    print()
    print("| Requête | Résultats | Médiane | p95 |")
    print("|---|---|---|---|")
    for q in big[1]["search"]:
        print(f"| `{q['query'].replace('|', '\\|')}` | {fr(q['results'])} | {fr(q['median_ms'], 2)} ms | {fr(p95(q), 2)} ms |")
    print()


if __name__ == "__main__":
    app_tables()
    core_tables()
