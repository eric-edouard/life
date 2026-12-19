import { expect, test } from "bun:test";

import { eachField, fieldsOf } from "./protobuf";

// Protobuf wire reader (sources/formats/protobuf.ts): valid wire types and malformed/truncated inputs.

test("reads varints, doubles, length-delimited slices and skips fixed32 in wire order", () => {
  const doubleBytes = new Uint8Array(8);
  new DataView(doubleBytes.buffer).setFloat64(0, 3.5, true);
  const payload = new Uint8Array([
    0x08,
    0xac,
    0x02, // field 1, varint 300
    0x11,
    ...doubleBytes, // field 2, fixed64 3.5
    0x1a,
    0x02,
    0x68,
    0x69, // field 3, bytes "hi"
    0x25,
    1,
    2,
    3,
    4, // field 4, fixed32 (skipped)
    0x2a,
    0x00, // field 5, empty bytes
    0x08,
    0x07, // field 1 again (last wins in fieldsOf)
  ]);
  const entries = [...eachField(payload)];
  expect(entries).toEqual([
    [1, 300],
    [2, 3.5],
    [3, new Uint8Array([0x68, 0x69])],
    [5, new Uint8Array()],
    [1, 7],
  ]);
  expect(fieldsOf(payload).get(1)).toBe(7);
  expect(fieldsOf(payload).get(2)).toBe(3.5);
});

test("whatsapp-details-truncated-protobuf: stops cleanly without throwing on truncated wire types, subarrays and random blobs", () => {
  // Truncated wire=1 (double) in its last 0..7 bytes — the RangeError crash in WhatsApp details.
  for (let tail = 0; tail < 8; tail += 1) {
    const buf = new Uint8Array([0x08, 0x05, 0x11, ...new Uint8Array(tail)]);
    expect([...eachField(buf)]).toEqual([[1, 5]]);
  }
  // Subarray with non-zero byteOffset whose underlying ArrayBuffer has plenty of bytes past the slice.
  const backing = new Uint8Array(32).fill(0x41);
  backing.set([0x08, 0x03, 0x11, 1, 2, 3], 4);
  expect([...eachField(backing.subarray(4, 10))]).toEqual([[1, 3]]);

  // Truncated wire=2 (declared length exceeds remaining bytes) never yields a partial slice.
  expect([...eachField(new Uint8Array([0x12, 0x0a, 1, 2, 3]))]).toEqual([]);
  // Truncated wire=2 length varint and huge length varint.
  expect([...eachField(new Uint8Array([0x12]))]).toEqual([]);
  expect([...eachField(new Uint8Array([0x12, 0x80]))]).toEqual([]);
  expect([
    ...eachField(new Uint8Array([0x12, 0xff, 0xff, 0xff, 0xff, 0x0f, 1, 2])),
  ]).toEqual([]);

  // Truncated wire=5 (fixed32) in its last 0..3 bytes.
  for (let tail = 0; tail < 4; tail += 1) {
    const buf = new Uint8Array([0x08, 0x09, 0x2d, ...new Uint8Array(tail)]);
    expect([...eachField(buf)]).toEqual([[1, 9]]);
  }

  // Truncated varint tag/value, overlong (>10-byte) varint, field 0, and invalid wire types.
  expect([...eachField(new Uint8Array([0x80]))]).toEqual([]);
  expect([...eachField(new Uint8Array([0x08]))]).toEqual([]);
  expect([...eachField(new Uint8Array([0x08, 0x80]))]).toEqual([]);
  expect([...eachField(new Uint8Array(12).fill(0x80))]).toEqual([]);
  expect([...eachField(new Uint8Array([0x00, 0x01]))]).toEqual([]);
  expect([...eachField(new Uint8Array([0x0b, 0x01]))]).toEqual([]);

  // Deterministic pseudo-random blobs never throw.
  let seed = 0x12_34_56_78;
  const nextByte = () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32;
    return seed % 256;
  };
  for (let n = 0; n < 200; n += 1) {
    const len = n % 40;
    const blob = Uint8Array.from({ length: len }, nextByte);
    expect(() => [...eachField(blob)]).not.toThrow();
  }
});
