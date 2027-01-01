import assert from "node:assert/strict";
import test from "node:test";
import { RoaringBitmap32, RoaringFormatError } from "../src/index.js";
import { build, checkValues, makeRandom, randomValues } from "./helpers.js";

const TOP = 0xffffffff;

test("basic use", () => {
  const b = new RoaringBitmap32([5, 1, TOP, 5]);
  assert.deepEqual([...b], [1, 5, TOP]);
  assert.equal(b.add(7), b);
  assert.equal(b.delete(1), true);
  assert.equal(b.delete(1), false);
  assert.equal(b.delete(100000), false);
  assert.ok(b.has(TOP) && !b.has(1) && !b.has(-1) && !b.has(1.5) && !b.has("5") && !b.has(5n));
  assert.equal(b.toString(), `RoaringBitmap32({5, 7, ${TOP}})`);
  assert.deepEqual(RoaringBitmap32.of(3, 2).toArray(), [2, 3]);
  b.clear();
  assert.ok(b.isEmpty() && b.size === 0 && b.minimum() === undefined);
  assert.ok(b.maximum() === undefined && b.select(0) === undefined);
  assert.deepEqual([...b], []);
  assert.deepEqual([...b.valuesReversed()], []);
});

test("invalid arguments", () => {
  const b = new RoaringBitmap32();
  for (const x of [-1, 2 ** 32, 1.5, NaN, "1", 1n, undefined]) {
    assert.throws(() => b.add(x), RangeError);
    assert.throws(() => b.addRange(x === 2 ** 32 ? x + 1 : x, 5), RangeError);
  }
  assert.throws(() => b.or([1]), TypeError);
  assert.throws(() => b.andCardinality(new Set()), TypeError);
  assert.throws(() => RoaringBitmap32.andMany([]), TypeError);
  assert.throws(() => RoaringBitmap32.fromWords(new Uint8Array(4)), TypeError);
  assert.throws(() => RoaringBitmap32.deserialize("abc"), TypeError);
  assert.ok(b.isEmpty());
});

test("the whole universe", () => {
  const b = RoaringBitmap32.fromRange(0, 2 ** 32);
  assert.equal(b.size, 2 ** 32);
  assert.equal(b.rank(TOP), 2 ** 32);
  assert.equal(b.select(TOP), TOP);
  assert.equal(b.maximum(), TOP);
  assert.ok(b.hasRange(0, 2 ** 32));
  const copy = RoaringBitmap32.deserialize(b.serialize());
  assert.ok(copy.equals(b));
  assert.ok(b.flipRange(0, 2 ** 32).isEmpty());
});

test("random insertions and deletions", () => {
  const random = makeRandom(1);
  for (let round = 0; round < 40; round++) {
    const reference = new Set(randomValues(random, 2));
    const b = build(random, [...reference].sort((x, y) => x - y));
    const near = [...reference].slice(0, 5000);
    // enough to change the type of some containers
    const removing = random(3);
    for (let i = 0; i < 6000; i++) {
      const base = near.length > 0 ? near[random(near.length)] : random(70000);
      const x = Math.min(Math.max(base + random(5) - 2, 0), TOP);
      if (random(3) >= removing) {
        const size = b.size;
        b.add(x);
        assert.equal(b.size - size, reference.has(x) ? 0 : 1);
        reference.add(x);
      } else {
        assert.equal(b.delete(x), reference.delete(x));
      }
      assert.equal(b.has(x), reference.has(x));
    }
    checkValues(b, Uint32Array.from(reference).sort());
  }
});

test("run containers with too many runs are converted", () => {
  const b = RoaringBitmap32.fromRange(0, 65536);
  for (let x = 1; x < 65536; x += 2) b.delete(x);
  checkValues(b, Uint32Array.from({ length: 32768 }, (_, i) => 2 * i));
  const c = RoaringBitmap32.fromRange(65535, 65536);
  for (let x = 0; x < 20000; x += 2) c.add(x);
  assert.equal(c.size, 10001);
  assert.equal(c.statistics().runContainers, 0);
});

test("removing all of the values", () => {
  const random = makeRandom(2);
  for (let round = 0; round < 10; round++) {
    const values = randomValues(random, 1);
    const b = build(random, values);
    for (const x of values) assert.ok(b.delete(x));
    assert.ok(b.isEmpty());
  }
});

/** Merges sorted values, keeping x if keep(x is in a, x is in b). */
const filterSorted = (a, b, keep) => {
  const out = [];
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    const x = Math.min(a[i] ?? Infinity, b[j] ?? Infinity);
    const inA = a[i] === x;
    const inB = b[j] === x;
    if (keep(inA, inB)) out.push(x);
    if (inA) i++;
    if (inB) j++;
  }
  return out;
};

test("set operations", () => {
  const random = makeRandom(3);
  const operations = {
    and: (x, y) => x && y,
    or: (x, y) => x || y,
    xor: (x, y) => x !== y,
    andNot: (x, y) => x && !y,
  };
  for (let round = 0; round < 150; round++) {
    const va = randomValues(random, 3);
    // sometimes very similar
    const vb = random(5) === 0 ? va.filter(() => random(50) > 0) : randomValues(random, 3);
    const a = build(random, va);
    const b = build(random, vb);
    for (const [name, keep] of Object.entries(operations)) {
      const expected = filterSorted(va, vb, keep);
      const result = a[name](b);
      checkValues(result, expected);
      assert.equal(a[`${name}Cardinality`](b), expected.length);
      const copy = a.clone();
      assert.equal(copy[`${name}InPlace`](b), copy);
      checkValues(copy, expected);
      assert.ok(copy.equals(result) && result.equals(copy));
      // the results do not share memory with the inputs
      for (const x of [...result].slice(0, 20)) result.delete(x), copy.delete(x);
      result.flipRange(0, 200000);
      copy.flipRange(0, 200000);
      checkValues(a, va);
      checkValues(b, vb);
    }
    const common = filterSorted(va, vb, operations.and).length;
    assert.equal(a.intersects(b), common > 0);
    assert.equal(a.isSubsetOf(b), common === va.length);
    assert.equal(b.isSubsetOf(a), common === vb.length);
    assert.equal(a.equals(b), common === va.length && common === vb.length);
    if (va.length + vb.length > 0) {
      assert.equal(a.jaccard(b), common / (va.length + vb.length - common));
    }
  }
});

test("intersects of mixed container types", () => {
  const array = new RoaringBitmap32(Array.from({ length: 4096 }, (_, i) => i * 16));
  const bitset = new RoaringBitmap32(Array.from({ length: 32768 }, (_, i) => i * 2));
  const runs = RoaringBitmap32.fromRange(100, 200).addRange(1000, 2000);
  const otherRuns = RoaringBitmap32.fromRange(150, 180).addRange(5000, 5010);
  const odds = new RoaringBitmap32(Array.from({ length: 4096 }, (_, i) => i * 16 + 1));
  const farRuns = RoaringBitmap32.fromRange(70000, 70100).addRange(80000, 80100);
  const pairs = [
    [array, bitset, true],
    [bitset, array, true],
    [array, runs, true],
    [runs, array, true],
    [bitset, runs, true],
    [runs, bitset, true],
    [runs, otherRuns, true],
    [otherRuns, runs, true],
    [array, odds, false],
    [odds, array, false],
    [bitset, odds, false],
    [odds, bitset, false],
    [runs, farRuns, false],
    [farRuns, runs, false],
    [array, farRuns, false],
    [bitset, farRuns, false],
  ];
  for (const [a, b, expected] of pairs) {
    assert.equal(a.intersects(b), expected);
    assert.equal(a.intersects(b), a.andCardinality(b) > 0);
  }
});

test("operations of a bitmap with itself", () => {
  const random = makeRandom(4);
  for (let round = 0; round < 20; round++) {
    const values = randomValues(random);
    const b = build(random, values);
    checkValues(b.orInPlace(b), values);
    checkValues(b.andInPlace(b), values);
    checkValues(b.clone().addMany(b), values);
    assert.ok(b.clone().equals(b) && b.isSubsetOf(b));
    const c = b.clone();
    assert.ok(c.xorInPlace(c).isEmpty());
    assert.ok(b.andNotInPlace(b).isEmpty());
  }
});

test("operations on many bitmaps", () => {
  const random = makeRandom(5);
  for (let round = 0; round < 25; round++) {
    const list = Array.from({ length: 1 + random(6) }, () =>
      build(random, randomValues(random)),
    );
    const fold = (name) => list.slice(1).reduce((x, y) => x[name](y), list[0]);
    checkValues(RoaringBitmap32.orMany(list), fold("or").toUint32Array());
    checkValues(RoaringBitmap32.andMany(list), fold("and").toUint32Array());
    checkValues(RoaringBitmap32.xorMany(list), fold("xor").toUint32Array());
  }
  assert.ok(RoaringBitmap32.orMany([]).isEmpty());
});

test("ranges", () => {
  const random = makeRandom(6);
  const update = (values, lo, hi, middle) => {
    const list = values.filter((x) => x < lo || x >= hi);
    return Float64Array.from([...list, ...middle]).sort();
  };
  for (let round = 0; round < 120; round++) {
    const values = randomValues(random, 3);
    const b = build(random, values);
    const base = random(4) === 0 ? 2 ** 32 - 200000 : random(150000);
    const lo = random(3) === 0 ? Math.floor(base / 65536) * 65536 : base;
    const hi = Math.min(lo + [0, 1, 40, 5000, 65536, 150000][random(6)], 2 ** 32);
    const inside = new Set(values.filter((x) => x >= lo && x < hi));
    const range = Array.from({ length: hi - lo }, (_, i) => lo + i);
    assert.equal(b.rangeCardinality(lo, hi), inside.size);
    assert.equal(b.hasRange(lo, hi), inside.size === hi - lo);
    assert.equal(b.intersectsRange(lo, hi), inside.size > 0);
    const wide = Array.from(values);
    checkValues(b.clone().addRange(lo, hi), update(wide, lo, hi, range));
    checkValues(b.clone().removeRange(lo, hi), update(wide, lo, hi, []));
    checkValues(
      b.clone().flipRange(lo, hi),
      update(wide, lo, hi, range.filter((x) => !inside.has(x))),
    );
    checkValues(b, values);
  }
});

test("rangeCardinality at container boundaries", () => {
  const bitset = new RoaringBitmap32(Array.from({ length: 32768 }, (_, i) => i * 2));
  assert.equal(bitset.rangeCardinality(0, 32), 16);
  assert.equal(bitset.rangeCardinality(65472, 65504), 16);
  assert.equal(bitset.rangeCardinality(0, 65536), 32768);
  assert.equal(bitset.rangeCardinality(1, 65535), 32767);
  assert.equal(bitset.rangeCardinality(65535, 65536), 0);

  const many = new RoaringBitmap32(Array.from({ length: 10000 }, (_, i) => i * 65536));
  const last = 9999 * 65536;
  assert.equal(many.rangeCardinality(last, last + 32), 1);
  assert.equal(many.rangeCardinality(0, 2 ** 32), 10000);
  assert.equal(many.rangeCardinality(65536, last), 9998);
  assert.equal(many.rangeCardinality(last + 1, 2 ** 32), 0);

  const spanning = RoaringBitmap32.fromRange(65530, 65540);
  assert.equal(spanning.rangeCardinality(65530, 65540), 10);
  assert.equal(spanning.rangeCardinality(65535, 65537), 2);
  assert.equal(spanning.rangeCardinality(0, 2 ** 32), 10);
  assert.equal(spanning.rangeCardinality(10, 10), 0);
  assert.equal(spanning.rangeCardinality(20, 10), 0);
});

test("order: rank, select, neighbors and iteration", () => {
  const random = makeRandom(7);
  for (let round = 0; round < 60; round++) {
    const values = randomValues(random);
    const b = build(random, values);
    assert.equal(b.minimum(), values[0]);
    assert.equal(b.maximum(), values[values.length - 1]);
    assert.equal(b.select(values.length), undefined);
    assert.equal(b.select(-1), undefined);
    for (let i = 0; i < 30; i++) {
      const near = values.length > 0 && random(4) > 0 ? values[random(values.length)] : 0;
      const x = [near, near + 1, near - 1, random(2 ** 32), 0, TOP][random(6)] >>> 0;
      let below = values.findIndex((y) => y > x);
      if (below < 0) below = values.length;
      const from = below > 0 && values[below - 1] === x ? below - 1 : below;
      assert.equal(b.rank(x), below);
      assert.equal(b.nextValue(x), values[from]);
      assert.equal(b.previousValue(x), values[below - 1]);
      const position = random(values.length + 1);
      assert.equal(b.select(position), values[position]);
      const take = (iterator) =>
        Array.from({ length: 5 }, () => iterator.next().value);
      assert.deepEqual(
        take(b.values(x)),
        Array.from({ length: 5 }, (_, k) => values[from + k]),
      );
      assert.deepEqual(
        take(b.valuesReversed(x)),
        Array.from({ length: 5 }, (_, k) => values[below - 1 - k]),
      );
    }
    assert.ok(Buffer.from(Uint32Array.from(b).buffer).equals(Buffer.from(values.buffer)));
    const reversed = Uint32Array.from(b.valuesReversed()).reverse();
    assert.ok(Buffer.from(reversed.buffer).equals(Buffer.from(values.buffer)));
    let count = 0;
    b.forEach((x) => (count += x === values[count] ? 1 : 0));
    assert.equal(count, values.length);
  }
});

test("offsets", () => {
  const random = makeRandom(8);
  const offsets = [0, 1, -1, 65536, -65536, 100000, -70001, 2 ** 31, -(2 ** 31), 2 ** 32, 2 ** 40, -(2 ** 40)];
  for (let round = 0; round < 60; round++) {
    const values = randomValues(random);
    const b = build(random, values);
    const offset = random(3) ? offsets[random(offsets.length)] : random(200000) - 100000;
    const expected = Array.from(values, (x) => x + offset).filter((x) => x >= 0 && x <= TOP);
    checkValues(b.addOffset(offset), expected);
  }
  assert.throws(() => new RoaringBitmap32().addOffset(0.5), RangeError);
});

test("serialization round trips", () => {
  const random = makeRandom(9);
  for (let round = 0; round < 80; round++) {
    const values = randomValues(random, 6);
    const b = build(random, values);
    const bytes = b.serialize();
    assert.equal(bytes.length, b.serializedSize());
    const copy = RoaringBitmap32.deserialize(bytes);
    checkValues(copy, values);
    assert.ok(copy.equals(b));
    assert.ok(Buffer.from(copy.serialize()).equals(bytes));

    // unaligned, surrounded by other data
    const padded = new Uint8Array(bytes.length + 8).fill(0xff);
    padded.set(bytes, 3);
    const { bitmap, end } = RoaringBitmap32.deserializeAt(padded, 3);
    assert.equal(end, bytes.length + 3);
    assert.ok(bitmap.equals(b));
    // the result does not depend on the source
    const shared = RoaringBitmap32.deserialize(Buffer.from(padded.buffer, 3));
    padded.fill(0);
    checkValues(shared, values);
    assert.ok(RoaringBitmap32.deserialize(bytes.buffer).equals(b));
    assert.ok(RoaringBitmap32.deserialize(new DataView(bytes.buffer)).equals(b));

    const removed = b.clone();
    assert.equal(removed.removeRunCompression(), b.statistics().runContainers > 0);
    checkValues(removed, values);
    assert.ok(removed.equals(b));
    checkValues(b.shrinkToFit(), values);
  }
});

test("truncated and corrupted data", () => {
  const random = makeRandom(10);
  for (let round = 0; round < 60; round++) {
    const bytes = build(random, randomValues(random, 5)).serialize();
    for (let i = 0; i < 20; i++) {
      const cut = random(4) ? random(bytes.length) : random(Math.min(40, bytes.length));
      assert.throws(() => RoaringBitmap32.deserialize(bytes.slice(0, cut)), RoaringFormatError);
      const corrupted = bytes.slice();
      corrupted[random(2) ? random(bytes.length) : random(Math.min(60, bytes.length))] ^= 1 << random(8);
      try {
        const b = RoaringBitmap32.deserialize(corrupted);
        checkValues(b, b.toUint32Array()); // still well formed
      } catch (error) {
        assert.ok(error instanceof RoaringFormatError, error);
      }
    }
  }
  assert.throws(() => RoaringBitmap32.deserializeAt(new Uint8Array(8), 100), RoaringFormatError);
  assert.throws(() => RoaringBitmap32.deserializeAt(new Uint8Array(8), -1), RangeError);
});

test("the example of the format specification", () => {
  const b = new RoaringBitmap32([5, 10, 1000]).addRange(131072, 131172);
  assert.equal(
    Buffer.from(b.serialize()).toString("hex"),
    "3b30010002000002000200630005000a00e803010000006300",
  );
});

test("adjacent runs are merged, and any number of runs is accepted", () => {
  const make = (runs, card) => {
    const bytes = new Uint8Array(11 + 4 * runs.length);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, 12347, true);
    bytes[4] = 1;
    [0, card - 1, runs.length, ...runs.flat()].forEach((x, i) =>
      view.setUint16(5 + 2 * i, x, true),
    );
    return bytes;
  };
  const b = RoaringBitmap32.deserialize(make([[1, 1], [3, 0], [10, 0]], 4));
  checkValues(b, [1, 2, 3, 10]);
  assert.ok(b.equals(RoaringBitmap32.of(1, 2, 3, 10)));
  const many = Array.from({ length: 32768 }, (_, i) => [2 * i, 0]);
  const c = RoaringBitmap32.deserialize(make(many, 32768));
  assert.equal(c.size, 32768);
  assert.ok(c.has(65534) && !c.has(1));
  c.add(1);
  checkValues(c, c.toUint32Array());
  assert.throws(() => RoaringBitmap32.deserialize(make([[5, 1], [6, 0]], 3)), /sorted/);
  assert.throws(() => RoaringBitmap32.deserialize(make([[65535, 1]], 2)), /16 bits/);
  assert.throws(() => RoaringBitmap32.deserialize(make([], 1)), /empty/);
  assert.throws(() => RoaringBitmap32.deserialize(make([[5, 1]], 3)), /cardinality/);
});
