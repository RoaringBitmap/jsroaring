// Conversions from and to FastBitSet.js and TypedFastBitSet.js.
import assert from "node:assert/strict";
import test from "node:test";
import FastBitSet from "fastbitset";
import { TypedFastBitSet } from "typedfastbitset";
import { RoaringBitmap32 } from "../src/index.js";
import { build, checkValues, makeRandom, randomShape } from "./helpers.js";

for (const [name, BitSet] of Object.entries({ FastBitSet, TypedFastBitSet })) {
  test(`${name}: import and export`, () => {
    const random = makeRandom(31);
    for (let round = 0; round < 60; round++) {
      const values = [];
      for (let key = 0; key < 4; key++) {
        if (random(3) > 0) for (const x of randomShape(random)) values.push(key * 65536 + x);
      }
      values.sort((x, y) => x - y);
      const expected = new BitSet(values);
      const bitmap = build(random, values);

      const imported = RoaringBitmap32.fromWords(expected.words);
      checkValues(imported, values);
      assert.ok(imported.equals(bitmap));

      const exported = BitSet.fromWords(bitmap.toWords());
      assert.equal(exported.size(), values.length);
      assert.ok(exported.equals(expected) && expected.equals(exported));
      assert.equal(exported.intersection_size(expected), values.length);

      // the bitmaps and the bitsets are independent, and remain usable
      exported.add(300000);
      expected.add(300001);
      assert.ok(exported.has(300000) && exported.size() === values.length + 1);
      imported.add(300002);
      checkValues(bitmap, values);
      assert.equal(expected.has(300002), false);
    }
  });

  test(`${name}: empty sets`, () => {
    assert.ok(RoaringBitmap32.fromWords(new BitSet().words).isEmpty());
    const empty = BitSet.fromWords(new RoaringBitmap32().toWords());
    assert.ok(empty.isEmpty());
    empty.add(100);
    assert.deepEqual(empty.array(), [100]);
  });
}

test("words can be signed or unsigned", () => {
  const values = [0, 31, 63];
  for (const words of [
    [-2147483647, -2147483648],
    [0x80000001, 0x80000000],
    Int32Array.of(-2147483647, -2147483648),
    Uint32Array.of(0x80000001, 0x80000000),
    new Uint32Array([7, 0x80000001, 0x80000000]).subarray(1),
  ]) {
    checkValues(RoaringBitmap32.fromWords(words), values);
  }
  assert.deepEqual([...RoaringBitmap32.of(...values).toWords()], [0x80000001, 0x80000000]);
});

test("large values", () => {
  const b = RoaringBitmap32.of(3, 2 ** 31, 2 ** 31 + 100);
  const words = b.toWords();
  assert.equal(words.length, 2 ** 26 + 4);
  assert.ok(RoaringBitmap32.fromWords(words).equals(b));
});
