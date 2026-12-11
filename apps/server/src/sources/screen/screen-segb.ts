import { closeSync, openSync, readSync } from "node:fs";

/** A SEGB v2 file's record count, from its header. */
export function countOf(b: Buffer) {
  if (b.toString("latin1", 0, 4) !== "SEGB") {
    throw new Error("not a SEGB v2 file");
  }
  return b.readUInt32LE(4);
}

/**
 * The kept records of a SEGB v2 file (Biome's segment format): a 32-byte header, then records 4-byte aligned (an 8-byte
 * header, then protobuf), and at the end a table of 16-byte entries, the first record's last: where a record ends
 * (counted after the header), its state (1 kept; pruned ones are blanked; 0 not yet written) and its time.
 */
export function parseSegb(
  bytes: Uint8Array,
  fromIndex = 0,
  throughIndex = Number.POSITIVE_INFINITY
) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const total = countOf(b);
  const skip = fromIndex > 0 && fromIndex <= total ? fromIndex : 0;
  const records: Uint8Array[] = [];
  let start = 0;
  for (let i = 0; i < Math.min(total, throughIndex); i += 1) {
    const entry = b.length - 16 * (i + 1);
    const end = b.readUInt32LE(entry);
    const state = b.readUInt32LE(entry + 4);
    if (state === 0) {
      throw new Error("a record is still being written");
    }
    if (state === 1 && i >= skip) {
      records.push(b.subarray(32 + start + 8, 32 + end));
    }
    start = Math.ceil(end / 4) * 4;
  }
  return records;
}

/** A file's record count from its header alone; undefined when it can't be read, so its full read reports why. */
export function readHeadCount(path: string): number | undefined {
  const head = Buffer.alloc(8);
  try {
    const fd = openSync(path, "r");
    try {
      readSync(fd, head, 0, 8, 0);
    } finally {
      closeSync(fd);
    }
    return countOf(head);
  } catch {
    // Unreadable or not SEGB yet: its full read says why.
  }
  return undefined;
}
