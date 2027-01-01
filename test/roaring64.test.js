import assert from "node:assert/strict";
import test from "node:test";
import { RoaringBitmap32, RoaringBitmap64, RoaringFormatError } from "../src/index.js";
import { checkInvariants, makeRandom, randomValues } from "./helpers.js";

const MAX = 2n ** 64n - 1n;
const HIGHS = [0, 1, 2, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff];

function randomValues64(random, maxBuckets = 3) {
  const out = [];
  const start = random(HIGHS.length);
  const highs = [];
  for (let i = random(maxBuckets + 1); i > 0; i--) highs.push(HIGHS[(start + i) % HIGHS.length]);
  for (const high of highs.sort((a, b) => a - b)) {
    for (const x of randomValues(random, 1)) out.push((BigInt(high) << 32n) | BigInt(x));
  }
  return out;
}

function check(bitmap, expected) {
  bitmap._keys.forEach((key, i) => {
    assert.ok(i === 0 || bitmap._keys[i - 1] < key);
    assert.ok(!bitmap._bitmaps[i].isEmpty());
    checkInvariants(bitmap._bitmaps[i]);
  });
  assert.equal(bitmap.size, BigInt(expected.length));
  const actual = bitmap.toBigUint64Array();
  for (let i = 0; i < expected.length; i++) {
    if (actual[i] !== expected[i]) assert.equal(actual[i], expected[i], `at ${i}`);
  }
}

const build = (random, values) => {
  const b = new RoaringBitmap64(values);
  if (random(2)) b.runOptimize();
  return b;
};

test("basic use", () => {
  const b = new RoaringBitmap64([MAX, 1n, 2 ** 40, 7]);
  assert.deepEqual([...b], [1n, 7n, 2n ** 40n, MAX]);
  assert.ok(b.has(7) && b.has(7n) && b.has(2 ** 40) && b.has(MAX));
  assert.ok(!b.has(-1n) && !b.has(2n ** 64n) && !b.has(1.5) && !b.has(2 ** 60));
  assert.equal(b.delete(2n ** 40n), true);
  assert.equal(b.delete(2n ** 40n), false);
  assert.equal(b.toString(), `RoaringBitmap64({1, 7, ${MAX}})`);
  for (const x of [-1, -1n, 2n ** 64n, 2 ** 53, 0.5, "1"]) {
    assert.throws(() => b.add(x), RangeError);
  }
  assert.throws(() => b.or(new RoaringBitmap32()), TypeError);
  assert.deepEqual(RoaringBitmap64.fromBitmap32(RoaringBitmap32.of(3)).toArray(), [3n]);
  b.clear();
  assert.ok(b.isEmpty() && b.size === 0n && b.minimum() === undefined);
});

test("set operations", () => {
  const random = makeRandom(21);
  const operations = {
    and: (x, y) => x && y,
    or: (x, y) => x || y,
    xor: (x, y) => x !== y,
    andNot: (x, y) => x && !y,
  };
  for (let round = 0; round < 40; round++) {
    const va = randomValues64(random);
    const vb = randomValues64(random);
    const a = build(random, va);
    const b = build(random, vb);
    const inA = new Set(va);
    const inB = new Set(vb);
    const all = BigUint64Array.from(new Set([...va, ...vb])).sort();
    for (const [name, keep] of Object.entries(operations)) {
      const expected = all.filter((x) => keep(inA.has(x), inB.has(x)));
      const result = a[name](b);
      check(result, expected);
      assert.equal(a[`${name}Cardinality`](b), BigInt(expected.length));
      const copy = a.clone();
      check(copy[`${name}InPlace`](b), expected);
      assert.ok(copy.equals(result));
      result.flipRange(0, 100000);
      copy.flipRange(0, 100000);
      check(a, va);
      check(b, vb);
      const self = a.clone();
      check(self[`${name}InPlace`](self), va.filter(() => keep(true, true)));
    }
    const common = va.filter((x) => inB.has(x)).length;
    assert.equal(a.intersects(b), common > 0);
    assert.equal(a.isSubsetOf(b), common === va.length);
    assert.ok(a.and(b).isSubsetOf(b));
    check(RoaringBitmap64.orMany([a, b, a]), a.or(b).toArray());
    check(RoaringBitmap64.andMany([a, b, a]), a.and(b).toArray());
    check(RoaringBitmap64.xorMany([a, b, a]), vb);
  }
});

test("order and iteration", () => {
  const random = makeRandom(22);
  for (let round = 0; round < 40; round++) {
    const values = randomValues64(random);
    const b = build(random, values);
    assert.equal(b.minimum(), values[0]);
    assert.equal(b.maximum(), values[values.length - 1]);
    for (let i = 0; i < 20; i++) {
      const near = values.length > 0 ? values[random(values.length)] : 0n;
      const x = BigInt.asUintN(64, [near, near + 1n, near - 1n, BigInt(random(2 ** 32)) << 32n, MAX][random(5)]);
      let below = values.findIndex((y) => y > x);
      if (below < 0) below = values.length;
      const from = below > 0 && values[below - 1] === x ? below - 1 : below;
      assert.equal(b.rank(x), BigInt(below));
      assert.equal(b.nextValue(x), values[from]);
      assert.equal(b.previousValue(x), values[below - 1]);
      const position = random(values.length + 1);
      assert.equal(b.select(position), values[position]);
      assert.equal(b.values(x).next().value, values[from]);
      assert.equal(b.valuesReversed(x).next().value, values[below - 1]);
    }
    assert.ok([...b].every((x, i) => x === values[i]));
    assert.ok([...b.valuesReversed()].reverse().every((x, i) => x === values[i]));
    // two iterators at once
    const other = b.values();
    for (const x of b) if (other.next().value !== x) assert.fail();
    assert.deepEqual(other.next(), { value: undefined, done: true });
  }
});

test("ranges across buckets", () => {
  const base = 2n ** 33n;
  const b = RoaringBitmap64.fromRange(base - 3n, base + 100000n);
  assert.equal(b.size, 100003n);
  assert.equal(b.minimum(), base - 3n);
  assert.ok(b.hasRange(base - 3n, base + 100000n) && !b.hasRange(base - 4n, base));
  assert.ok(b.intersectsRange(0, base) && !b.intersectsRange(0, base - 3n));
  b.removeRange(base - 1n, base + 1n);
  assert.deepEqual(b.toArray().slice(0, 4), [base - 3n, base - 2n, base + 1n, base + 2n]);
  b.flipRange(base - 4n, base + 2n);
  assert.deepEqual(b.toArray().slice(0, 4), [base - 4n, base - 1n, base, base + 2n]);
  assert.equal(b.rangeCardinality(base, base + 10n), 9n);
  assert.equal(b.rangeCardinality(0, 2n ** 64n), b.size);
  assert.equal(b.rangeCardinality(base + 100000n, 2n ** 64n), 0n);
  b.removeRange(0, 2n ** 64n);
  assert.ok(b.isEmpty());
  b.addRange(MAX - 1n, 2n ** 64n);
  assert.deepEqual(b.toArray(), [MAX - 1n, MAX]);
  assert.ok(b.hasRange(MAX - 1n, 2n ** 64n));
  assert.throws(() => b.addRange(0, 2n ** 64n + 1n), RangeError);
});

test("offsets", () => {
  const random = makeRandom(23);
  const offsets = [0n, 1n, -1n, 65536n, 2n ** 32n, -(2n ** 32n), 2n ** 32n - 5n, 2n ** 63n, -(2n ** 63n), MAX, -MAX, 2n ** 70n];
  for (let round = 0; round < 40; round++) {
    const values = randomValues64(random, 2);
    const offset = offsets[random(offsets.length)];
    check(
      build(random, values).addOffset(offset),
      values.map((x) => x + offset).filter((x) => x >= 0n && x <= MAX),
    );
  }
});

test("serialization", () => {
  const random = makeRandom(24);
  for (let round = 0; round < 40; round++) {
    const values = randomValues64(random);
    const b = build(random, values);
    const bytes = b.serialize();
    assert.equal(bytes.length, b.serializedSize());
    const copy = RoaringBitmap64.deserialize(bytes);
    check(copy, values);
    assert.ok(copy.equals(b));
    assert.ok(Buffer.from(copy.serialize()).equals(bytes));
    const padded = Buffer.concat([Buffer.alloc(5, 1), bytes, Buffer.alloc(3, 1)]);
    const { bitmap, end } = RoaringBitmap64.deserializeAt(padded, 5);
    assert.ok(bitmap.equals(b) && end === bytes.length + 5);
    for (let i = 0; i < 10; i++) {
      assert.throws(
        () => RoaringBitmap64.deserialize(bytes.subarray(0, random(bytes.length))),
        RoaringFormatError,
      );
    }
  }
  // the keys must be sorted, but empty 32-bit bitmaps are ignored
  const empty = [0x3a, 0x30, 0, 0, 0, 0, 0, 0];
  const make = (...keys) =>
    Uint8Array.from([keys.length, 0, 0, 0, 0, 0, 0, 0, ...keys.flatMap((k) => [k, 0, 0, 0, ...empty])]);
  assert.ok(RoaringBitmap64.deserialize(make(1, 2)).isEmpty());
  assert.throws(() => RoaringBitmap64.deserialize(make(1, 1)), /sorted/);
});
