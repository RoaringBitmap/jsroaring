# roaring-js

[Roaring bitmaps](https://roaringbitmap.org) in pure JavaScript: compressed sets of integers with fast
unions, intersections, differences, and so forth. There is no dependency, no native code and no
WebAssembly.

- `RoaringBitmap32` stores 32-bit unsigned integers (`number`).
- `RoaringBitmap64` stores 64-bit unsigned integers (`bigint`).

The serialized bitmaps follow the [Roaring format specification](https://github.com/RoaringBitmap/RoaringFormatSpec),
including its portable 64-bit extension. You can exchange them with the
[Java](https://github.com/RoaringBitmap/RoaringBitmap), [C/C++](https://github.com/RoaringBitmap/CRoaring)
and [Go](https://github.com/RoaringBitmap/roaring) libraries, among others. You can also convert quickly from and to
uncompressed bitsets such as [TypedFastBitSet.js](https://github.com/lemire/TypedFastBitSet.js)
and [FastBitSet.js](https://github.com/lemire/FastBitSet.js).

## Usage

The library is not on npm yet. In the meantime, install it from GitHub:

```
npm install github:RoaringBitmap/roaring-js
```

Beware that the `roaring-js` package on npm is an unrelated project.

The library is an ES module, with TypeScript definitions. It requires Node.js 22.12 or better, or a recent browser.
From a CommonJS module, you can use `const { RoaringBitmap32 } = require("roaring-js");`.

```javascript
import { RoaringBitmap32, RoaringBitmap64 } from "roaring-js";

const a = new RoaringBitmap32([1, 2, 3, 1000]); // from any iterable
a.add(5).addRange(100, 200); // ranges are [start, end)
a.has(150); // true
a.delete(3); // true: it was present
a.size; // 104

const b = RoaringBitmap32.fromRange(150, 1000000);
a.and(b).size; // 51, a and b are unchanged
a.orInPlace(b); // modifies a

for (const x of a) if (x > 10) break; // increasing order
a.maximum(); // 999999
a.rank(5); // 3 values are <= 5
a.select(0); // 1, the smallest value

const c = new RoaringBitmap64([1n, 2n ** 63n, 5]); // safe integers are accepted
c.maximum(); // 9223372036854775808n
```

| | |
|---|---|
| Create | `new`, `of`, `from`, `fromRange`, `clone` |
| Values | `add`, `addMany`, `delete`, `has`, `clear`, `size`, `isEmpty` |
| Set operations | `and`, `or`, `xor`, `andNot`, and `andInPlace`, `orInPlace`, `xorInPlace`, `andNotInPlace` |
| Many bitmaps | `RoaringBitmap32.orMany`, `andMany`, `xorMany` |
| Counting only | `andCardinality`, `orCardinality`, `xorCardinality`, `andNotCardinality`, `jaccard` |
| Comparing | `equals`, `intersects`, `isSubsetOf` |
| Ranges | `addRange`, `removeRange`, `flipRange`, `rangeCardinality`, `hasRange`, `intersectsRange` |
| Order | `minimum`, `maximum`, `rank`, `select`, `nextValue`, `previousValue` |
| Iteration | `for...of`, `forEach`, `values(from)`, `valuesReversed(from)` |
| Export | `toArray`, `toUint32Array` (32-bit), `toBigUint64Array` (64-bit) |
| Bitsets | `fromWords`, `toWords` (32-bit) |
| Other | `addOffset`, `runOptimize`, `removeRunCompression`, `shrinkToFit`, `statistics` |
| Serialization | `serialize`, `serializedSize`, `deserialize`, `deserializeAt` |

Both classes have the same methods, except where noted. `RoaringBitmap64` returns values, counts and positions
as `bigint`. Adding a value that is out of range, or is not an integer, throws a `RangeError`.
Do not modify a bitmap while iterating over it. See [src/index.d.ts](src/index.d.ts) for details.

## Working with TypedFastBitSet.js and FastBitSet.js

An uncompressed bitset is hard to beat when the values are small and dense, but its memory usage depends on
its largest value. You can use both: e.g., compute with a bitset, and store or transmit a Roaring bitmap.

Both libraries store their bits as 32-bit words, in a `words` attribute. Roaring bitmaps are converted
from and to such words directly, without going through the values one by one:

- `RoaringBitmap32.fromWords(bitset.words)` imports a bitset;
- `bitmap.toWords()` returns a `Uint32Array`, for the `fromWords` function of either library.

With [TypedFastBitSet.js](https://github.com/lemire/TypedFastBitSet.js) (`npm install typedfastbitset`):

```javascript
import { RoaringBitmap32 } from "roaring-js";
import { TypedFastBitSet } from "typedfastbitset";

const bitset = new TypedFastBitSet([1, 2, 1000]);
const bitmap = RoaringBitmap32.fromWords(bitset.words); // import
bitmap.add(5);
const exported = TypedFastBitSet.fromWords(bitmap.toWords()); // export
exported.array(); // [1, 2, 5, 1000]
```

With [FastBitSet.js](https://github.com/lemire/FastBitSet.js) (`npm install fastbitset`):

```javascript
import { RoaringBitmap32 } from "roaring-js";
import FastBitSet from "fastbitset";

const bitset = new FastBitSet([1, 2, 1000]);
const bitmap = RoaringBitmap32.fromWords(bitset.words); // import
bitmap.add(5);
const exported = FastBitSet.fromWords(bitmap.toWords()); // export
exported.array(); // [1, 2, 5, 1000]
```

Good to know:

- The data is copied: later changes to the bitset do not affect the bitmap, and vice versa.
- Call `bitmap.runOptimize()` after importing if the bitset has long sequences of consecutive values.
- `toWords()` needs `maximum() / 8` bytes, whatever the number of values: up to 512 MB. Check `bitmap.maximum()`
  first if you do not know what the bitmap contains.
- To go through a 64-bit bitmap, use `RoaringBitmap64.fromBitmap32(RoaringBitmap32.fromWords(bitset.words))`.
- These bitsets are iterable, so that `new RoaringBitmap32(bitset)` works too, but it is much slower.
- Neither library is a dependency. `fromWords` accepts any `Uint32Array`, `Int32Array` or array of 32-bit integers
  (signed or not) where the value `x` is present if `words[x >>> 5] & (1 << x)` is not zero.

## Exchanging bitmaps with Java, C, C++ and Go

```javascript
import { readFileSync, writeFileSync } from "node:fs";
import { RoaringBitmap32 } from "roaring-js";

const bitmap = RoaringBitmap32.fromRange(0, 100000);
bitmap.runOptimize(); // optional, often makes it smaller
writeFileSync("bitmap.bin", bitmap.serialize()); // serialize returns a Uint8Array
const copy = RoaringBitmap32.deserialize(readFileSync("bitmap.bin"));
copy.equals(bitmap); // true
```

Use the following functions in the other libraries:

| | 32-bit | 64-bit |
|---|---|---|
| Java | `RoaringBitmap`: `serialize`, `deserialize` | `Roaring64NavigableMap`: `serializePortable`, `deserializePortable` |
| C | `roaring_bitmap_portable_serialize`, `roaring_bitmap_portable_deserialize_safe` | `roaring64_bitmap_portable_serialize`, `roaring64_bitmap_portable_deserialize_safe` |
| C++ | `Roaring`: `write`, `readSafe` | `Roaring64Map`: `write`, `readSafe` |
| Go | `roaring.Bitmap`: `WriteTo`, `ReadFrom` | `roaring64.Bitmap`: `WriteTo`, `ReadFrom` |

The other formats are not supported: the frozen and native formats of CRoaring, the legacy format of
`Roaring64NavigableMap` (its default with `serialize`), and Java's `Roaring64Bitmap`. Java integers are signed, but the bitmaps treat them
as unsigned: `-1` in Java is `4294967295` here with 32 bits.

`deserialize` checks the data, and throws a `RoaringFormatError` if it is truncated or invalid. It ignores
what follows the bitmap. If you have several bitmaps in a row, `deserializeAt(bytes, position)` returns
`{ bitmap, end }`, where `end` is the position after the bitmap.

## Development

```
npm install
npm test
npm run typecheck
npm run benchmark
npm run interop
```

The last command checks the compatibility with the actual C, Go and Java libraries. It expects to find them, with a Java jar
already built, next to this repository. See [interop/run.sh](interop/run.sh).

## License

Apache License 2.0. The files in `test/testdata` come from other Roaring projects.

## References

- Daniel Lemire, Owen Kaser, Nathan Kurz, Luca Deri, Chris O'Hara, François Saint-Jacques, Gregory Ssi-Yan-Kai,
  [Roaring Bitmaps: Implementation of an Optimized Software Library](https://arxiv.org/abs/1709.07821),
  Software: Practice and Experience 48 (4), 2018.
- Daniel Lemire, Gregory Ssi-Yan-Kai, Owen Kaser,
  [Consistently faster and smaller compressed bitmaps with Roaring](https://arxiv.org/abs/1603.06549),
  Software: Practice and Experience 46 (11), 2016.
