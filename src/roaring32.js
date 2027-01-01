import * as C from "./container.js";

const LIMIT = 2 ** 32;
const COOKIE_NO_RUN = 12346;
const COOKIE = 12347;
const NO_OFFSET_THRESHOLD = 4;

/** Thrown when deserializing invalid data. */
export class RoaringFormatError extends Error {
  constructor(message) {
    super(`invalid Roaring bitmap: ${message}`);
    this.name = "RoaringFormatError";
  }
}

const isValue = (x) => typeof x === "number" && x >>> 0 === x;

function checkValue(x) {
  if (!isValue(x)) {
    throw new RangeError(`expected an integer in [0, 2^32), got ${String(x)}`);
  }
}

function checkRange(start, end) {
  for (const x of [start, end]) {
    if (!Number.isInteger(x) || x < 0 || x > LIMIT) {
      throw new RangeError(
        `expected range bounds in [0, 2^32], got ${String(x)}`,
      );
    }
  }
}

/** A plain Uint8Array over the bytes of a buffer or view (without a copy). */
export function asBytes(source) {
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  }
  if (
    source instanceof ArrayBuffer ||
    Object.prototype.toString.call(source) === "[object SharedArrayBuffer]"
  ) {
    return new Uint8Array(source);
  }
  throw new TypeError("expected an ArrayBuffer, a typed array or a DataView");
}

/** Iterates over values by decoding one container at a time. */
class Values32 {
  constructor(bitmap, first, reverse) {
    this._bitmap = bitmap;
    this._reverse = reverse;
    this._buffer = new Uint32Array(0);
    this._pos = 0;
    this._end = 0;
    const key = first >>> 16;
    let i = bitmap._find(key);
    const found = i >= 0;
    if (!found) i = reverse ? ~i - 1 : ~i;
    this._index = i; // of the next container to decode
    if (found) {
      const c = bitmap._containers[i];
      const low = first & 0xffff;
      this._decode();
      if (reverse) this._pos = C.countBelow(c, low + 1) - 1;
      else this._pos = C.countBelow(c, low);
    }
  }

  /** Decodes the next container. Returns false if there is none. */
  _decode() {
    const { _keys: keys, _containers: containers } = this._bitmap;
    const i = this._index;
    if (i < 0 || i >= keys.length) return false;
    const c = containers[i];
    if (this._buffer.length < c.card) this._buffer = new Uint32Array(c.card);
    C.decode(c, keys[i], this._buffer, 0);
    this._end = c.card;
    this._pos = this._reverse ? c.card - 1 : 0;
    this._index += this._reverse ? -1 : 1;
    return true;
  }

  next() {
    if (this._reverse) {
      if (this._pos < 0 || this._end === 0) {
        if (!this._decode()) return { value: undefined, done: true };
      }
      return { value: this._buffer[this._pos--], done: false };
    }
    if (this._pos >= this._end) {
      if (!this._decode()) return { value: undefined, done: true };
    }
    return { value: this._buffer[this._pos++], done: false };
  }

  [Symbol.iterator]() {
    return this;
  }
}

/** A compressed set of 32-bit unsigned integers. */
export class RoaringBitmap32 {
  /** @param {Iterable<number>} [values] */
  constructor(values) {
    // The 16 most significant bits, sorted, and the matching containers. No
    // container is ever shared between two bitmaps.
    this._keys = [];
    this._containers = [];
    if (values !== undefined && values !== null) this.addMany(values);
  }

  static of(...values) {
    return new RoaringBitmap32(values);
  }

  static from(values) {
    return new RoaringBitmap32(values);
  }

  /** The values in [start, end). */
  static fromRange(start, end) {
    return new RoaringBitmap32().addRange(start, end);
  }

  /**
   * Imports an uncompressed bitset: x is present if bit (x % 32) of
   * words[floor(x / 32)] is set. The words are copied. They can be a
   * Uint32Array, an Int32Array, or an array of signed or unsigned integers,
   * such as the `words` attribute of TypedFastBitSet.js and FastBitSet.js.
   */
  static fromWords(words) {
    const typed = words instanceof Uint32Array || words instanceof Int32Array;
    if (!typed && !Array.isArray(words)) {
      throw new TypeError("expected a Uint32Array, an Int32Array or an array");
    }
    const { length } = words;
    if (length > LIMIT / 32) throw new RangeError("too many words");
    const result = new RoaringBitmap32();
    const chunk = new Uint32Array(C.WORDS_PER_CONTAINER);
    for (let begin = 0; begin < length; begin += chunk.length) {
      const count = Math.min(chunk.length, length - begin);
      if (typed) {
        chunk.set(words.subarray(begin, begin + count));
      } else {
        for (let i = 0; i < count; i++) chunk[i] = words[begin + i];
      }
      chunk.fill(0, count);
      const c = C.fromWords(chunk);
      if (c !== null) {
        result._keys.push(begin / chunk.length);
        result._containers.push(c);
      }
    }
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

  /** Replaces the container at index i, where null means empty. */
  _replace(i, c) {
    if (c === null) {
      this._keys.splice(i, 1);
      this._containers.splice(i, 1);
    } else {
      this._containers[i] = c;
    }
  }

  // -------------------------------------------------------------------------
  // Values

  add(x) {
    checkValue(x);
    const key = x >>> 16;
    const low = x & 0xffff;
    const i = this._find(key);
    if (i >= 0) {
      this._containers[i] = C.addInPlace(this._containers[i], low);
    } else {
      this._keys.splice(~i, 0, key);
      this._containers.splice(~i, 0, C.single(low));
    }
    return this;
  }

  addMany(values) {
    if (values instanceof RoaringBitmap32) return this.orInPlace(values);
    let key = -1;
    let i = 0;
    for (const x of values) {
      checkValue(x);
      // consecutive values are often in the same container
      if (x >>> 16 === key) {
        this._containers[i] = C.addInPlace(this._containers[i], x & 0xffff);
      } else {
        this.add(x);
        key = x >>> 16;
        i = this._find(key);
      }
    }
    return this;
  }

  /** Returns whether the value was present, like Set.prototype.delete. */
  delete(x) {
    if (!isValue(x)) return false;
    const i = this._find(x >>> 16);
    if (i < 0) return false;
    const c = this._containers[i];
    const before = c.card;
    const after = C.removeInPlace(c, x & 0xffff);
    if (after === c && c.card === before) return false;
    this._replace(i, after);
    return true;
  }

  has(x) {
    if (!isValue(x)) return false;
    const i = this._find(x >>> 16);
    return i >= 0 && C.has(this._containers[i], x & 0xffff);
  }

  clear() {
    this._keys = [];
    this._containers = [];
  }

  // -------------------------------------------------------------------------
  // Ranges

  /**
   * Applies update(container, lo, hi) to the containers that intersect
   * [start, end). If `fill`, missing containers become ranges.
   */
  _updateRange(start, end, update, fill) {
    checkRange(start, end);
    if (start >= end) return this;
    const firstKey = Math.floor(start / 65536);
    const lastKey = Math.floor((end - 1) / 65536);
    const { _keys: keys, _containers: containers } = this;
    let i = this._find(firstKey);
    if (i < 0) i = ~i;
    const newKeys = keys.slice(0, i);
    const newContainers = containers.slice(0, i);
    let key = firstKey;
    for (;;) {
      if (!fill) {
        if (i === keys.length) break;
        key = keys[i];
      }
      if (key > lastKey) break;
      const lo = key === firstKey ? start % 65536 : 0;
      const hi = key === lastKey ? ((end - 1) % 65536) + 1 : 65536;
      let c;
      if (i < keys.length && keys[i] === key) {
        c = update(containers[i++], lo, hi);
      } else {
        c = C.fromRange(lo, hi);
      }
      if (c !== null) {
        newKeys.push(key);
        newContainers.push(c);
      }
      key++;
    }
    for (; i < keys.length; i++) {
      newKeys.push(keys[i]);
      newContainers.push(containers[i]);
    }
    this._keys = newKeys;
    this._containers = newContainers;
    return this;
  }

  /** Adds the values in [start, end). */
  addRange(start, end) {
    return this._updateRange(start, end, C.addRangeInPlace, true);
  }

  /** Removes the values in [start, end). */
  removeRange(start, end) {
    return this._updateRange(start, end, C.removeRangeInPlace, false);
  }

  /** Flips the values in [start, end): adds the missing, removes the others. */
  flipRange(start, end) {
    return this._updateRange(start, end, C.flipRangeInPlace, true);
  }

  /** Number of values < x, for x in [0, 2^32]. */
  _countBelow(x) {
    const key = Math.floor(x / 65536);
    let count = 0;
    for (let i = 0; i < this._keys.length && this._keys[i] <= key; i++) {
      const c = this._containers[i];
      count += this._keys[i] < key ? c.card : C.countBelow(c, x % 65536);
    }
    return count;
  }

  /** Number of values in [start, end). */
  rangeCardinality(start, end) {
    checkRange(start, end);
    if (start >= end) return 0;
    const firstKey = Math.floor(start / 65536);
    const lastKey = Math.floor((end - 1) / 65536);
    const { _keys: keys, _containers: containers } = this;
    let i = this._find(firstKey);
    if (i < 0) i = ~i;
    let count = 0;
    for (; i < keys.length; i++) {
      const key = keys[i];
      if (key > lastKey) break;
      const c = containers[i];
      const lo = key === firstKey ? start % 65536 : 0;
      const hi = key === lastKey ? ((end - 1) % 65536) + 1 : 65536;
      count += lo === 0 && hi === 65536 ? c.card : C.rangeCardinality(c, lo, hi);
    }
    return count;
  }

  /** Whether all of the values in [start, end) are present. */
  hasRange(start, end) {
    return this.rangeCardinality(start, end) === Math.max(end - start, 0);
  }

  /** Whether at least one value in [start, end) is present. */
  intersectsRange(start, end) {
    checkRange(start, end);
    if (start >= end) return false;
    const x = this.nextValue(start);
    return x !== undefined && x < end;
  }

  // -------------------------------------------------------------------------
  // Order

  get size() {
    let size = 0;
    for (const c of this._containers) size += c.card;
    return size;
  }

  isEmpty() {
    return this._keys.length === 0;
  }

  /** The smallest value, or undefined if there is none. */
  minimum() {
    if (this.isEmpty()) return undefined;
    return this._keys[0] * 65536 + C.minimum(this._containers[0]);
  }

  /** The largest value, or undefined if there is none. */
  maximum() {
    if (this.isEmpty()) return undefined;
    const last = this._keys.length - 1;
    return this._keys[last] * 65536 + C.maximum(this._containers[last]);
  }

  /** Number of values that are smaller than or equal to x. */
  rank(x) {
    checkValue(x);
    return this._countBelow(x + 1);
  }

  /** The value at a position in increasing order, starting from 0. */
  select(position) {
    if (!Number.isInteger(position) || position < 0) return undefined;
    for (let i = 0; i < this._keys.length; i++) {
      const c = this._containers[i];
      if (position < c.card) return this._keys[i] * 65536 + C.select(c, position);
      position -= c.card;
    }
    return undefined;
  }

  /** The smallest value >= x, or undefined if there is none. */
  nextValue(x) {
    checkValue(x);
    let i = this._find(x >>> 16);
    if (i >= 0) {
      const low = C.next(this._containers[i], x & 0xffff);
      if (low >= 0) return this._keys[i] * 65536 + low;
      i++;
    } else {
      i = ~i;
    }
    if (i === this._keys.length) return undefined;
    return this._keys[i] * 65536 + C.minimum(this._containers[i]);
  }

  /** The largest value <= x, or undefined if there is none. */
  previousValue(x) {
    checkValue(x);
    let i = this._find(x >>> 16);
    if (i >= 0) {
      const low = C.previous(this._containers[i], x & 0xffff);
      if (low >= 0) return this._keys[i] * 65536 + low;
      i--;
    } else {
      i = ~i - 1;
    }
    if (i < 0) return undefined;
    return this._keys[i] * 65536 + C.maximum(this._containers[i]);
  }

  // -------------------------------------------------------------------------
  // Iteration. The bitmap should not be modified during an iteration.

  /** Iterates in increasing order over the values >= from. */
  values(from = 0) {
    checkValue(from);
    return new Values32(this, from, false);
  }

  /** Iterates in decreasing order over the values <= from. */
  valuesReversed(from = 0xffffffff) {
    checkValue(from);
    return new Values32(this, from, true);
  }

  [Symbol.iterator]() {
    return new Values32(this, 0, false);
  }

  forEach(callback, thisArg) {
    for (const x of this) callback.call(thisArg, x, x, this);
  }

  toUint32Array() {
    const out = new Uint32Array(this.size);
    let pos = 0;
    for (let i = 0; i < this._keys.length; i++) {
      pos = C.decode(this._containers[i], this._keys[i], out, pos);
    }
    return out;
  }

  toArray() {
    return Array.from(this.toUint32Array());
  }

  /**
   * Exports to an uncompressed bitset, see fromWords. The result stops at the
   * word with the largest value: it takes maximum() / 8 bytes, up to 512 MB.
   */
  toWords() {
    if (this.isEmpty()) return new Uint32Array(0);
    const out = new Uint32Array(Math.floor(this.maximum() / 32) + 1);
    this._keys.forEach((key, i) => {
      const begin = key * C.WORDS_PER_CONTAINER;
      C.writeWords(
        this._containers[i],
        out.subarray(begin, begin + C.WORDS_PER_CONTAINER),
      );
    });
    return out;
  }

  toString() {
    return `RoaringBitmap32(${describe(this, this.size)})`;
  }

  // -------------------------------------------------------------------------
  // Set operations

  /**
   * Merges the containers of a and b into this bitmap, which may be a.
   * Containers with matching keys go through combine; the others are kept or
   * not. The containers of a are only cloned if a is not this bitmap.
   */
  _merge(a, b, combine, keepA, keepB) {
    checkBitmap(b);
    const { _keys: keysA, _containers: containersA } = a;
    const { _keys: keysB, _containers: containersB } = b;
    const cloneA = a !== this;
    const keys = [];
    const containers = [];
    let i = 0;
    let j = 0;
    while (i < keysA.length || j < keysB.length) {
      const keyA = i < keysA.length ? keysA[i] : 65536;
      const keyB = j < keysB.length ? keysB[j] : 65536;
      if (keyA === keyB) {
        const c = combine(containersA[i++], containersB[j++]);
        if (c !== null) {
          keys.push(keyA);
          containers.push(c);
        }
      } else if (keyA < keyB) {
        if (keepA) {
          keys.push(keyA);
          containers.push(cloneA ? C.clone(containersA[i]) : containersA[i]);
        }
        i++;
      } else {
        if (keepB) {
          keys.push(keyB);
          containers.push(C.clone(containersB[j]));
        }
        j++;
      }
    }
    this._keys = keys;
    this._containers = containers;
    return this;
  }

  and(other) {
    return new RoaringBitmap32()._merge(this, other, C.and, false, false);
  }

  or(other) {
    return new RoaringBitmap32()._merge(this, other, C.or, true, true);
  }

  xor(other) {
    return new RoaringBitmap32()._merge(this, other, C.xor, true, true);
  }

  andNot(other) {
    return new RoaringBitmap32()._merge(this, other, C.andNot, true, false);
  }

  andInPlace(other) {
    return this._merge(this, other, C.and, false, false);
  }

  orInPlace(other) {
    return this._merge(this, other, C.orInPlace, true, true);
  }

  xorInPlace(other) {
    return this._merge(this, other, C.xor, true, true);
  }

  andNotInPlace(other) {
    return this._merge(this, other, C.andNot, true, false);
  }

  /** The union of any number of bitmaps. */
  static orMany(bitmaps) {
    const byKey = new Map();
    for (const bitmap of bitmaps) {
      checkBitmap(bitmap);
      for (let i = 0; i < bitmap._keys.length; i++) {
        const key = bitmap._keys[i];
        const list = byKey.get(key);
        if (list === undefined) byKey.set(key, [bitmap._containers[i]]);
        else list.push(bitmap._containers[i]);
      }
    }
    const result = new RoaringBitmap32();
    result._keys = [...byKey.keys()].sort((a, b) => a - b);
    result._containers = result._keys.map((key) => C.orMany(byKey.get(key)));
    return result;
  }

  /** The intersection of at least one bitmap. */
  static andMany(bitmaps) {
    return andMany(bitmaps, checkBitmap);
  }

  /** The values that are in an odd number of the given bitmaps. */
  static xorMany(bitmaps) {
    const result = new RoaringBitmap32();
    for (const bitmap of bitmaps) result.xorInPlace(bitmap);
    return result;
  }

  andCardinality(other) {
    checkBitmap(other);
    let count = 0;
    let i = 0;
    let j = 0;
    while (i < this._keys.length && j < other._keys.length) {
      if (this._keys[i] < other._keys[j]) i++;
      else if (this._keys[i] > other._keys[j]) j++;
      else count += C.andCardinality(this._containers[i++], other._containers[j++]);
    }
    return count;
  }

  orCardinality(other) {
    return this.size + other.size - this.andCardinality(other);
  }

  xorCardinality(other) {
    return this.size + other.size - 2 * this.andCardinality(other);
  }

  andNotCardinality(other) {
    return this.size - this.andCardinality(other);
  }

  /** The Jaccard index |A and B| / |A or B| (NaN if both are empty). */
  jaccard(other) {
    const common = this.andCardinality(other);
    return common / (this.size + other.size - common);
  }

  intersects(other) {
    checkBitmap(other);
    let i = 0;
    let j = 0;
    while (i < this._keys.length && j < other._keys.length) {
      if (this._keys[i] < other._keys[j]) i++;
      else if (this._keys[i] > other._keys[j]) j++;
      else if (C.intersects(this._containers[i++], other._containers[j++])) return true;
    }
    return false;
  }

  isSubsetOf(other) {
    checkBitmap(other);
    if (this._keys.length > other._keys.length) return false;
    return this._keys.every((key, i) => {
      const j = other._find(key);
      return j >= 0 && C.isSubset(this._containers[i], other._containers[j]);
    });
  }

  equals(other) {
    return (
      other instanceof RoaringBitmap32 &&
      this._keys.length === other._keys.length &&
      this._keys.every((key, i) => key === other._keys[i]) &&
      this._containers.every((c, i) => C.equals(c, other._containers[i]))
    );
  }

  /** Adds an integer to all values, dropping those that leave [0, 2^32). */
  addOffset(offset) {
    if (!Number.isSafeInteger(offset)) {
      throw new RangeError(`expected an integer, got ${String(offset)}`);
    }
    const result = new RoaringBitmap32();
    const high = Math.floor(offset / 65536);
    const low = offset - high * 65536;
    // a container ends up over one or two consecutive keys
    const append = (key, c) => {
      if (c === null || key < 0 || key > 0xffff) return;
      const last = result._keys.length - 1;
      if (last >= 0 && result._keys[last] === key) {
        result._containers[last] = C.orInPlace(result._containers[last], c);
      } else {
        result._keys.push(key);
        result._containers.push(c);
      }
    };
    this._keys.forEach((key, i) => {
      const c = this._containers[i];
      if (low === 0) {
        append(key + high, C.clone(c));
      } else {
        append(key + high, C.shift(c, low));
        append(key + high + 1, C.shift(c, low - 65536));
      }
    });
    return result;
  }

  // -------------------------------------------------------------------------
  // Memory

  clone() {
    const result = new RoaringBitmap32();
    result._keys = this._keys.slice();
    result._containers = this._containers.map(C.clone);
    return result;
  }

  /**
   * Uses run containers wherever they are smaller. Returns whether the bitmap
   * has run containers. Usually worth calling before serialize().
   */
  runOptimize() {
    this._containers = this._containers.map(C.runOptimize);
    return this._containers.some((c) => c.type === C.RUN);
  }

  /** Converts run containers to the other types. Returns whether it had any. */
  removeRunCompression() {
    const had = this._containers.some((c) => c.type === C.RUN);
    this._containers = this._containers.map(C.removeRuns);
    return had;
  }

  /** Releases the memory reserved for future insertions. */
  shrinkToFit() {
    this._containers.forEach(C.shrink);
    return this;
  }

  /** The number of containers of each type. */
  statistics() {
    const count = (type) => this._containers.filter((c) => c.type === type).length;
    return {
      containers: this._containers.length,
      arrayContainers: count(C.ARRAY),
      bitsetContainers: count(C.BITSET),
      runContainers: count(C.RUN),
    };
  }

  // -------------------------------------------------------------------------
  // Serialization: https://github.com/RoaringBitmap/RoaringFormatSpec

  _headerSize() {
    const n = this._keys.length;
    if (!this._containers.some((c) => c.type === C.RUN)) return 8 + 8 * n;
    return 4 + ((n + 7) >>> 3) + (n < NO_OFFSET_THRESHOLD ? 4 : 8) * n;
  }

  /** Size in bytes of the result of serialize(). */
  serializedSize() {
    return this._containers.reduce(
      (sum, c) => sum + C.serializedSize(c),
      this._headerSize(),
    );
  }

  /** The bitmap in the portable format, shared with Java, C, C++, Go, etc. */
  serialize() {
    const bytes = new Uint8Array(this.serializedSize());
    this._write(bytes, 0);
    return bytes;
  }

  /** Writes serializedSize() bytes at `pos`, returns the following position. */
  _write(bytes, pos) {
    const { _keys: keys, _containers: containers } = this;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = keys.length;
    const begin = pos;
    let target = begin + this._headerSize();
    const hasRun = containers.some((c) => c.type === C.RUN);
    if (hasRun) {
      view.setUint32(pos, COOKIE | ((n - 1) << 16), true);
      pos += 4;
      containers.forEach((c, i) => {
        if (c.type === C.RUN) bytes[pos + (i >>> 3)] |= 1 << (i & 7);
      });
      pos += (n + 7) >>> 3;
    } else {
      view.setUint32(pos, COOKIE_NO_RUN, true);
      view.setUint32(pos + 4, n, true);
      pos += 8;
    }
    const offsets = pos + 4 * n;
    const hasOffsets = !hasRun || n >= NO_OFFSET_THRESHOLD;
    for (let i = 0; i < n; i++) {
      const c = containers[i];
      view.setUint16(pos + 4 * i, keys[i], true);
      view.setUint16(pos + 4 * i + 2, c.card - 1, true);
      if (hasOffsets) view.setUint32(offsets + 4 * i, target - begin, true);
      C.write(c, bytes, target);
      target += C.serializedSize(c);
    }
    return target;
  }

  /**
   * Reads a bitmap in the portable format. Data that follows it is ignored.
   * Throws a RoaringFormatError if the data is not valid.
   */
  static deserialize(source) {
    return RoaringBitmap32._read(asBytes(source), 0).bitmap;
  }

  /** Like deserialize, but from a position, and also returns where it ends. */
  static deserializeAt(source, position = 0) {
    checkPosition(position);
    return RoaringBitmap32._read(asBytes(source), position);
  }

  static _read(bytes, pos) {
    const need = (count) => {
      if (count > bytes.length - pos) throw new RoaringFormatError("truncated data");
    };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    need(4);
    const cookie = view.getUint32(pos, true);
    pos += 4;
    let n;
    let runFlags = -1; // position of the run flags
    if ((cookie & 0xffff) === COOKIE) {
      n = (cookie >>> 16) + 1;
      runFlags = pos;
      need((n + 7) >>> 3);
      pos += (n + 7) >>> 3;
    } else if (cookie === COOKIE_NO_RUN) {
      need(4);
      n = view.getUint32(pos, true);
      pos += 4;
      if (n > 65536) throw new RoaringFormatError("too many containers");
    } else {
      throw new RoaringFormatError("unknown cookie");
    }
    const header = pos;
    // Containers are contiguous, so we do not need the offsets.
    const hasOffsets = runFlags < 0 || n >= NO_OFFSET_THRESHOLD;
    need(hasOffsets ? 8 * n : 4 * n);
    pos += hasOffsets ? 8 * n : 4 * n;
    const bitmap = new RoaringBitmap32();
    let previousKey = -1;
    for (let i = 0; i < n; i++) {
      const key = view.getUint16(header + 4 * i, true);
      const card = view.getUint16(header + 4 * i + 2, true) + 1;
      if (key <= previousKey) throw new RoaringFormatError("keys are not sorted");
      previousKey = key;
      let c;
      if (runFlags >= 0 && (bytes[runFlags + (i >>> 3)] >>> (i & 7)) & 1) {
        need(2);
        const runs = view.getUint16(pos, true);
        pos += 2;
        need(4 * runs);
        c = C.readRuns(bytes, pos, runs, card);
        pos += 4 * runs;
      } else if (card <= C.MAX_ARRAY) {
        need(2 * card);
        c = C.readArray(bytes, pos, card);
        pos += 2 * card;
      } else {
        need(C.BITSET_BYTES);
        c = C.readBitset(bytes, pos, card);
        pos += C.BITSET_BYTES;
      }
      if (typeof c === "string") throw new RoaringFormatError(c);
      bitmap._keys.push(key);
      bitmap._containers.push(c);
    }
    return { bitmap, end: pos };
  }
}

function checkBitmap(x) {
  if (!(x instanceof RoaringBitmap32)) {
    throw new TypeError("expected a RoaringBitmap32");
  }
}

export function checkPosition(position) {
  if (!Number.isSafeInteger(position) || position < 0) {
    throw new RangeError(`expected a position, got ${String(position)}`);
  }
}

/** The first values of a bitmap, for toString(). */
export function describe(bitmap, size) {
  const shown = [];
  for (const x of bitmap) {
    if (shown.length === 20) {
      shown.push(`... ${size} values`);
      break;
    }
    shown.push(x);
  }
  return `{${shown.join(", ")}}`;
}

/** Shared by the 32-bit and 64-bit classes. */
export function andMany(bitmaps, check) {
  const list = [...bitmaps];
  if (list.length === 0) throw new TypeError("expected at least one bitmap");
  list.forEach(check);
  // starting with the smallest bitmaps is faster
  list.sort((a, b) => a._keys.length - b._keys.length);
  if (list.length === 1) return list[0].clone();
  const result = list[0].and(list[1]);
  for (let i = 2; i < list.length && !result.isEmpty(); i++) {
    result.andInPlace(list[i]);
  }
  return result;
}
