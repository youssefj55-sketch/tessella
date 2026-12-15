#!/usr/bin/env python3
"""Print the Markdown tables of BENCHMARK_REPORT.md from bench-results/*.json.

Every number in the report's tables comes from this script, so that none is
typed by hand. Sizes with no result file are left out.

Usage: scripts/bench/report_tables.py
"""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
RES = os.path.join(ROOT, "bench-results")
SIZES = [1000, 10000, 100000]


def load(name):
    p = os.path.join(RES, name)
    return json.load(open(p)) if os.path.exists(p) else None


def fr(x, digits=0):
    """French number: thin space for thousands, comma for decimals."""
    s = f"{x:,.{digits}f}".replace(",", " ").replace(".", ",")
    return s


def stat(d, unit, digits=0):
    return f"{fr(d['median'], digits)} {unit} ({fr(d['min'], digits)} à {fr(d['max'], digits)})"


def app_tables():
    rows = [(n, load(f"app-{n}.json")) for n in SIZES]
    rows = [(n, d) for n, d in rows if d]
    if not rows:
        return
    print("| Mesure | " + " | ".join(f"{fr(n)} notes" for n, _ in rows) + " |")
    print("|---|" + "---|" * len(rows))
    line = lambda label, f: print(f"| {label} | " + " | ".join(f(d) for _, d in rows) + " |")
    line("Première ouverture (index construit)", lambda d: f"{fr(d['firstOpenMs'])} ms")
    line("Démarrage à chaud, médiane (min à max), 10 essais", lambda d: stat(d["startWarmMs"], "ms"))
    line("Démarrage à froid, caches vidés, 10 essais", lambda d: stat(d["startColdMs"], "ms"))
    line("RAM au repos (PSS, tous processus, 60 s)", lambda d: stat(d["idlePssMiB"], "Mio", 1))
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
    line("Indexation complète", lambda d: f"{fr(d['index']['index_ms'])} ms")
    line("Mémoire du processus après indexation (RSS)", lambda d: f"{fr(d['index']['rss_mb'])} Mo")
    line("Recherche, pire médiane sur 18 requêtes", lambda d: f"{fr(max(q['median_ms'] for q in d['search']), 2)} ms")
    line("Recherche, pire maximum sur 18 requêtes", lambda d: f"{fr(max(q['max_ms'] for q in d['search']), 2)} ms")
    line("Sélecteur rapide, pire médiane (8 requêtes)", lambda d: f"{fr(max(q['median_ms'] for q in d['switcher']), 2)} ms")
    line("Sélecteur rapide, pire maximum", lambda d: f"{fr(max(q['max_ms'] for q in d['switcher']), 2)} ms")
    line("Requêtes TQL, pire médiane (5 requêtes)", lambda d: f"{fr(max(q['median_ms'] for q in d['tql']), 2)} ms")
    print()
    big = rows[-1]
    print(f"Détail de la recherche sur {fr(big[0])} notes (médiane et maximum sur 10 essais) :")
    print()
    print("| Requête | Résultats | Médiane | Maximum |")
    print("|---|---|---|---|")
    for q in big[1]["search"]:
        print(f"| `{q['query']}` | {fr(q['results'])} | {fr(q['median_ms'], 2)} ms | {fr(q['max_ms'], 2)} ms |")
    print()


if __name__ == "__main__":
    app_tables()
    core_tables()
