/** Binary data: a Uint8Array, a Node.js Buffer, an ArrayBuffer, a DataView... */
export type BinarySource = ArrayBufferLike | ArrayBufferView;

export interface Statistics {
  containers: number;
  arrayContainers: number;
  bitsetContainers: number;
  runContainers: number;
}

/** Thrown when deserializing invalid data. */
export class RoaringFormatError extends Error {}

/** Methods with the same signature in both classes. */
interface Common<Bitmap> {
  isEmpty(): boolean;
  clear(): void;

  and(other: Bitmap): Bitmap;
  or(other: Bitmap): Bitmap;
  xor(other: Bitmap): Bitmap;
  andNot(other: Bitmap): Bitmap;
  andInPlace(other: Bitmap): this;
  orInPlace(other: Bitmap): this;
  xorInPlace(other: Bitmap): this;
  andNotInPlace(other: Bitmap): this;

  /** The Jaccard index |A and B| / |A or B| (NaN if both are empty). */
  jaccard(other: Bitmap): number;
  intersects(other: Bitmap): boolean;
  isSubsetOf(other: Bitmap): boolean;
  equals(other: unknown): boolean;

  clone(): Bitmap;
  /**
   * Uses run containers wherever they are smaller. Returns whether the bitmap
   * has run containers. Usually worth calling before serialize().
   */
  runOptimize(): boolean;
  /** Converts run containers to the other types. Returns whether it had any. */
  removeRunCompression(): boolean;
  /** Releases the memory reserved for future insertions. */
  shrinkToFit(): this;
  /** The number of containers of each type. */
  statistics(): Statistics;

  /** Size in bytes of the result of serialize(). */
  serializedSize(): number;
  /** The bitmap in the portable format, shared with the Java, C and Go libraries. */
  serialize(): Uint8Array<ArrayBuffer>;
}

/** A compressed set of 32-bit unsigned integers. */
export class RoaringBitmap32 implements Common<RoaringBitmap32> {
  constructor(values?: Iterable<number> | null);
  static of(...values: number[]): RoaringBitmap32;
  static from(values: Iterable<number>): RoaringBitmap32;
  /** The values in [start, end). */
  static fromRange(start: number, end: number): RoaringBitmap32;
  /**
   * Imports an uncompressed bitset, such as the `words` attribute of
   * TypedFastBitSet.js and FastBitSet.js. The words are copied.
   */
  static fromWords(words: Uint32Array | Int32Array | readonly number[]): RoaringBitmap32;
  /** The union of any number of bitmaps. */
  static orMany(bitmaps: Iterable<RoaringBitmap32>): RoaringBitmap32;
  /** The intersection of at least one bitmap. */
  static andMany(bitmaps: Iterable<RoaringBitmap32>): RoaringBitmap32;
  /** The values that are in an odd number of the given bitmaps. */
  static xorMany(bitmaps: Iterable<RoaringBitmap32>): RoaringBitmap32;
  /** Reads the portable format. Throws a RoaringFormatError on invalid data. */
  static deserialize(source: BinarySource): RoaringBitmap32;
  /** Like deserialize, but from a position, and also returns where it ends. */
  static deserializeAt(
    source: BinarySource,
    position?: number,
  ): { bitmap: RoaringBitmap32; end: number };

  /** The number of values. */
  get size(): number;
  add(x: number): this;
  addMany(values: Iterable<number>): this;
  /** Returns whether the value was present. */
  delete(x: number): boolean;
  has(x: number): boolean;

  /** Adds the values in [start, end). */
  addRange(start: number, end: number): this;
  /** Removes the values in [start, end). */
  removeRange(start: number, end: number): this;
  /** Flips the values in [start, end). */
  flipRange(start: number, end: number): this;
  /** Number of values in [start, end). */
  rangeCardinality(start: number, end: number): number;
  /** Whether all of the values in [start, end) are present. */
  hasRange(start: number, end: number): boolean;
  /** Whether at least one value in [start, end) is present. */
  intersectsRange(start: number, end: number): boolean;

  minimum(): number | undefined;
  maximum(): number | undefined;
  /** Number of values that are smaller than or equal to x. */
  rank(x: number): number;
  /** The value at a position in increasing order, starting from 0. */
  select(position: number): number | undefined;
  /** The smallest value >= x. */
  nextValue(x: number): number | undefined;
  /** The largest value <= x. */
  previousValue(x: number): number | undefined;

  /** Iterates in increasing order over the values >= from. */
  values(from?: number): IterableIterator<number>;
  /** Iterates in decreasing order over the values <= from. */
  valuesReversed(from?: number): IterableIterator<number>;
  [Symbol.iterator](): IterableIterator<number>;
  forEach(
    callback: (value: number, key: number, bitmap: RoaringBitmap32) => void,
    thisArg?: unknown,
  ): void;
  toArray(): number[];
  toUint32Array(): Uint32Array<ArrayBuffer>;
  /**
   * Exports to an uncompressed bitset, suitable for fromWords in
   * TypedFastBitSet.js and FastBitSet.js. Takes maximum() / 8 bytes.
   */
  toWords(): Uint32Array<ArrayBuffer>;
  toString(): string;

  andCardinality(other: RoaringBitmap32): number;
  orCardinality(other: RoaringBitmap32): number;
  xorCardinality(other: RoaringBitmap32): number;
  andNotCardinality(other: RoaringBitmap32): number;
  /** Adds an integer to all values, dropping those that leave [0, 2^32). */
  addOffset(offset: number): RoaringBitmap32;
}
export interface RoaringBitmap32 extends Common<RoaringBitmap32> {}

/**
 * A compressed set of 64-bit unsigned integers. Values, counts and positions
 * are returned as bigint; safe integers are also accepted as arguments.
 */
export class RoaringBitmap64 implements Common<RoaringBitmap64> {
  constructor(values?: Iterable<bigint | number> | null);
  static of(...values: (bigint | number)[]): RoaringBitmap64;
  static from(values: Iterable<bigint | number>): RoaringBitmap64;
  /** The values in [start, end). */
  static fromRange(start: bigint | number, end: bigint | number): RoaringBitmap64;
  /** A copy of a 32-bit bitmap. */
  static fromBitmap32(bitmap: RoaringBitmap32): RoaringBitmap64;
  /** The union of any number of bitmaps. */
  static orMany(bitmaps: Iterable<RoaringBitmap64>): RoaringBitmap64;
  /** The intersection of at least one bitmap. */
  static andMany(bitmaps: Iterable<RoaringBitmap64>): RoaringBitmap64;
  /** The values that are in an odd number of the given bitmaps. */
  static xorMany(bitmaps: Iterable<RoaringBitmap64>): RoaringBitmap64;
  /** Reads the portable format. Throws a RoaringFormatError on invalid data. */
  static deserialize(source: BinarySource): RoaringBitmap64;
  /** Like deserialize, but from a position, and also returns where it ends. */
  static deserializeAt(
    source: BinarySource,
    position?: number,
  ): { bitmap: RoaringBitmap64; end: number };

  /** The number of values. */
  get size(): bigint;
  add(x: bigint | number): this;
  addMany(values: Iterable<bigint | number>): this;
  /** Returns whether the value was present. */
  delete(x: bigint | number): boolean;
  has(x: bigint | number): boolean;

  /** Adds the values in [start, end). */
  addRange(start: bigint | number, end: bigint | number): this;
  /** Removes the values in [start, end). */
  removeRange(start: bigint | number, end: bigint | number): this;
  /** Flips the values in [start, end). */
  flipRange(start: bigint | number, end: bigint | number): this;
  /** Number of values in [start, end). */
  rangeCardinality(start: bigint | number, end: bigint | number): bigint;
  /** Whether all of the values in [start, end) are present. */
  hasRange(start: bigint | number, end: bigint | number): boolean;
  /** Whether at least one value in [start, end) is present. */
  intersectsRange(start: bigint | number, end: bigint | number): boolean;

  minimum(): bigint | undefined;
  maximum(): bigint | undefined;
  /** Number of values that are smaller than or equal to x. */
  rank(x: bigint | number): bigint;
  /** The value at a position in increasing order, starting from 0. */
  select(position: bigint | number): bigint | undefined;
  /** The smallest value >= x. */
  nextValue(x: bigint | number): bigint | undefined;
  /** The largest value <= x. */
  previousValue(x: bigint | number): bigint | undefined;

  /** Iterates in increasing order over the values >= from. */
  values(from?: bigint | number): IterableIterator<bigint>;
  /** Iterates in decreasing order over the values <= from. */
  valuesReversed(from?: bigint | number): IterableIterator<bigint>;
  [Symbol.iterator](): IterableIterator<bigint>;
  forEach(
    callback: (value: bigint, key: bigint, bitmap: RoaringBitmap64) => void,
    thisArg?: unknown,
  ): void;
  toArray(): bigint[];
  toBigUint64Array(): BigUint64Array<ArrayBuffer>;
  toString(): string;

  andCardinality(other: RoaringBitmap64): bigint;
  orCardinality(other: RoaringBitmap64): bigint;
  xorCardinality(other: RoaringBitmap64): bigint;
  andNotCardinality(other: RoaringBitmap64): bigint;
  /** Adds an integer to all values, dropping those that leave [0, 2^64). */
  addOffset(offset: bigint | number): RoaringBitmap64;
}
export interface RoaringBitmap64 extends Common<RoaringBitmap64> {}
