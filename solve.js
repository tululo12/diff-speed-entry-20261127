// diff-speed: a fast drop-in for makefun-diff 1.0.0.
//
// Same answer, bit for bit: the same lines, the same Myers greedy search with
// make.fun's tie-break (a deletion wins when deletion and insertion reach the
// same point), the same hunks with 3 lines of context. Speed comes from:
//  - lines interned once into integer ids (one Map shared by both texts),
//    so every line comparison in the search is one integer compare;
//  - a flat V-array Myers search that stores one Int32Array snapshot per
//    edit depth and backtracks from the end, instead of jsdiff's linked
//    path objects allocated at every (depth, diagonal) step;
//  - tight loops over Int32Arrays, no per-step allocation in the hot loop.
//
// The search below is the reference rule, restated: for d = 0, 1, 2, ... and
// each diagonal k = x - y from -d to d in steps of 2, the furthest x a path
// of d edits reaches on k is one old line past the furthest (d-1)-point on
// k - 1 (a deletion) or the furthest (d-1)-point on k + 1 (an insertion),
// whichever lies further into the old text, deletion on a tie; a move past
// either text's end is no candidate, no edge diagonal is pruned, and from
// that point the path follows every run of lines equal in both as far as it
// goes. The first path to reach both ends is the script.

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** A text's lines: its split parts (a line's "\n" is its separator, not stored), their integer ids, and whether its last line is bare (no "\n"). Lines are interned by their part string, so equal lines share an id; a bare last line takes a negative id from bareMap, so it never equals the same part with a "\n". */
function splitLines(text, map, bareMap) {
  if (text === '') return { parts: [], ids: new Int32Array(0), bare: false };
  const parts = text.split('\n');
  const last = parts.length - 1;
  const bare = parts[last] !== '';
  const count = bare ? parts.length : last;
  const ids = new Int32Array(count);
  for (let i = 0; i < last; i++) {
    const line = parts[i];
    let id = map.get(line);
    if (id === undefined) {
      id = map.size;
      map.set(line, id);
    }
    ids[i] = id;
  }
  if (bare) {
    const line = parts[last];
    let id = bareMap.get(line);
    if (id === undefined) {
      id = -1 - bareMap.size;
      bareMap.set(line, id);
    }
    ids[last] = id;
  }
  return { parts, ids, bare };
}

/** The runs of the edit script of a into b: [{ kind, count }], in order. */
function myersRuns(a, n, b, m) {
  // snaps[d] is V after d edits, stored as S = x + 1 (0 when no path of d
  // edits reaches that diagonal), indexed by j + 1 for j = (k + d) / 2,
  // j in 0..d; slots 0 and d + 2 stay 0, so the edge diagonals need no guard.
  const snaps = [];
  let cur = new Int32Array(3);
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) {
    x++;
    y++;
  }
  cur[1] = x + 1;
  snaps.push(cur);
  if (x >= n && y >= m) return backtrack(snaps, 0, a, n, b, m);
  let D = -1;
  for (let d = 1; d <= n + m; d++) {
    const prev = snaps[d - 1];
    cur = new Int32Array(d + 3);
    let done = false;
    for (let j = 0, k = -d; j <= d; j++, k += 2) {
      // Deletion candidate: one old line past prev[j] (diagonal k - 1), whose
      // stored S is already that x. Insertion candidate: prev[j + 1] - 1.
      let xd = prev[j];
      if (xd > n) xd = 0;
      const pis = prev[j + 1];
      let xi = pis - 1;
      if (pis === 0 || xi - k - 1 >= m) xi = -1;
      let xx = -1;
      if (xd > 0 && (xi < 0 || xd >= xi)) xx = xd;
      else if (xi >= 0) xx = xi;
      if (xx < 0) {
        cur[j + 1] = 0;
        continue;
      }
      let yy = xx - k;
      while (xx < n && yy < m && a[xx] === b[yy]) {
        xx++;
        yy++;
      }
      cur[j + 1] = xx + 1;
      if (xx >= n && yy >= m) {
        done = true;
        break;
      }
    }
    snaps.push(cur);
    if (done) {
      D = d;
      break;
    }
  }
  if (D < 0) throw new Error('diff: the search ended without reaching both ends');
  return backtrack(snaps, D, a, n, b, m);
}

/** Walk the snapshots back from (n, m) to the origin, rebuilding the runs. */
function backtrack(snaps, D, a, n, b, m) {
  // Kind codes, last op first; reversed and coalesced into runs at the end.
  const rev = [];
  let x = n;
  let y = m;
  let d = D;
  let k = n - m;
  while (d > 0) {
    const prev = snaps[d - 1];
    const j = (k + d) >> 1;
    let xd = prev[j];
    if (xd > n) xd = 0;
    const pis = prev[j + 1];
    let xi = pis - 1;
    if (pis === 0 || xi - k - 1 >= m) xi = -1;
    let del;
    if (xd > 0 && (xi < 0 || xd >= xi)) del = true;
    else if (xi >= 0) del = false;
    else throw new Error('diff: backtrack hit a dead diagonal');
    if (del) {
      const xs = xd;
      while (x > xs && a[x - 1] === b[y - 1]) {
        rev.push(KEEP);
        x--;
        y--;
      }
      rev.push(DELETE);
      x--;
      k--;
    } else {
      const xs = xi;
      while (x > xs && a[x - 1] === b[y - 1]) {
        rev.push(KEEP);
        x--;
        y--;
      }
      rev.push(INSERT);
      y--;
      k++;
    }
    d--;
  }
  while (x > 0 && y > 0 && a[x - 1] === b[y - 1]) {
    rev.push(KEEP);
    x--;
    y--;
  }
  if (x !== 0 || y !== 0) throw new Error('diff: backtrack did not reach the origin');
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const kind = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count++;
    else runs.push({ kind, count: 1 });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line, hasNl) {
  return hasNl ? op + line + '\n' : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new, as makefun-diff/1. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const bareMap = new Map();
  const a = splitLines(input.old, map, bareMap);
  const b = splitLines(input.new, map, bareMap);
  const aIds = a.ids;
  const bIds = b.ids;
  const n = aIds.length;
  const m = bIds.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...myersRuns(aIds.subarray(prefix, n - suffix), n - prefix - suffix, bIds.subarray(prefix, m - suffix), m - prefix - suffix));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const aStr = a.parts;
  const bStr = b.parts;
  const aBare = a.bare;
  const bBare = b.bare;
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aStr[at], !(aBare && at === n - 1)));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aStr[c.o + i], !(aBare && c.o + i === n - 1)));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bStr[c.p + i], !(bBare && c.p + i === m - 1)));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aStr[at], !(aBare && at === n - 1)));
  }
  return out.join('');
}
