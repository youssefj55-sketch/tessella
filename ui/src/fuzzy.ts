// Fuzzy matching for the command palette (commands live in the interface).
// Notes are matched in Rust; this follows the same scoring idea: characters
// in order, ignoring case and accents, with bonuses for word starts and runs.

export interface Match { score: number; positions: number[] }

function fold(ch: string): string {
  return ch.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function isBoundary(prev: string | undefined, ch: string): boolean {
  if (prev === undefined) return true;
  if (/[\s\-_/.:()]/.test(prev)) return true;
  return prev === prev.toLowerCase() && ch !== ch.toLowerCase();
}

export function fuzzy(query: string, candidate: string): Match | null {
  const q = [...query].filter((c) => !/\s/.test(c)).map(fold);
  if (q.length === 0) return { score: 0, positions: [] };
  const chars = [...candidate];
  const folded = chars.map(fold);
  const n = chars.length;
  const m = q.length;
  if (m > n) return null;
  const NEG = -1e9;
  // best[j][i]: best score matching q[0..=j] with q[j] at candidate i.
  const best: number[][] = [];
  const from: number[][] = [];
  for (let j = 0; j < m; j++) {
    const row = new Array<number>(n).fill(NEG);
    const back = new Array<number>(n).fill(-1);
    for (let i = j; i < n; i++) {
      if (folded[i] !== q[j]) continue;
      const bonus = (isBoundary(chars[i - 1], chars[i]!) ? 30 : 0) + (i === 0 ? 10 : 0);
      if (j === 0) {
        row[i] = bonus - i;
        continue;
      }
      const prevRow = best[j - 1]!;
      for (let k = j - 1; k < i; k++) {
        const p = prevRow[k]!;
        if (p === NEG) continue;
        const gap = i - k - 1;
        const s = p + bonus + (gap === 0 ? 40 : -3 - 2 * (gap - 1));
        if (s > row[i]!) {
          row[i] = s;
          back[i] = k;
        }
      }
    }
    best.push(row);
    from.push(back);
  }
  const last = best[m - 1]!;
  let end = -1;
  let score = NEG;
  for (let i = 0; i < n; i++) if (last[i]! > score) [score, end] = [last[i]!, i];
  if (end < 0) return null;
  const positions = new Array<number>(m);
  for (let j = m - 1, i = end; j >= 0; j--) {
    positions[j] = i;
    i = from[j]![i]!;
  }
  return { score: score - Math.floor(n / 2), positions };
}

/** Candidates that match, best first. */
export function rank<T>(query: string, items: T[], text: (t: T) => string): { item: T; match: Match }[] {
  const out: { item: T; match: Match }[] = [];
  for (const item of items) {
    const match = fuzzy(query, text(item));
    if (match) out.push({ item, match });
  }
  return out.sort((a, b) => b.match.score - a.match.score);
}
