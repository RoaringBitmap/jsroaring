import assert from "node:assert/strict";
import { RoaringBitmap32 } from "../src/index.js";

/** A small deterministic generator, so that failures can be reproduced. */
export function makeRandom(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return (n) => Math.floor(next() * n);
}

/** Values in [0, 65536) with one of the shapes that containers care about. */
export function randomShape(random) {
  const out = new Set();
  const addRange = (lo, hi) => {
    for (let x = lo; x < Math.min(hi, 65536); x++) out.add(x);
  };
  switch (random(9)) {
    case 0: // a few values, often at the ends
      if (random(2)) out.add(0);
      if (random(2)) out.add(65535);
      for (let i = random(20); i >= 0; i--) out.add(random(65536));
      break;
    case 1: // around the limit between arrays and bitsets
      for (const n = 4094 + random(5); out.size < n; ) out.add(random(65536));
      break;
    case 2: // dense
      for (let i = 0; i < 65536; i++) if (random(4)) out.add(i);
      break;
    case 3: // full, or almost
      addRange(random(2), 65536 - random(2));
      if (random(2)) out.delete(random(65536));
      break;
    case 4: // a few long runs
      for (let i = random(10); i >= 0; i--) {
        const lo = random(65536);
        addRange(lo, lo + random(10000) + 1);
      }
      break;
    case 5: { // many short runs, around the 2047 limit
      const step = 32 + random(2);
      for (let i = random(10); i < 65536; i += step) addRange(i, i + 1 + random(4));
      break;
    }
    case 6: // alternating values: the largest number of runs
      for (let i = random(2); i < 65536; i += 2) out.add(i);
      break;
    case 7: { // runs aligned on words
      for (let i = 0; i < 65536; i += 32) if (random(3)) addRange(i, i + 32);
      break;
    }
    default: // moderate array
      for (let i = random(3000); i >= 0; i--) out.add(random(8000));
  }
  return out;
}

const KEYS = [0, 1, 2, 3, 0x7fff, 0x8000, 0xfffe, 0xffff];

/** A sorted array of random 32-bit values over a few containers. */
export function randomValues(random, maxContainers = 4) {
  const out = [];
  const start = random(KEYS.length);
  for (let i = random(maxContainers + 1); i > 0; i--) {
    const key = KEYS[(start + i) % KEYS.length];
    for (const x of randomShape(random)) out.push(key * 65536 + x);
  }
  return Uint32Array.from(out).sort();
}

/** Builds a bitmap from sorted values with a random mix of container types. */
export function build(random, values) {
  const bitmap = new RoaringBitmap32(values);
  if (random(2)) bitmap.runOptimize();
  return bitmap;
}

const POPCOUNT = (x) => {
  let count = 0;
  for (; x !== 0; x &= x - 1) count++;
  return count;
};

/** Checks the invariants of the containers. */
export function checkInvariants(bitmap) {
  assert.equal(bitmap._keys.length, bitmap._containers.length);
  bitmap._keys.forEach((key, i) => {
    assert.ok(key >= 0 && key < 65536 && (i === 0 || bitmap._keys[i - 1] < key));
    const c = bitmap._containers[i];
    assert.ok(c.card > 0 && c.card <= 65536);
    if (c.type === 1) {
      assert.ok(c.card <= 4096 && c.card <= c.data.length);
      for (let j = 1; j < c.card; j++) assert.ok(c.data[j - 1] < c.data[j]);
    } else if (c.type === 2) {
      assert.ok(c.card > 4096 && c.data.length === 2048);
      assert.equal(c.data.reduce((sum, w) => sum + POPCOUNT(w | 0), 0), c.card);
    } else {
      assert.equal(c.type, 3);
      assert.ok(c.n > 0 && c.n <= 2047 && 2 * c.n <= c.data.length);
      let end = -1;
      let card = 0;
      for (let j = 0; j < c.n; j++) {
        assert.ok(c.data[2 * j] > end);
        end = c.data[2 * j] + c.data[2 * j + 1] + 1;
        assert.ok(end <= 65536);
        card += c.data[2 * j + 1] + 1;
      }
      assert.equal(card, c.card);
    }
  });
}

/** Checks a bitmap against the expected sorted values. */
export function checkValues(bitmap, expected) {
  checkInvariants(bitmap);
  assert.equal(bitmap.size, expected.length);
  const actual = bitmap.toUint32Array();
  // much faster than deepEqual
  for (let i = 0; i < expected.length; i++) {
    if (actual[i] !== expected[i]) assert.equal(actual[i], expected[i], `at ${i}`);
  }
}
