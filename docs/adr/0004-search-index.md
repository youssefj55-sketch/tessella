# ADR 0004 — In-house search index rather than Tantivy
Status: accepted. Obsidian users expect substring search
(`ana` finds `banana`) and structural operators (`line:`, `block:`, `section:`, `task:`).
Tantivy is a relevance engine based on whole terms; it would need a second pass
for everything else. Decision: a trigram index on normalized text (lowercase, without
diacritics) that yields candidates, followed by exact verification and evaluation of the operators
on the already parsed structure. Control measurement: < 50 ms on 100,000 notes (BENCHMARK_REPORT).
