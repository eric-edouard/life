// Reading the protobuf messages that apps keep in their stores (Apple Notes, Screen Time's records, WhatsApp's call details).

export type Field = number | Uint8Array;

const MAX_FIELD = 0x1f_ff_ff_ff;
const MAX_VARINT_BYTES = 10;

/** Reads one base-128 varint at `start`: `[value, nextOffset]`, or `undefined` when truncated or over 64 bits. */
function readVarint(
  buf: Uint8Array,
  start: number
): [number, number] | undefined {
  let n = 0;
  let i = start;
  const end = Math.min(buf.length, start + MAX_VARINT_BYTES);
  for (let shift = 1; i < end; shift *= 128) {
    const x = buf[i] ?? 0;
    i += 1;
    n += (x % 128) * shift;
    if (x < 128) {
      return [n, i];
    }
  }
  return undefined;
}

/** Reads one wire value at `i`: `[value, nextOffset]` (`undefined` value for skipped fixed32), or `undefined` when truncated or invalid. */
function readValue(
  buf: Uint8Array,
  view: DataView,
  wire: number,
  i: number
): [Field | undefined, number] | undefined {
  if (wire === 0) {
    return readVarint(buf, i);
  }
  if (wire === 1) {
    return i + 8 <= buf.length ? [view.getFloat64(i, true), i + 8] : undefined;
  }
  if (wire === 2) {
    const len = readVarint(buf, i);
    if (!len) {
      return undefined;
    }
    const [n, start] = len;
    return n <= buf.length - start
      ? [buf.subarray(start, start + n), start + n]
      : undefined;
  }
  if (wire === 5) {
    return i + 4 <= buf.length ? [undefined, i + 4] : undefined;
  }
  return undefined;
}

/** A protobuf message's fields in wire order: varints and doubles as numbers, length-delimited as bytes; fixed32 skipped. Stops on truncated or invalid wire data. */
export function* eachField(buf: Uint8Array): Generator<[number, Field]> {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let i = 0;
  while (i < buf.length) {
    const tag = readVarint(buf, i);
    if (!tag) {
      break;
    }
    const [key, afterTag] = tag;
    const field = Math.floor(key / 8);
    if (field < 1 || field > MAX_FIELD) {
      break;
    }
    const next = readValue(buf, view, key % 8, afterTag);
    if (!next) {
      break;
    }
    const [value, afterValue] = next;
    i = afterValue;
    if (value !== undefined) {
      yield [field, value];
    }
  }
}

/** A protobuf message's fields by number (the last one wins): varints and doubles as numbers, the rest as bytes. */
export const fieldsOf = (buf: Uint8Array) => new Map(eachField(buf));
