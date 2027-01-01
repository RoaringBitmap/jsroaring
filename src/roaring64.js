import { LITTLE_ENDIAN } from "./container.js";
import {
  RoaringBitmap32,
  RoaringFormatError,
  andMany,
  asBytes,
  checkPosition,
  describe,
} from "./roaring32.js";

const LIMIT32 = 2 ** 32;
const LIMIT = 1n << 64n;
const MAX = LIMIT - 1n;

// Splitting and joining BigInt values through memory is faster than doing it
// with arithmetic, which allocates.
const LOW = LITTLE_ENDIAN ? 0 : 1;
const HIGH = 1 - LOW;
const scratch = new BigUint64Array(1);
const halves = new Uint32Array(scratch.buffer);

const join = (high, low) => {
  halves[HIGH] = high;
  halves[LOW] = low;
  return scratch[0];
};

/** Whether x is a 64-bit unsigned integer. If so, stores it in `halves`. */
function split(x) {
  if (typeof x === "bigint") {
    if (x < 0n || x > MAX) return false;
    scratch[0] = x;
    return true;
  }
  if (!Number.isSafeInteger(x) || x < 0) return false;
  halves[HIGH] = Math.floor(x / LIMIT32);
  halves[LOW] = x;
  return true;
}

function splitOrThrow(x) {
  if (!split(x)) {
    throw new RangeError(
      `expected a BigInt in [0, 2^64) or a safe integer, got ${String(x)}`,
    );
  }
}

/** Checks a range bound, which can be 2^64, and converts it to BigInt. */
function toBound(x) {
  if (typeof x === "number" && Number.isSafeInteger(x)) x = BigInt(x);
  if (typeof x !== "bigint" || x < 0n || x > LIMIT) {
    throw new RangeError(`expected range bounds in [0, 2^64], got ${String(x)}`);
  }
  return x;
}

class Values64 {
  constructor(bitmap, first, reverse) {
    splitOrThrow(first);
    const high = halves[HIGH];
    const low = halves[LOW];
    this._bitmap = bitmap;
    this._reverse = reverse;
    this._joined = new BigUint64Array(1);
    this._halves = new Uint32Array(this._joined.buffer);
    this._inner = null;
    const i = bitmap._find(high);
    if (i >= 0) {
      this._index = i;
      this._open(reverse ? "valuesReversed" : "values", low);
    } else {
      this._index = reverse ? ~i - 1 : ~i;
    }
  }

  _open(method, from) {
    this._halves[HIGH] = this._bitmap._keys[this._index];
    this._inner = this._bitmap._bitmaps[this._index][method](from);
    this._index += this._reverse ? -1 : 1;
  }

  next() {
    for (;;) {
      if (this._inner !== null) {
        const result = this._inner.next();
        if (!result.done) {
          this._halves[LOW] = result.value;
          result.value = this._joined[0];
          return result;
        }
      }
      if (this._index < 0 || this._index >= this._bitmap._keys.length) {
        this._inner = null;
        return { value: undefined, done: true };
      }
      this._open(this._reverse ? "valuesReversed" : "values", undefined);
    }
  }

  [Symbol.iterator]() {
    return this;
  }
}

/**
 * A compressed set of 64-bit unsigned integers. Values, counts and positions
 * are returned as BigInt; safe integers are also accepted as arguments.
 */
export class RoaringBitmap64 {
  /** @param {Iterable<bigint | number>} [values] */
  constructor(values) {
    // The 32 most significant bits, sorted, and the matching RoaringBitmap32,
    // which are never empty and never shared.
    this._keys = [];
    this._bitmaps = [];
    if (values !== undefined && values !== null) this.addMany(values);
  }

  static of(...values) {
    return new RoaringBitmap64(values);
  }

  static from(values) {
    return new RoaringBitmap64(values);
  }

  /** The values in [start, end). */
  static fromRange(start, end) {
    return new RoaringBitmap64().addRange(start, end);
  }

  /** A copy of a 32-bit bitmap. */
  static fromBitmap32(bitmap) {
    if (!(bitmap instanceof RoaringBitmap32)) {
      throw new TypeError("expected a RoaringBitmap32");
    }
    const result = new RoaringBitmap64();
    result._append(0, bitmap.clone());
    return result;
  }

  /** Index of the key, or ~i where i is where it should be inserted. */
  _find(key) {
    const keys = this._keys;
    let lo = 0;
    let hi = keys.length;
    if (hi > 0 && keys[hi - 1] < key) return ~hi;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const k = keys[mid];
      if (k < key) lo = mid + 1;
      else if (k > key) hi = mid;
      else return mid;
    }
    return ~lo;
  }

  /** The bitmap for the given key, created if necessary. */
  _bucket(key) {
    const i = this._find(key);
    if (i >= 0) return this._bitmaps[i];
    const bitmap = new RoaringBitmap32();
    this._keys.splice(~i, 0, key);
    this._bitmaps.splice(~i, 0, bitmap);
    return bitmap;
  }

  /** Adds a bitmap after the others, unless it is empty. */
  _append(key, bitmap) {
    if (bitmap.isEmpty()) return;
    this._keys.push(key);
    this._bitmaps.push(bitmap);
  }

  // -------------------------------------------------------------------------
  // Values

  add(x) {
    splitOrThrow(x);
    const low = halves[LOW];
    this._bucket(halves[HIGH]).add(low);
    return this;
  }

  addMany(values) {
    if (values instanceof RoaringBitmap64) return this.orInPlace(values);
    let key = -1;
    let bucket;
    for (const x of values) {
      splitOrThrow(x);
      const low = halves[LOW];
      if (halves[HIGH] !== key) {
        key = halves[HIGH];
        bucket = this._bucket(key);
      }
      bucket.add(low);
    }
    return this;
  }

  /** Returns whether the value was present, like Set.prototype.delete. */
  delete(x) {
    if (!split(x)) return false;
    const low = halves[LOW];
    const i = this._find(halves[HIGH]);
    if (i < 0 || !this._bitmaps[i].delete(low)) return false;
    if (this._bitmaps[i].isEmpty()) {
      this._keys.splice(i, 1);
      this._bitmaps.splice(i, 1);
    }
    return true;
  }

  has(x) {
    if (!split(x)) return false;
    const low = halves[LOW];
    const i = this._find(halves[HIGH]);
    return i >= 0 && this._bitmaps[i].has(low);
  }

  clear() {
    this._keys = [];
    this._bitmaps = [];
  }

  // -------------------------------------------------------------------------
  // Ranges

  /**
   * Applies a method of RoaringBitmap32 to the bitmaps that intersect
   * [start, end). If `fill`, does so for missing bitmaps too.
   */
  _updateRange(start, end, method, fill) {
    start = toBound(start);
    end = toBound(end);
    if (start >= end) return this;
    const last = end - 1n;
    const firstKey = Number(start >> 32n);
    const lastKey = Number(last >> 32n);
    const firstLow = Number(start & 0xffffffffn);
    const lastEnd = Number(last & 0xffffffffn) + 1;
    const { _keys: keys, _bitmaps: bitmaps } = this;
    let i = this._find(firstKey);
    if (i < 0) i = ~i;
    this._keys = keys.slice(0, i);
    this._bitmaps = bitmaps.slice(0, i);
    let key = firstKey;
    for (;;) {
      if (!fill) {
        if (i === keys.length) break;
        key = keys[i];
      }
      if (key > lastKey) break;
      const bitmap =
        i < keys.length && keys[i] === key ? bitmaps[i++] : new RoaringBitmap32();
      bitmap[method](
        key === firstKey ? firstLow : 0,
        key === lastKey ? lastEnd : LIMIT32,
      );
      this._append(key, bitmap);
      key++;
    }
    for (; i < keys.length; i++) this._append(keys[i], bitmaps[i]);
    return this;
  }

  /**
   * Adds the values in [start, end). The time and memory are proportional to
   * the length of the range, about 65536 small containers per 2^32 values.
   */
  addRange(start, end) {
    return this._updateRange(start, end, "addRange", true);
  }

  /** Removes the values in [start, end). */
  removeRange(start, end) {
    return this._updateRange(start, end, "removeRange", false);
  }

  /** Flips the values in [start, end): adds the missing, removes the others. */
  flipRange(start, end) {
    return this._updateRange(start, end, "flipRange", true);
  }

  /** Number of values < x, for a BigInt x in [0, 2^64]. */
  _countBelow(x) {
    const key = Number(x >> 32n);
    let count = 0n;
    for (let i = 0; i < this._keys.length && this._keys[i] <= key; i++) {
      const bitmap = this._bitmaps[i];
      count += BigInt(
        this._keys[i] < key
          ? bitmap.size
          : bitmap._countBelow(Number(x & 0xffffffffn)),
      );
    }
    return count;
  }

  /** Number of values in [start, end). */
  rangeCardinality(start, end) {
    start = toBound(start);
    end = toBound(end);
    if (start >= end) return 0n;
    const last = end - 1n;
    const firstKey = Number(start >> 32n);
    const lastKey = Number(last >> 32n);
    let i = this._find(firstKey);
    if (i < 0) i = ~i;
    let count = 0n;
    for (; i < this._keys.length; i++) {
      const key = this._keys[i];
      if (key > lastKey) break;
      const bitmap = this._bitmaps[i];
      if (key > firstKey && key < lastKey) {
        count += BigInt(bitmap.size);
      } else {
        const lo = key === firstKey ? Number(start & 0xffffffffn) : 0;
        const hi = key === lastKey ? Number(last & 0xffffffffn) + 1 : LIMIT32;
        count += BigInt(bitmap.rangeCardinality(lo, hi));
      }
    }
    return count;
  }

  /** Whether all of the values in [start, end) are present. */
  hasRange(start, end) {
    start = toBound(start);
    end = toBound(end);
    return start >= end || this.rangeCardinality(start, end) === end - start;
  }

  /** Whether at least one value in [start, end) is present. */
  intersectsRange(start, end) {
    start = toBound(start);
    end = toBound(end);
    if (start >= end) return false;
    const x = this.nextValue(start);
    return x !== undefined && x < end;
  }

  // -------------------------------------------------------------------------
  // Order

  /** The number of values, as a BigInt. */
  get size() {
    let size = 0n;
    for (const bitmap of this._bitmaps) size += BigInt(bitmap.size);
    return size;
  }

  isEmpty() {
    return this._keys.length === 0;
  }

  /** The smallest value, or undefined if there is none. */
  minimum() {
    if (this.isEmpty()) return undefined;
    return join(this._keys[0], this._bitmaps[0].minimum());
  }

  /** The largest value, or undefined if there is none. */
  maximum() {
    if (this.isEmpty()) return undefined;
    const last = this._keys.length - 1;
    return join(this._keys[last], this._bitmaps[last].maximum());
  }

  /** Number of values that are smaller than or equal to x. */
  rank(x) {
    splitOrThrow(x);
    return this._countBelow(BigInt(x) + 1n);
  }

  /** The value at a position in increasing order, starting from 0. */
  select(position) {
    if (!split(position)) return undefined;
    position = BigInt(position);
    for (let i = 0; i < this._keys.length; i++) {
      const size = BigInt(this._bitmaps[i].size);
      if (position < size) {
        return join(this._keys[i], this._bitmaps[i].select(Number(position)));
      }
      position -= size;
    }
    return undefined;
  }

  /** The smallest value >= x, or undefined if there is none. */
  nextValue(x) {
    splitOrThrow(x);
    const low = halves[LOW];
    let i = this._find(halves[HIGH]);
    if (i >= 0) {
      const found = this._bitmaps[i].nextValue(low);
      if (found !== undefined) return join(this._keys[i], found);
      i++;
    } else {
      i = ~i;
    }
    if (i === this._keys.length) return undefined;
    return join(this._keys[i], this._bitmaps[i].minimum());
  }

  /** The largest value <= x, or undefined if there is none. */
  previousValue(x) {
    splitOrThrow(x);
    const low = halves[LOW];
    let i = this._find(halves[HIGH]);
    if (i >= 0) {
      const found = this._bitmaps[i].previousValue(low);
      if (found !== undefined) return join(this._keys[i], found);
      i--;
    } else {
      i = ~i - 1;
    }
    if (i < 0) return undefined;
    return join(this._keys[i], this._bitmaps[i].maximum());
  }

  // -------------------------------------------------------------------------
  // Iteration. The bitmap should not be modified during an iteration.

  /** Iterates in increasing order over the values >= from. */
  values(from = 0n) {
    return new Values64(this, from, false);
  }

  /** Iterates in decreasing order over the values <= from. */
  valuesReversed(from = MAX) {
    return new Values64(this, from, true);
  }

  [Symbol.iterator]() {
    return new Values64(this, 0n, false);
  }

  forEach(callback, thisArg) {
    for (const x of this) callback.call(thisArg, x, x, this);
  }

  toBigUint64Array() {
    const out = new BigUint64Array(Number(this.size));
    const outHalves = new Uint32Array(out.buffer);
    let pos = 0;
    this._keys.forEach((key, i) => {
      const lows = this._bitmaps[i].toUint32Array();
      for (let j = 0; j < lows.length; j++, pos += 2) {
        outHalves[pos + HIGH] = key;
        outHalves[pos + LOW] = lows[j];
      }
    });
    return out;
  }

  toArray() {
    return Array.from(this.toBigUint64Array());
  }

  toString() {
    return `RoaringBitmap64(${describe(this, this.size)})`;
  }

  // -------------------------------------------------------------------------
  // Set operations

  /** See RoaringBitmap32: here `method` is one of its in-place operations. */
  _merge(a, b, method, keepA, keepB) {
    checkBitmap(b);
    const { _keys: keysA, _bitmaps: bitmapsA } = a;
    const { _keys: keysB, _bitmaps: bitmapsB } = b;
    const own = a === this ? (x) => x : (x) => x.clone();
    const inPlace = `${method}InPlace`;
    this._keys = [];
    this._bitmaps = [];
    let i = 0;
    let j = 0;
    while (i < keysA.length || j < keysB.length) {
      const keyA = i < keysA.length ? keysA[i] : LIMIT32;
      const keyB = j < keysB.length ? keysB[j] : LIMIT32;
      if (keyA === keyB) {
        const x = bitmapsA[i++];
        const y = bitmapsB[j++];
        this._append(keyA, a === this ? x[inPlace](y) : x[method](y));
      } else if (keyA < keyB) {
        if (keepA) this._append(keyA, own(bitmapsA[i]));
        i++;
      } else {
        if (keepB) this._append(keyB, bitmapsB[j].clone());
        j++;
      }
    }
    return this;
  }

  and(other) {
    return new RoaringBitmap64()._merge(this, other, "and", false, false);
  }

  or(other) {
    return new RoaringBitmap64()._merge(this, other, "or", true, true);
  }

  xor(other) {
    return new RoaringBitmap64()._merge(this, other, "xor", true, true);
  }

  andNot(other) {
    return new RoaringBitmap64()._merge(this, other, "andNot", true, false);
  }

  andInPlace(other) {
    return this._merge(this, other, "and", false, false);
  }

  orInPlace(other) {
    return this._merge(this, other, "or", true, true);
  }

  xorInPlace(other) {
    return this._merge(this, other, "xor", true, true);
  }

  andNotInPlace(other) {
    return this._merge(this, other, "andNot", true, false);
  }

  /** The union of any number of bitmaps. */
  static orMany(bitmaps) {
    const byKey = new Map();
    for (const bitmap of bitmaps) {
      checkBitmap(bitmap);
      bitmap._keys.forEach((key, i) => {
        const list = byKey.get(key);
        if (list === undefined) byKey.set(key, [bitmap._bitmaps[i]]);
        else list.push(bitmap._bitmaps[i]);
      });
    }
    const result = new RoaringBitmap64();
    for (const key of [...byKey.keys()].sort((a, b) => a - b)) {
      result._append(key, RoaringBitmap32.orMany(byKey.get(key)));
    }
    return result;
  }

  /** The intersection of at least one bitmap. */
  static andMany(bitmaps) {
    return andMany(bitmaps, checkBitmap);
  }

  /** The values that are in an odd number of the given bitmaps. */
  static xorMany(bitmaps) {
    const result = new RoaringBitmap64();
    for (const bitmap of bitmaps) result.xorInPlace(bitmap);
    return result;
  }

  andCardinality(other) {
    checkBitmap(other);
    let count = 0n;
    this._keys.forEach((key, i) => {
      const j = other._find(key);
      if (j >= 0) count += BigInt(this._bitmaps[i].andCardinality(other._bitmaps[j]));
    });
    return count;
  }

  orCardinality(other) {
    return this.size + other.size - this.andCardinality(other);
  }

  xorCardinality(other) {
    return this.size + other.size - 2n * this.andCardinality(other);
  }

  andNotCardinality(other) {
    return this.size - this.andCardinality(other);
  }

  /** The Jaccard index |A and B| / |A or B|, a number (NaN if both are empty). */
  jaccard(other) {
    const common = this.andCardinality(other);
    return Number(common) / Number(this.size + other.size - common);
  }

  intersects(other) {
    checkBitmap(other);
    return this._keys.some((key, i) => {
      const j = other._find(key);
      return j >= 0 && this._bitmaps[i].intersects(other._bitmaps[j]);
    });
  }

  isSubsetOf(other) {
    checkBitmap(other);
    return this._keys.every((key, i) => {
      const j = other._find(key);
      return j >= 0 && this._bitmaps[i].isSubsetOf(other._bitmaps[j]);
    });
  }

  equals(other) {
    return (
      other instanceof RoaringBitmap64 &&
      this._keys.length === other._keys.length &&
      this._keys.every((key, i) => key === other._keys[i]) &&
      this._bitmaps.every((bitmap, i) => bitmap.equals(other._bitmaps[i]))
    );
  }

  /** Adds an integer to all values, dropping those that leave [0, 2^64). */
  addOffset(offset) {
    offset = BigInt(offset);
    const result = new RoaringBitmap64();
    if (offset >= LIMIT || offset <= -LIMIT) return result;
    const high = Number(offset >> 32n); // rounds down
    const low = Number(offset & 0xffffffffn);
    const append = (key, bitmap) => {
      if (key < 0 || key >= LIMIT32) return;
      const last = result._keys.length - 1;
      if (last >= 0 && result._keys[last] === key) {
        result._bitmaps[last].orInPlace(bitmap);
      } else {
        result._append(key, bitmap);
      }
    };
    this._keys.forEach((key, i) => {
      append(key + high, this._bitmaps[i].addOffset(low));
      append(key + high + 1, this._bitmaps[i].addOffset(low - LIMIT32));
    });
    return result;
  }

  // -------------------------------------------------------------------------
  // Memory

  clone() {
    const result = new RoaringBitmap64();
    result._keys = this._keys.slice();
    result._bitmaps = this._bitmaps.map((bitmap) => bitmap.clone());
    return result;
  }

  /**
   * Uses run containers wherever they are smaller. Returns whether the bitmap
   * has run containers. Usually worth calling before serialize().
   */
  runOptimize() {
    return this._bitmaps.filter((bitmap) => bitmap.runOptimize()).length > 0;
  }

  /** Converts run containers to the other types. Returns whether it had any. */
  removeRunCompression() {
    return this._bitmaps.filter((bitmap) => bitmap.removeRunCompression()).length > 0;
  }

  /** Releases the memory reserved for future insertions. */
  shrinkToFit() {
    this._bitmaps.forEach((bitmap) => bitmap.shrinkToFit());
    return this;
  }

  /** The number of containers of each type. */
  statistics() {
    const total = new RoaringBitmap32().statistics();
    for (const bitmap of this._bitmaps) {
      const s = bitmap.statistics();
      for (const name of Object.keys(total)) total[name] += s[name];
    }
    return total;
  }

  // -------------------------------------------------------------------------
  // Serialization: the portable 64-bit extension of
  // https://github.com/RoaringBitmap/RoaringFormatSpec

  /** Size in bytes of the result of serialize(). */
  serializedSize() {
    return this._bitmaps.reduce((sum, b) => sum + 4 + b.serializedSize(), 8);
  }

  /**
   * The bitmap in the portable 64-bit format, shared with CRoaring, Go's
   * roaring64 and Java's Roaring64NavigableMap (serializePortable).
   */
  serialize() {
    const bytes = new Uint8Array(this.serializedSize());
    const view = new DataView(bytes.buffer);
    view.setUint32(0, this._keys.length, true); // the next 4 bytes are zeros
    let pos = 8;
    this._keys.forEach((key, i) => {
      view.setUint32(pos, key, true);
      pos = this._bitmaps[i]._write(bytes, pos + 4);
    });
    return bytes;
  }

  /**
   * Reads a bitmap in the portable 64-bit format. Data that follows it is
   * ignored. Throws a RoaringFormatError if the data is not valid.
   */
  static deserialize(source) {
    return RoaringBitmap64._read(asBytes(source), 0).bitmap;
  }

  /** Like deserialize, but from a position, and also returns where it ends. */
  static deserializeAt(source, position = 0) {
    checkPosition(position);
    return RoaringBitmap64._read(asBytes(source), position);
  }

  static _read(bytes, pos) {
    const need = (count) => {
      if (count > bytes.length - pos) throw new RoaringFormatError("truncated data");
    };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    need(8);
    const n = view.getUint32(pos, true);
    if (view.getUint32(pos + 4, true) !== 0) {
      throw new RoaringFormatError("too many 32-bit bitmaps");
    }
    pos += 8;
    const result = new RoaringBitmap64();
    let previousKey = -1;
    for (let i = 0; i < n; i++) {
      need(4);
      const key = view.getUint32(pos, true);
      if (key <= previousKey) {
        throw new RoaringFormatError("64-bit keys are not sorted");
      }
      previousKey = key;
      const { bitmap, end } = RoaringBitmap32._read(bytes, pos + 4);
      // like the Java and Go libraries, we tolerate empty bitmaps
      result._append(key, bitmap);
      pos = end;
    }
    return { bitmap: result, end: pos };
  }
}

function checkBitmap(x) {
  if (!(x instanceof RoaringBitmap64)) {
    throw new TypeError("expected a RoaringBitmap64");
  }
}
