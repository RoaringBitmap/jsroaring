// Containers: sets of 16-bit integers, the building blocks of Roaring bitmaps.
//
// There are three kinds of containers, as in the Java, C and Go libraries:
//  - ARRAY:  `data` is a Uint16Array whose first `card` values are sorted;
//  - BITSET: `data` is a Uint32Array of 2048 words (JavaScript has no fast
//            64-bit words, but the bytes are the same in little endian);
//  - RUN:    `data` is a Uint16Array of `n` interleaved (start, length - 1)
//            pairs, sorted, neither overlapping nor adjacent.
//
// Containers are never empty: functions that could produce an empty container
// return null instead. An ARRAY has at most 4096 values, a BITSET has more.
// Unless their name says otherwise, functions never modify their inputs and
// never return a container that shares its memory with an input.

export const ARRAY = 1;
export const BITSET = 2;
export const RUN = 3;

export const MAX_ARRAY = 4096;
const WORDS = 2048;
export const BITSET_BYTES = 8192;
const FULL = 65536;
// A run container with more runs is larger than a bitset.
const MAX_RUNS = 2047;

export class Container {
  constructor(type, data, card, n) {
    this.type = type;
    this.data = data;
    this.card = card;
    this.n = n; // number of runs (RUN only)
  }
}

const makeArray = (data, card) => new Container(ARRAY, data, card, 0);
const makeBitset = (words, card) => new Container(BITSET, words, card, 0);
const makeRun = (data, n, card) => new Container(RUN, data, card, n);

export const single = (x) => {
  const data = new Uint16Array(4);
  data[0] = x;
  return makeArray(data, 1);
};

/** The container holding [lo, hi), with lo < hi <= 65536. */
export const fromRange = (lo, hi) =>
  makeRun(Uint16Array.of(lo, hi - lo - 1), 1, hi - lo);

export function clone(c) {
  const used = c.type === ARRAY ? c.card : c.type === RUN ? 2 * c.n : WORDS;
  return new Container(c.type, c.data.slice(0, used), c.card, c.n);
}

export function shrink(c) {
  const used = c.type === ARRAY ? c.card : c.type === RUN ? 2 * c.n : WORDS;
  if (used < c.data.length) c.data = c.data.slice(0, used);
}

// ---------------------------------------------------------------------------
// Bit manipulation

function popcount(x) {
  x = x | 0;
  x = (x - ((x >>> 1) & 0x55555555)) | 0;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  x = (x + (x >>> 4)) & 0x0f0f0f0f;
  return Math.imul(x, 0x01010101) >>> 24;
}

function countWords(words) {
  let card = 0;
  for (let i = 0; i < WORDS; i++) card += popcount(words[i]);
  return card;
}

const firstMask = (lo) => -1 << (lo & 31);
const lastMask = (hi) => -1 >>> (31 - ((hi - 1) & 31));

/** Number of bits set in [lo, hi). */
function countRange(words, lo, hi) {
  if (lo >= hi) return 0;
  const first = lo >>> 5;
  const last = (hi - 1) >>> 5;
  if (first === last) {
    return popcount(words[first] & firstMask(lo) & lastMask(hi));
  }
  let card = popcount(words[first] & firstMask(lo));
  for (let i = first + 1; i < last; i++) card += popcount(words[i]);
  return card + popcount(words[last] & lastMask(hi));
}

/** Whether any bit is set in [lo, hi). */
function hasBits(words, lo, hi) {
  if (lo >= hi) return false;
  const first = lo >>> 5;
  const last = (hi - 1) >>> 5;
  if (first === last) {
    return (words[first] & firstMask(lo) & lastMask(hi)) !== 0;
  }
  if ((words[first] & firstMask(lo)) !== 0) return true;
  for (let i = first + 1; i < last; i++) {
    if (words[i] !== 0) return true;
  }
  return (words[last] & lastMask(hi)) !== 0;
}

function setBits(words, lo, hi) {
  if (lo >= hi) return;
  const first = lo >>> 5;
  const last = (hi - 1) >>> 5;
  if (first === last) {
    words[first] |= firstMask(lo) & lastMask(hi);
    return;
  }
  words[first] |= firstMask(lo);
  words.fill(0xffffffff, first + 1, last);
  words[last] |= lastMask(hi);
}

function clearBits(words, lo, hi) {
  if (lo >= hi) return;
  const first = lo >>> 5;
  const last = (hi - 1) >>> 5;
  if (first === last) {
    words[first] &= ~(firstMask(lo) & lastMask(hi));
    return;
  }
  words[first] &= ~firstMask(lo);
  words.fill(0, first + 1, last);
  words[last] &= ~lastMask(hi);
}

function flipBits(words, lo, hi) {
  if (lo >= hi) return;
  const first = lo >>> 5;
  const last = (hi - 1) >>> 5;
  if (first === last) {
    words[first] ^= firstMask(lo) & lastMask(hi);
    return;
  }
  words[first] ^= firstMask(lo);
  for (let i = first + 1; i < last; i++) words[i] = ~words[i];
  words[last] ^= lastMask(hi);
}

// ---------------------------------------------------------------------------
// Searching

/** Index of the first of the `n` values that is >= x (n if there is none). */
function lowerBound(data, n, x) {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (data[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Index of the last run that starts at or before x (-1 if there is none). */
function findRun(data, n, x) {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (data[2 * mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

// ---------------------------------------------------------------------------
// Conversions

function arrayToWords(c) {
  const words = new Uint32Array(WORDS);
  const { data, card } = c;
  for (let i = 0; i < card; i++) words[data[i] >>> 5] |= 1 << (data[i] & 31);
  return words;
}

function runToWords(c) {
  const words = new Uint32Array(WORDS);
  const { data, n } = c;
  for (let i = 0; i < n; i++) {
    setBits(words, data[2 * i], data[2 * i] + data[2 * i + 1] + 1);
  }
  return words;
}

/** A new array of 2048 words with the content of any container. */
function toWords(c) {
  if (c.type === BITSET) return c.data.slice();
  return c.type === ARRAY ? arrayToWords(c) : runToWords(c);
}

function wordsToArray(words, card) {
  const data = new Uint16Array(card);
  let pos = 0;
  for (let i = 0; i < WORDS; i++) {
    let w = words[i] | 0;
    while (w !== 0) {
      data[pos++] = (i << 5) | (31 - Math.clz32(w & -w));
      w &= w - 1;
    }
  }
  return makeArray(data, card);
}

/** Takes ownership of `words`, and picks the right container. */
function finishWords(words, card) {
  if (card === 0) return null;
  if (card <= MAX_ARRAY) return wordsToArray(words, card);
  if (card === FULL) return fromRange(0, FULL);
  return makeBitset(words, card);
}

/** Takes ownership of `data`, and picks the right container. */
function finishArray(data, card) {
  if (card === 0) return null;
  return makeArray(2 * card < data.length ? data.slice(0, card) : data, card);
}

function runCardinality(data, n) {
  let card = n;
  for (let i = 0; i < n; i++) card += data[2 * i + 1];
  return card;
}

function runToNonRun(c) {
  if (c.card > MAX_ARRAY) return makeBitset(runToWords(c), c.card);
  const out = new Uint16Array(c.card);
  let pos = 0;
  for (let i = 0; i < c.n; i++) {
    const start = c.data[2 * i];
    const length = c.data[2 * i + 1];
    for (let j = 0; j <= length; j++) out[pos++] = start + j;
  }
  return makeArray(out, c.card);
}

export const serializedSize = (c) =>
  c.type === ARRAY ? 2 * c.card : c.type === RUN ? 2 + 4 * c.n : BITSET_BYTES;

/** Takes ownership of `data`: remains a run container if it is worthwhile. */
function finishRuns(data, n) {
  if (n === 0) return null;
  const card = runCardinality(data, n);
  const c = makeRun(data, n, card);
  if (2 + 4 * n > (card <= MAX_ARRAY ? 2 * card : BITSET_BYTES)) {
    return runToNonRun(c);
  }
  if (4 * n < data.length) c.data = data.slice(0, 2 * n);
  return c;
}

/** The runs of an array container, not necessarily maximal: one per value. */
function arrayAsRuns(c) {
  const out = new Uint16Array(2 * c.card);
  for (let i = 0; i < c.card; i++) out[2 * i] = c.data[i];
  return out;
}

function countRuns(c) {
  const { data } = c;
  let runs = 0;
  if (c.type === ARRAY) {
    let previous = -2;
    for (let i = 0; i < c.card; i++) {
      if (data[i] !== previous + 1) runs++;
      previous = data[i];
    }
    return runs;
  }
  let carry = 0;
  for (let i = 0; i < WORDS; i++) {
    const w = data[i];
    runs += popcount(w & ~((w << 1) | carry));
    carry = w >>> 31;
  }
  return runs;
}

/** The maximal runs of an ARRAY or BITSET container, given their number. */
function extractRuns(c, runs) {
  const { data } = c;
  const out = new Uint16Array(2 * runs);
  if (c.type === ARRAY) {
    let pos = -2;
    let previous = -2;
    for (let i = 0; i < c.card; i++) {
      if (data[i] === previous + 1) {
        out[pos + 1]++;
      } else {
        pos += 2;
        out[pos] = data[i];
      }
      previous = data[i];
    }
    return out;
  }
  let s = 0;
  let e = 1;
  let carry = 0;
  for (let i = 0; i < WORDS; i++) {
    const w = data[i];
    const next = i + 1 < WORDS ? data[i + 1] : 0;
    let starts = w & ~((w << 1) | carry);
    let ends = w & ~((w >>> 1) | (next << 31));
    carry = w >>> 31;
    for (; starts !== 0; starts &= starts - 1, s += 2) {
      out[s] = (i << 5) | (31 - Math.clz32(starts & -starts));
    }
    // a run ends after it starts, so out[e - 1] is known
    for (; ends !== 0; ends &= ends - 1, e += 2) {
      out[e] = ((i << 5) | (31 - Math.clz32(ends & -ends))) - out[e - 1];
    }
  }
  return out;
}

/** The smallest equivalent container; may return c itself. */
export function runOptimize(c) {
  if (c.type === RUN) return finishRuns(c.data, c.n);
  const runs = countRuns(c);
  if (2 + 4 * runs >= serializedSize(c)) return c;
  return makeRun(extractRuns(c, runs), runs, c.card);
}

/** An equivalent container that is not a RUN; may return c itself. */
export const removeRuns = (c) => (c.type === RUN ? runToNonRun(c) : c);

// ---------------------------------------------------------------------------
// Single values

export function has(c, x) {
  const { data } = c;
  if (c.type === BITSET) return ((data[x >>> 5] >>> (x & 31)) & 1) !== 0;
  if (c.type === ARRAY) {
    const i = lowerBound(data, c.card, x);
    return i < c.card && data[i] === x;
  }
  const i = findRun(data, c.n, x);
  return i >= 0 && x - data[2 * i] <= data[2 * i + 1];
}

/** Makes room for `width` values at index `at`, out of `used` values. */
function insertGap(c, at, width, used, maxCapacity) {
  const { data } = c;
  if (used + width <= data.length) {
    data.copyWithin(at + width, at, used);
    return data;
  }
  const capacity = Math.min(Math.max(2 * data.length, used + width), maxCapacity);
  const grown = new Uint16Array(capacity);
  grown.set(data.subarray(0, at));
  grown.set(data.subarray(at, used), at + width);
  c.data = grown;
  return grown;
}

/** Adds x, modifying c. Returns the container to use from now on. */
export function addInPlace(c, x) {
  if (c.type === BITSET) {
    const word = c.data[x >>> 5];
    const bit = 1 << (x & 31);
    if ((word & bit) === 0) {
      c.data[x >>> 5] = word | bit;
      if (++c.card === FULL) return fromRange(0, FULL);
    }
    return c;
  }
  if (c.type === ARRAY) {
    const { card } = c;
    // appending is common
    const i = c.data[card - 1] < x ? card : lowerBound(c.data, card, x);
    if (i < card && c.data[i] === x) return c;
    if (card === MAX_ARRAY) {
      const words = arrayToWords(c);
      words[x >>> 5] |= 1 << (x & 31);
      return makeBitset(words, card + 1);
    }
    insertGap(c, i, 1, card, MAX_ARRAY)[i] = x;
    c.card++;
    return c;
  }
  let { data } = c;
  const { n } = c;
  const i = findRun(data, n, x);
  if (i >= 0 && x - data[2 * i] <= data[2 * i + 1]) return c;
  c.card++;
  const extendsPrevious = i >= 0 && data[2 * i] + data[2 * i + 1] + 1 === x;
  const next = 2 * (i + 1);
  const extendsNext = i + 1 < n && data[next] === x + 1;
  if (extendsPrevious && extendsNext) {
    data[2 * i + 1] += data[next + 1] + 2;
    data.copyWithin(next, next + 2, 2 * n);
    c.n--;
  } else if (extendsPrevious) {
    data[2 * i + 1]++;
  } else if (extendsNext) {
    data[next]--;
    data[next + 1]++;
  } else {
    data = insertGap(c, next, 2, 2 * n, FULL);
    data[next] = x;
    data[next + 1] = 0;
    if (++c.n > MAX_RUNS) return runToNonRun(c);
  }
  return c;
}

/**
 * Removes x, modifying c. Returns the container to use from now on, or null if
 * there is no value left.
 */
export function removeInPlace(c, x) {
  if (!has(c, x)) return c;
  if (c.card === 1) return null;
  c.card--;
  if (c.type === BITSET) {
    c.data[x >>> 5] &= ~(1 << (x & 31));
    return c.card <= MAX_ARRAY ? wordsToArray(c.data, c.card) : c;
  }
  if (c.type === ARRAY) {
    const i = lowerBound(c.data, c.card + 1, x);
    c.data.copyWithin(i, i + 1, c.card + 1);
    return c;
  }
  let { data } = c;
  const i = 2 * findRun(data, c.n, x);
  const start = data[i];
  const length = data[i + 1];
  if (length === 0) {
    data.copyWithin(i, i + 2, 2 * c.n);
    c.n--;
  } else if (x === start) {
    data[i]++;
    data[i + 1]--;
  } else if (x === start + length) {
    data[i + 1]--;
  } else {
    data = insertGap(c, i + 2, 2, 2 * c.n, FULL);
    data[i + 1] = x - start - 1;
    data[i + 2] = x + 1;
    data[i + 3] = start + length - x - 1;
    if (++c.n > MAX_RUNS) return runToNonRun(c);
  }
  return c;
}

// ---------------------------------------------------------------------------
// Set operations

// Truth tables: bit (inA + 2 * inB) tells whether a value is in the result.
const AND = 0b1000;
const OR = 0b1110;
const XOR = 0b0110;
const ANDNOT = 0b0010;

/** Combines two lists of runs. The runs of the result are maximal. */
function combineRuns(a, na, b, nb, table) {
  const NONE = 1 << 17;
  const out = new Uint16Array(2 * (na + nb));
  let n = 0;
  let i = 0;
  let j = 0;
  let inA = 0;
  let inB = 0;
  // next position where we enter or leave a run
  let nextA = na > 0 ? a[0] : NONE;
  let nextB = nb > 0 ? b[0] : NONE;
  let inside = 0;
  let start = 0;
  for (;;) {
    const p = nextA < nextB ? nextA : nextB;
    if (p === NONE) break;
    // these are loops because the input runs might be adjacent
    while (nextA === p) {
      if (inA) {
        i++;
        nextA = i < na ? a[2 * i] : NONE;
      } else {
        nextA = p + a[2 * i + 1] + 1;
      }
      inA ^= 1;
    }
    while (nextB === p) {
      if (inB) {
        j++;
        nextB = j < nb ? b[2 * j] : NONE;
      } else {
        nextB = p + b[2 * j + 1] + 1;
      }
      inB ^= 1;
    }
    const now = (table >>> (inA | (inB << 1))) & 1;
    if (now !== inside) {
      if (now) {
        start = p;
      } else {
        out[2 * n] = start;
        out[2 * n + 1] = p - 1 - start;
        n++;
      }
      inside = now;
    }
  }
  return finishRuns(out, n);
}

/** Combines two containers, neither of which is a BITSET. */
function combineAsRuns(a, b, table) {
  const aIsRun = a.type === RUN;
  const bIsRun = b.type === RUN;
  return combineRuns(
    aIsRun ? a.data : arrayAsRuns(a),
    aIsRun ? a.n : a.card,
    bIsRun ? b.data : arrayAsRuns(b),
    bIsRun ? b.n : b.card,
    table,
  );
}

/** Calls range(words, lo, hi) for each run. */
function forRuns(words, c, range) {
  const { data, n } = c;
  for (let i = 0; i < n; i++) {
    range(words, data[2 * i], data[2 * i] + data[2 * i + 1] + 1);
  }
}

/** The values of the ARRAY a that are in c (wanted = 1) or not (wanted = 0). */
function filterArray(a, c, wanted) {
  const { data, card } = a;
  const out = new Uint16Array(card);
  let n = 0;
  if (c.type === BITSET) {
    const words = c.data;
    for (let i = 0; i < card; i++) {
      const x = data[i];
      out[n] = x;
      n += ((words[x >>> 5] >>> (x & 31)) & 1) ^ wanted ^ 1;
    }
  } else if (c.type === RUN) {
    const runs = c.data;
    let r = 0;
    for (let i = 0; i < card; i++) {
      const x = data[i];
      while (r < c.n && runs[2 * r] + runs[2 * r + 1] < x) r++;
      const inside = r < c.n && runs[2 * r] <= x ? 1 : 0;
      if (inside === wanted) out[n++] = x;
    }
  } else {
    const other = c.data;
    let j = 0;
    for (let i = 0; i < card; i++) {
      const x = data[i];
      while (j < c.card && other[j] < x) j++;
      const inside = j < c.card && other[j] === x ? 1 : 0;
      if (inside === wanted) out[n++] = x;
    }
  }
  return finishArray(out, n);
}

/** Index of the first value >= x at or after `from`, by exponential search. */
function gallop(data, n, from, x) {
  if (from >= n || data[from] >= x) return from;
  let step = 1;
  while (from + step < n && data[from + step] < x) step *= 2;
  let lo = from + (step >>> 1) + 1;
  let hi = Math.min(from + step, n);
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (data[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Intersects two ARRAY containers and returns the number of common values,
 * writing them to `out` unless it is null. Stops after `limit` values.
 */
function intersectArrays(a, b, out, limit) {
  if (a.card > b.card) [a, b] = [b, a];
  const x = a.data;
  const y = b.data;
  const nx = a.card;
  const ny = b.card;
  let n = 0;
  if (nx * 32 < ny) {
    let j = 0;
    for (let i = 0; i < nx && n < limit; i++) {
      j = gallop(y, ny, j, x[i]);
      if (j === ny) break;
      if (y[j] === x[i]) {
        if (out !== null) out[n] = x[i];
        n++;
      }
    }
    return n;
  }
  let i = 0;
  let j = 0;
  while (i < nx && j < ny && n < limit) {
    const u = x[i];
    const v = y[j];
    if (u === v) {
      if (out !== null) out[n] = u;
      n++;
      i++;
      j++;
    } else if (u < v) {
      i++;
    } else {
      j++;
    }
  }
  return n;
}

export function and(a, b) {
  if (a.type === ARRAY && b.type === ARRAY) {
    const out = new Uint16Array(Math.min(a.card, b.card));
    return finishArray(out, intersectArrays(a, b, out, Infinity));
  }
  if (a.type === ARRAY) return filterArray(a, b, 1);
  if (b.type === ARRAY) return filterArray(b, a, 1);
  if (a.type === RUN && b.type === RUN) {
    return combineRuns(a.data, a.n, b.data, b.n, AND);
  }
  if (a.type === RUN) [a, b] = [b, a];
  // a is a BITSET
  if (b.type === RUN) {
    if (b.card <= MAX_ARRAY) return filterArray(runToNonRun(b), a, 1);
    const words = a.data.slice();
    let previousEnd = 0;
    for (let i = 0; i < b.n; i++) {
      clearBits(words, previousEnd, b.data[2 * i]);
      previousEnd = b.data[2 * i] + b.data[2 * i + 1] + 1;
    }
    clearBits(words, previousEnd, FULL);
    return finishWords(words, countWords(words));
  }
  const x = a.data;
  const y = b.data;
  const words = new Uint32Array(WORDS);
  let card = 0;
  for (let i = 0; i < WORDS; i++) {
    const w = x[i] & y[i];
    words[i] = w;
    card += popcount(w);
  }
  return finishWords(words, card);
}

/** Merges two ARRAY containers, with or without the common values. */
function mergeArrays(a, b, keepCommon) {
  const x = a.data;
  const y = b.data;
  const nx = a.card;
  const ny = b.card;
  const out = new Uint16Array(nx + ny);
  let i = 0;
  let j = 0;
  let n = 0;
  while (i < nx && j < ny) {
    const u = x[i];
    const v = y[j];
    if (u < v) {
      out[n++] = u;
      i++;
    } else if (v < u) {
      out[n++] = v;
      j++;
    } else {
      if (keepCommon) out[n++] = u;
      i++;
      j++;
    }
  }
  while (i < nx) out[n++] = x[i++];
  while (j < ny) out[n++] = y[j++];
  return finishArray(out, n);
}

/** words |= c, without counting. */
function orWords(words, c) {
  const { data } = c;
  if (c.type === BITSET) {
    for (let i = 0; i < WORDS; i++) words[i] |= data[i];
  } else if (c.type === ARRAY) {
    for (let i = 0; i < c.card; i++) words[data[i] >>> 5] |= 1 << (data[i] & 31);
  } else {
    forRuns(words, c, setBits);
  }
}

/** a |= b for a BITSET a, which is modified. */
function orIntoBitset(a, b) {
  const words = a.data;
  const { data } = b;
  let card = 0;
  if (b.type === BITSET) {
    for (let i = 0; i < WORDS; i++) {
      const w = words[i] | data[i];
      words[i] = w;
      card += popcount(w);
    }
  } else if (b.type === ARRAY) {
    card = a.card;
    for (let i = 0; i < b.card; i++) {
      const x = data[i];
      const w = words[x >>> 5];
      card += ((w >>> (x & 31)) & 1) ^ 1;
      words[x >>> 5] = w | (1 << (x & 31));
    }
  } else {
    forRuns(words, b, setBits);
    card = countWords(words);
  }
  if (card === FULL) return fromRange(0, FULL);
  a.card = card;
  return a;
}

export function or(a, b) {
  if (a.type === BITSET) return orIntoBitset(clone(a), b);
  if (b.type === BITSET) return orIntoBitset(clone(b), a);
  if (a.type === ARRAY && b.type === ARRAY) {
    if (a.card + b.card <= MAX_ARRAY) return mergeArrays(a, b, true);
    const words = arrayToWords(a);
    orWords(words, b);
    return finishWords(words, countWords(words));
  }
  return combineAsRuns(a, b, OR);
}

/** Like or(a, b), but may modify and return a. */
export const orInPlace = (a, b) =>
  a.type === BITSET ? orIntoBitset(a, b) : or(a, b);

/** The union of a non-empty list of containers. */
export function orMany(list) {
  if (list.length === 1) return clone(list[0]);
  if (list.length === 2) return or(list[0], list[1]);
  let total = 0;
  for (const c of list) {
    if (c.card === FULL) return fromRange(0, FULL);
    total += c.card;
  }
  if (total <= MAX_ARRAY || list.every((c) => c.type === RUN)) {
    return list.reduce(or);
  }
  // it is enough to count the bits once
  const words = new Uint32Array(WORDS);
  for (const c of list) orWords(words, c);
  return finishWords(words, countWords(words));
}

export function xor(a, b) {
  if (a.type !== BITSET && b.type !== BITSET) {
    if (a.type === RUN || b.type === RUN) return combineAsRuns(a, b, XOR);
    if (a.card + b.card <= MAX_ARRAY) return mergeArrays(a, b, false);
  }
  if (b.type === BITSET) [a, b] = [b, a];
  const words = toWords(a);
  const { data } = b;
  if (b.type === BITSET) {
    for (let i = 0; i < WORDS; i++) words[i] ^= data[i];
  } else if (b.type === ARRAY) {
    for (let i = 0; i < b.card; i++) words[data[i] >>> 5] ^= 1 << (data[i] & 31);
  } else {
    forRuns(words, b, flipBits);
  }
  return finishWords(words, countWords(words));
}

export function andNot(a, b) {
  if (a.type === ARRAY) return filterArray(a, b, 0);
  if (a.type === RUN && b.type !== BITSET) return combineAsRuns(a, b, ANDNOT);
  const words = toWords(a);
  const { data } = b;
  if (b.type === BITSET) {
    for (let i = 0; i < WORDS; i++) words[i] &= ~data[i];
  } else if (b.type === ARRAY) {
    for (let i = 0; i < b.card; i++) words[data[i] >>> 5] &= ~(1 << (data[i] & 31));
  } else {
    forRuns(words, b, clearBits);
  }
  return finishWords(words, countWords(words));
}

export function andCardinality(a, b) {
  if (a.type === BITSET && b.type === BITSET) {
    const x = a.data;
    const y = b.data;
    let card = 0;
    for (let i = 0; i < WORDS; i++) card += popcount(x[i] & y[i]);
    return card;
  }
  if (a.type === ARRAY && b.type === ARRAY) {
    return intersectArrays(a, b, null, Infinity);
  }
  if (b.type === ARRAY || (b.type === RUN && a.type === BITSET)) [a, b] = [b, a];
  // now a is an ARRAY and b is not, or a is a RUN and b is a BITSET or a RUN
  const x = a.data;
  const y = b.data;
  let card = 0;
  if (a.type === ARRAY) {
    if (b.type === BITSET) {
      for (let i = 0; i < a.card; i++) card += (y[x[i] >>> 5] >>> (x[i] & 31)) & 1;
      return card;
    }
    let r = 0;
    for (let i = 0; i < a.card; i++) {
      while (r < b.n && y[2 * r] + y[2 * r + 1] < x[i]) r++;
      if (r === b.n) break;
      if (y[2 * r] <= x[i]) card++;
    }
    return card;
  }
  if (b.type === BITSET) {
    for (let i = 0; i < a.n; i++) {
      card += countRange(y, x[2 * i], x[2 * i] + x[2 * i + 1] + 1);
    }
    return card;
  }
  let i = 0;
  let j = 0;
  while (i < a.n && j < b.n) {
    const endA = x[2 * i] + x[2 * i + 1];
    const endB = y[2 * j] + y[2 * j + 1];
    const overlap = Math.min(endA, endB) - Math.max(x[2 * i], y[2 * j]) + 1;
    if (overlap > 0) card += overlap;
    if (endA < endB) i++;
    else j++;
  }
  return card;
}

export function intersects(a, b) {
  if (a.type === BITSET && b.type === BITSET) {
    for (let i = 0; i < WORDS; i++) {
      if ((a.data[i] & b.data[i]) !== 0) return true;
    }
    return false;
  }
  if (a.type === ARRAY && b.type === ARRAY) {
    return intersectArrays(a, b, null, 1) > 0;
  }
  if (b.type === ARRAY || (b.type === RUN && a.type === BITSET)) [a, b] = [b, a];
  // now a is an ARRAY and b is not, or a is a RUN and b is a BITSET or a RUN
  const x = a.data;
  const y = b.data;
  if (a.type === ARRAY) {
    if (b.type === BITSET) {
      for (let i = 0; i < a.card; i++) {
        if (((y[x[i] >>> 5] >>> (x[i] & 31)) & 1) !== 0) return true;
      }
      return false;
    }
    let r = 0;
    for (let i = 0; i < a.card; i++) {
      while (r < b.n && y[2 * r] + y[2 * r + 1] < x[i]) r++;
      if (r === b.n) return false;
      if (y[2 * r] <= x[i]) return true;
    }
    return false;
  }
  if (b.type === BITSET) {
    for (let i = 0; i < a.n; i++) {
      if (hasBits(y, x[2 * i], x[2 * i] + x[2 * i + 1] + 1)) return true;
    }
    return false;
  }
  let i = 0;
  let j = 0;
  while (i < a.n && j < b.n) {
    const endA = x[2 * i] + x[2 * i + 1];
    const endB = y[2 * j] + y[2 * j + 1];
    if (Math.min(endA, endB) >= Math.max(x[2 * i], y[2 * j])) return true;
    if (endA < endB) i++;
    else j++;
  }
  return false;
}

export const isSubset = (a, b) =>
  a.card <= b.card && andCardinality(a, b) === a.card;

export function equals(a, b) {
  if (a.card !== b.card) return false;
  if (a.type !== b.type) return andCardinality(a, b) === a.card;
  if (a.type === RUN && a.n !== b.n) return false;
  const used = a.type === ARRAY ? a.card : a.type === RUN ? 2 * a.n : WORDS;
  for (let i = 0; i < used; i++) {
    if (a.data[i] !== b.data[i]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Ranges: [lo, hi) with 0 <= lo < hi <= 65536. These may modify and return c.

export function addRangeInPlace(c, lo, hi) {
  if (c.type !== BITSET) return combineAsRuns(c, fromRange(lo, hi), OR);
  c.card += hi - lo - countRange(c.data, lo, hi);
  setBits(c.data, lo, hi);
  return finishWords(c.data, c.card);
}

export function removeRangeInPlace(c, lo, hi) {
  if (c.type !== BITSET) return andNot(c, fromRange(lo, hi));
  c.card -= countRange(c.data, lo, hi);
  clearBits(c.data, lo, hi);
  return finishWords(c.data, c.card);
}

export function flipRangeInPlace(c, lo, hi) {
  if (c.type !== BITSET) return combineAsRuns(c, fromRange(lo, hi), XOR);
  c.card += hi - lo - 2 * countRange(c.data, lo, hi);
  flipBits(c.data, lo, hi);
  return finishWords(c.data, c.card);
}

/** Adds an offset in (-65536, 65536), dropping what leaves [0, 65536). */
export function shift(c, offset) {
  if (c.type === ARRAY) {
    const lo = lowerBound(c.data, c.card, -offset);
    const hi = lowerBound(c.data, c.card, FULL - offset);
    const out = new Uint16Array(hi - lo);
    for (let i = lo; i < hi; i++) out[i - lo] = c.data[i] + offset;
    return finishArray(out, hi - lo);
  }
  const count = c.type === RUN ? c.n : countRuns(c);
  const runs = c.type === RUN ? c.data : extractRuns(c, count);
  const out = new Uint16Array(2 * count);
  let n = 0;
  for (let i = 0; i < count; i++) {
    const start = Math.max(runs[2 * i] + offset, 0);
    const last = Math.min(runs[2 * i] + runs[2 * i + 1] + offset, FULL - 1);
    if (start > last) continue;
    out[2 * n] = start;
    out[2 * n + 1] = last - start;
    n++;
  }
  return finishRuns(out, n);
}

// ---------------------------------------------------------------------------
// Order

/** Number of values < x, for x in [0, 65536]. */
export function countBelow(c, x) {
  if (c.type === ARRAY) return lowerBound(c.data, c.card, x);
  if (c.type === BITSET) return countRange(c.data, 0, x);
  let card = 0;
  for (let i = 0; i < c.n && c.data[2 * i] < x; i++) {
    card += Math.min(x - c.data[2 * i], c.data[2 * i + 1] + 1);
  }
  return card;
}

/** Number of values in [lo, hi), with 0 <= lo <= hi <= 65536. */
export function rangeCardinality(c, lo, hi) {
  if (lo >= hi) return 0;
  if (lo === 0 && hi === FULL) return c.card;
  if (c.type === BITSET) {
    // For a wide range, count the values outside it instead.
    if (hi - lo >= FULL / 2) {
      let outside = 0;
      if (lo > 0) outside += countRange(c.data, 0, lo);
      if (hi < FULL) outside += countRange(c.data, hi, FULL);
      return c.card - outside;
    }
    return countRange(c.data, lo, hi);
  }
  if (c.type === ARRAY) {
    return lowerBound(c.data, c.card, hi) - lowerBound(c.data, c.card, lo);
  }
  let card = 0;
  for (let i = 0; i < c.n; i++) {
    const start = c.data[2 * i];
    const end = start + c.data[2 * i + 1] + 1;
    if (start >= hi) break;
    if (end <= lo) continue;
    card += Math.min(end, hi) - Math.max(start, lo);
  }
  return card;
}

/** The value of rank k, for k in [0, card). */
export function select(c, k) {
  const { data } = c;
  if (c.type === ARRAY) return data[k];
  if (c.type === RUN) {
    let i = 0;
    for (; k > data[2 * i + 1]; i++) k -= data[2 * i + 1] + 1;
    return data[2 * i] + k;
  }
  let i = 0;
  for (let count; (count = popcount(data[i])) <= k; i++) k -= count;
  let w = data[i];
  for (; k > 0; k--) w &= w - 1;
  return (i << 5) | (31 - Math.clz32(w & -w));
}

/** Smallest value >= x, or -1. */
export function next(c, x) {
  const { data } = c;
  if (c.type === ARRAY) {
    const i = lowerBound(data, c.card, x);
    return i < c.card ? data[i] : -1;
  }
  if (c.type === RUN) {
    const i = findRun(data, c.n, x);
    if (i >= 0 && x - data[2 * i] <= data[2 * i + 1]) return x;
    return i + 1 < c.n ? data[2 * (i + 1)] : -1;
  }
  let i = x >>> 5;
  let w = data[i] & firstMask(x);
  while (w === 0) {
    if (++i === WORDS) return -1;
    w = data[i];
  }
  return (i << 5) | (31 - Math.clz32(w & -w));
}

/** Largest value <= x, or -1. */
export function previous(c, x) {
  const { data } = c;
  if (c.type === ARRAY) {
    const i = lowerBound(data, c.card, x + 1);
    return i > 0 ? data[i - 1] : -1;
  }
  if (c.type === RUN) {
    const i = findRun(data, c.n, x);
    return i < 0 ? -1 : Math.min(x, data[2 * i] + data[2 * i + 1]);
  }
  let i = x >>> 5;
  let w = data[i] & lastMask(x + 1);
  while (w === 0) {
    if (--i < 0) return -1;
    w = data[i];
  }
  return (i << 5) | (31 - Math.clz32(w));
}

export const minimum = (c) => next(c, 0);
export const maximum = (c) => previous(c, FULL - 1);

/**
 * Writes the values, each with `key` as its 16 most significant bits, to the
 * Uint32Array `out` from index `pos`. Returns the index after the last value.
 */
export function decode(c, key, out, pos) {
  const { data } = c;
  const high = key << 16;
  if (c.type === ARRAY) {
    for (let i = 0; i < c.card; i++) out[pos + i] = high | data[i];
    return pos + c.card;
  }
  if (c.type === RUN) {
    for (let i = 0; i < c.n; i++) {
      const start = high | data[2 * i];
      const length = data[2 * i + 1];
      for (let j = 0; j <= length; j++) out[pos++] = start + j;
    }
    return pos;
  }
  for (let i = 0; i < WORDS; i++) {
    let w = data[i] | 0;
    const base = high | (i << 5);
    while (w !== 0) {
      out[pos++] = base | (31 - Math.clz32(w & -w));
      w &= w - 1;
    }
  }
  return pos;
}

// ---------------------------------------------------------------------------
// Uncompressed bitsets

/** Number of 32-bit words that a container spans. */
export const WORDS_PER_CONTAINER = WORDS;

/** The container with the content of 2048 words, or null. Copies the words. */
export function fromWords(words) {
  const card = countWords(words);
  return finishWords(card > MAX_ARRAY && card < FULL ? words.slice() : words, card);
}

/** Sets the bits in `out`, zeros that can stop after the last value of c. */
export function writeWords(c, out) {
  if (c.type === BITSET) out.set(c.data.subarray(0, out.length));
  else orWords(out, c);
}

// ---------------------------------------------------------------------------
// Serialization. The format is little endian.

export const LITTLE_ENDIAN = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;

function swapBytes(bytes, width) {
  for (let i = 0; i < bytes.length; i += width) {
    bytes.subarray(i, i + width).reverse();
  }
}

/** Writes serializedSize(c) bytes at `pos`. */
export function write(c, out, pos) {
  const { data } = c;
  const size = serializedSize(c);
  let used = size;
  let target = pos;
  if (c.type === RUN) {
    out[pos] = c.n & 0xff;
    out[pos + 1] = c.n >>> 8;
    used -= 2;
    target += 2;
  }
  out.set(new Uint8Array(data.buffer, data.byteOffset, used), target);
  if (!LITTLE_ENDIAN) {
    swapBytes(out.subarray(target, target + used), data.BYTES_PER_ELEMENT);
  }
}

/** Copies bytes to a new typed array. */
function load(bytes, pos, size, Type) {
  const copy = bytes.slice(pos, pos + size);
  if (!LITTLE_ENDIAN) swapBytes(copy, Type.BYTES_PER_ELEMENT);
  return new Type(copy.buffer);
}

// The read functions expect the caller to have checked that there are enough
// bytes. They return a string that describes the problem if data is invalid.

export function readArray(bytes, pos, card) {
  const data = load(bytes, pos, 2 * card, Uint16Array);
  for (let i = 1; i < card; i++) {
    if (data[i - 1] >= data[i]) return "array container is not sorted";
  }
  return makeArray(data, card);
}

export function readBitset(bytes, pos, card) {
  const words = load(bytes, pos, BITSET_BYTES, Uint32Array);
  if (countWords(words) !== card) return "bitset container has the wrong cardinality";
  return makeBitset(words, card);
}

export function readRuns(bytes, pos, n, card) {
  if (n === 0) return "run container is empty";
  const data = load(bytes, pos, 4 * n, Uint16Array);
  let out = 0;
  let end = -1; // of the previous run, exclusive
  let count = 0;
  for (let i = 0; i < n; i++) {
    const start = data[2 * i];
    const length = data[2 * i + 1];
    if (start < end) return "run container is not sorted";
    if (start + length >= FULL) return "run container exceeds 16 bits";
    count += length + 1;
    if (start === end) {
      // adjacent runs are unusual, but they are not ambiguous: merge them
      data[2 * out - 1] += length + 1;
    } else {
      data[2 * out] = start;
      data[2 * out + 1] = length;
      out++;
    }
    end = start + length + 1;
  }
  if (count !== card) return "run container has the wrong cardinality";
  const c = makeRun(data, out, card);
  // valid, but the specification recommends that we do not write it back
  return out > MAX_RUNS ? runToNonRun(c) : c;
}
