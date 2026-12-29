// Files shared with the Java, C and Go libraries, see testdata/README.md.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { RoaringBitmap32, RoaringBitmap64, RoaringFormatError } from "../src/index.js";

const read = (name) => readFileSync(new URL(`testdata/${name}`, import.meta.url));

test("files of the format specification, 32-bit", () => {
  const expected = new RoaringBitmap32();
  for (let k = 0; k < 100000; k += 1000) expected.add(k);
  for (let k = 100000; k < 200000; k++) expected.add(3 * k);
  for (let k = 700000; k < 800000; k++) expected.add(k);
  const without = RoaringBitmap32.deserialize(read("bitmapwithoutruns.bin"));
  const withRuns = RoaringBitmap32.deserialize(read("bitmapwithruns.bin"));
  assert.ok(without.equals(expected) && withRuns.equals(expected));
  assert.ok(Buffer.from(without.serialize()).equals(read("bitmapwithoutruns.bin")));
  assert.ok(Buffer.from(withRuns.serialize()).equals(read("bitmapwithruns.bin")));
  expected.removeRunCompression();
  assert.ok(Buffer.from(expected.serialize()).equals(read("bitmapwithoutruns.bin")));
  expected.runOptimize();
  assert.ok(Buffer.from(expected.serialize()).equals(read("bitmapwithruns.bin")));
});

test("files of the format specification, 64-bit", () => {
  const a = new RoaringBitmap64();
  for (let i = 0; i < 65536; i += 2) a.add(i);
  a.addRange(2n ** 32n, 2n ** 32n + 1000000n);
  a.add(2n ** 48n);
  assert.ok(RoaringBitmap64.deserialize(read("bitmap64.bin")).equals(a));

  const b = new RoaringBitmap64();
  for (const base of [0n, 2n ** 32n]) {
    b.addRange(base, base + 0x9001n).addRange(base + 0xa000n, base + 0x10001n);
    b.add(base + 0x20000n).add(base + 0x20005n);
    for (let j = 0n; j < 0x10000n; j += 2n) b.add(base + 0x80000n + j);
  }
  assert.ok(RoaringBitmap64.deserialize(read("portable_bitmap64.bin")).equals(b));
});

test("other valid files", () => {
  for (const name of ["arrays_only", "bitmaps_only", "mixed", "runs_only"]) {
    const bytes = read(`${name}.portable`);
    const { bitmap, end } = RoaringBitmap32.deserializeAt(bytes);
    assert.equal(end, bytes.length);
    assert.ok(Buffer.from(bitmap.serialize()).equals(bytes), name);
    if (name === "mixed") {
      assert.equal(bitmap.size, 188546);
      assert.deepEqual(bitmap.statistics(), {
        containers: 6, arrayContainers: 2, bitsetContainers: 2, runContainers: 2,
      });
    }
  }
  for (const name of ["32bitvals", "empty", "highvals", "runbitsetvals", "spreadvals"]) {
    const bytes = read(`64map${name}.bin`);
    const { bitmap, end } = RoaringBitmap64.deserializeAt(bytes);
    assert.equal(end, bytes.length);
    assert.equal(bitmap.isEmpty(), name === "empty");
    assert.ok(Buffer.from(bitmap.serialize()).equals(bytes), name);
  }
});

test("invalid files", () => {
  const names = ["crashwithinvalidcookie", "crashwithoutcookie", "bad-bitmap"];
  for (let i = 1; i <= 8; i++) names.push(`crashproneinput${i}`);
  for (const name of names) {
    assert.throws(() => RoaringBitmap32.deserialize(read(`${name}.bin`)), RoaringFormatError, name);
  }
  for (const name of ["emptyinput", "invalidsize", "keytoosmall", "sizetoosmall"]) {
    assert.throws(() => RoaringBitmap64.deserialize(read(`64map${name}.bin`)), RoaringFormatError, name);
  }
});

test("the library can be loaded with require", () => {
  const library = createRequire(import.meta.url)("../src/index.js");
  assert.equal(library.RoaringBitmap32, RoaringBitmap32); // the same class
});
