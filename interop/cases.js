// Usage: node cases.js write <dir>            writes bitmaps, and what we compute from them
//        node cases.js check <dir> <tool>...  checks what the other libraries computed
//
// For each case, there are two bitmaps (a and b) and the results of operations.
// The other libraries check our files and write their own versions.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RoaringBitmap32, RoaringBitmap64 } from "../src/index.js";
import { build, makeRandom, randomValues } from "../test/helpers.js";

const CASES = 150;
const OPERATIONS = ["and", "or", "xor", "andNot"];
const HIGHS = [0n, 1n, 0x7fffffffn, 0x80000000n, 0xffffffffn];
const [mode, dir, ...tools] = process.argv.slice(2);

const random = makeRandom(2026);
const make32 = () => build(random, randomValues(random, 5));
const make64 = () => {
  const result = new RoaringBitmap64();
  for (const high of HIGHS) {
    if (random(2)) {
      result.orInPlace(RoaringBitmap64.fromBitmap32(make32()).addOffset(high << 32n));
    }
  }
  return result;
};

for (const tool of tools) {
  for (const [width, Bitmap] of [[32, RoaringBitmap32], [64, RoaringBitmap64]]) {
    for (let i = 0; i < CASES; i++) {
      for (const name of OPERATIONS) {
        const file = `${width}.${i}.${name}`;
        const theirs = readFileSync(join(dir, tool, file));
        const { bitmap, end } = Bitmap.deserializeAt(theirs);
        assert.equal(end, theirs.length, `${tool} ${file}`);
        const ours = Bitmap.deserialize(readFileSync(join(dir, "js", file)));
        assert.ok(bitmap.equals(ours), `${tool} ${file}`);
        assert.ok(Buffer.from(bitmap.serialize()).equals(theirs), `${tool} ${file}: bytes`);
      }
    }
  }
  console.log(`${tool}: we agree on ${2 * CASES * OPERATIONS.length} files that it wrote`);
}

if (mode === "write") {
  mkdirSync(join(dir, "js"), { recursive: true });
  for (const [width, make] of [[32, make32], [64, make64]]) {
    for (let i = 0; i < CASES; i++) {
      const write = (name, bitmap) =>
        writeFileSync(join(dir, "js", `${width}.${i}.${name}`), bitmap.serialize());
      const a = make();
      const b = make();
      write("a", a);
      write("b", b);
      for (const name of OPERATIONS) write(name, a[name](b));
      a.removeRunCompression();
      write("noruns", a);
      a.runOptimize();
      write("optimized", a);
    }
  }
}
