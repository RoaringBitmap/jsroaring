// Not executed: checked by `npm run typecheck`.
import { TypedFastBitSet } from "typedfastbitset";
import { RoaringBitmap32, RoaringBitmap64, RoaringFormatError } from "../src/index.js";

const a: RoaringBitmap32 = new RoaringBitmap32([1, 2]).add(3).addRange(10, 20);
const n: number = a.or(RoaringBitmap32.of(1)).size + a.andCardinality(a);
const min: number | undefined = a.minimum();
const back: RoaringBitmap32 = RoaringBitmap32.deserialize(a.runOptimize() ? a.serialize() : new ArrayBuffer(8));
const bitset: TypedFastBitSet = TypedFastBitSet.fromWords(back.toWords());
const c: RoaringBitmap32 = RoaringBitmap32.fromWords(bitset.words).orInPlace(a);
for (const x of c) x.toFixed();

const b: RoaringBitmap64 = RoaringBitmap64.fromBitmap32(a).add(1n).add(5);
const size: bigint = b.size + b.clone().rank(3);
const array: BigUint64Array = b.toBigUint64Array();
for (const x of b.valuesReversed()) BigInt.asIntN(64, x);

// @ts-expect-error: the two classes cannot be mixed
a.or(b);
// @ts-expect-error: no BigInt in 32-bit bitmaps
a.add(1n);

export { RoaringFormatError, array, c, min, n, size };
