// Usage: npm run benchmark
import FastBitSet from "fastbitset";
import { TypedFastBitSet } from "typedfastbitset";
import { RoaringBitmap32, RoaringBitmap64 } from "../src/index.js";
import { makeRandom } from "../test/helpers.js";

let sink = 0;

/** Prints the median time of a function, after a warm-up. */
function bench(name, f) {
  const times = [];
  const begin = performance.now();
  while (times.length < 10 || performance.now() - begin < 400) {
    const start = performance.now();
    sink += Number(f());
    times.push(performance.now() - start);
  }
  const late = times.slice(times.length >> 1).sort((x, y) => x - y);
  const median = late[late.length >> 1] * 1000;
  console.log(`  ${name.padEnd(44)} ${median.toFixed(1).padStart(10)} us`);
}

const N = 1000000;
for (const [title, universe] of [["dense", 4 * N], ["sparse", 1000 * N]]) {
  const random = makeRandom(1);
  const x = Uint32Array.from({ length: N }, () => random(universe));
  const y = Uint32Array.from({ length: N }, () => random(universe));
  const a = new RoaringBitmap32(x);
  const b = new RoaringBitmap32(y);
  const sorted = a.toUint32Array();
  console.log(`${title}: 2 bitmaps, ${N} random values in [0, ${universe})`);
  console.log(`  ${(a.serializedSize() * 8 / a.size).toFixed(1)} bits per value`);
  bench("build, random order", () => new RoaringBitmap32(x).size);
  bench("build, sorted", () => new RoaringBitmap32(sorted).size);
  bench("build a Set, sorted", () => new Set(sorted).size);
  bench("and", () => a.and(b).size);
  bench("or", () => a.or(b).size);
  bench("xor", () => a.xor(b).size);
  bench("andNot", () => a.andNot(b).size);
  bench("andCardinality", () => a.andCardinality(b));
  bench("1000000 x has", () => {
    let count = 0;
    for (let i = 0; i < y.length; i++) if (a.has(y[i])) count++;
    return count;
  });
  bench("iterate", () => {
    let sum = 0;
    for (const v of a) sum += v;
    return sum;
  });
  bench("toUint32Array", () => a.toUint32Array().length);
  bench("serialize", () => a.serialize().length);
  const bytes = a.serialize();
  bench("deserialize", () => RoaringBitmap32.deserialize(bytes).size);
  const a64 = RoaringBitmap64.fromBitmap32(a);
  const big = a64.toBigUint64Array();
  bench("64-bit: build, sorted", () => new RoaringBitmap64(big).size);
  bench("64-bit: iterate", () => {
    let count = 0;
    for (const v of a64) if (v > 5n) count++;
    return count;
  });
  if (title === "dense") {
    for (const [name, BitSet] of Object.entries({ TypedFastBitSet, FastBitSet })) {
      const bitset = BitSet.fromWords(a.toWords());
      bench(`fromWords(${name}.words)`, () => RoaringBitmap32.fromWords(bitset.words).size);
      bench(`${name}.fromWords(toWords())`, () => BitSet.fromWords(a.toWords()).words.length);
      bench(`import from ${name}, value by value`, () => new RoaringBitmap32(bitset).size);
    }
  }
}
if (sink === 0) console.log("impossible");
