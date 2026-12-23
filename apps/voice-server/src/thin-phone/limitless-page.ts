// A Limitless Pendant's raw page (a `StorageBufferMsg`, docs/voice/research/pendant.md) read as Kit's
// `DeviceKind.decodePage` reads it: its clock, and each 20 ms Opus packet at its own offset. The bytes come from a
// device, so anything malformed makes the page a known gap, never a guess and never a throw.

import { PACKET_MS, PIECE_MS } from "./page-rules";

// One field's value: a varint as a signed number, a length-delimited field as its bytes, null for the fixed widths
// (no field read here uses them).
type Value = number | Uint8Array | null;
type Message = [field: number, value: Value][];

class Malformed extends Error {}

const MAX_FIELD = 536_870_911;
// Seven bytes hold 49 bits, exact in a double; a longer varint is a negative number (or noise).
const EXACT_BYTES = 7;

// Protobuf's wire format, as Kit's `ProtoMessage` reads it.
function parseMessage(bytes: Uint8Array): Message {
  const message: Message = [];
  let at = 0;
  const varint = () => {
    const first = bytes[at];
    if (first !== undefined && first < 128) {
      at += 1;
      return first;
    }
    let low = 0;
    let wide = 0n;
    for (let i = 0; i < 10; i += 1) {
      const byte = bytes[at];
      if (byte === undefined || (i === 9 && byte > 1)) {
        throw new Malformed("varint");
      }
      at += 1;
      if (i < EXACT_BYTES) {
        low += (byte % 128) * 128 ** i;
      } else {
        wide += BigInt(byte % 128) * 128n ** BigInt(i);
      }
      if (byte < 128) {
        return i < EXACT_BYTES
          ? low
          : Number(BigInt.asIntN(64, wide + BigInt(low)));
      }
    }
    throw new Malformed("varint");
  };
  const take = (length: number) => {
    if (length < 0 || length > bytes.length - at) {
      throw new Malformed("truncated");
    }
    at += length;
    return bytes.subarray(at - length, at);
  };
  const value = (wire: number): Value => {
    switch (wire) {
      case 0:
        return varint();
      case 1:
        take(8);
        return null;
      case 2:
        return take(varint());
      case 5:
        take(4);
        return null;
      default:
        throw new Malformed("wire type");
    }
  };
  while (at < bytes.length) {
    const key = varint();
    const field = Math.floor(key / 8);
    if (field < 1 || field > MAX_FIELD) {
      throw new Malformed("field number");
    }
    message.push([field, value(key % 8)]);
  }
  return message;
}

// Protobuf's "last one wins"; a value of another wire type is ignored.
const numberOf = (message: Message, field: number) => {
  const last = message.findLast(
    ([f, v]) => f === field && typeof v === "number"
  )?.[1];
  return typeof last === "number" ? last : undefined;
};
const allBytes = (message: Message, field: number) =>
  message.flatMap(([f, v]) =>
    f === field && v instanceof Uint8Array ? [v] : []
  );
const NOTHING = new Uint8Array();
const childOf = (message: Message, field: number) =>
  parseMessage(allBytes(message, field).at(-1) ?? NOTHING);

// Where a page's packets may play after it opened, ms: the Pendant's first one can be a few ms early, and it stops
// storing about 5 s after the last sound. An offset outside is corrupt, and would throw the source's clock with it.
const EARLIEST_OFFSET_MS = -1000;
const LATEST_OFFSET_MS = PIECE_MS;

// A stored page as sound, whatever its codec.
export interface DecodedPage {
  // Opus packets in page order: field 4, else field 5 (manual beamforming), never split. None on a page of status,
  // buttons or logs alone.
  frames: Uint8Array[];
  // Why its audio, if any, can't be read: a gap in the timeline. The stored bytes stay.
  gap: "encrypted" | "unreadable" | null;
  // When each packet plays, ms after the page opened; left out, back to back from its stamp.
  offsets?: number[];
  // The device's clock when the page opened, epoch ms; null when it was never set.
  stampMs: number | null;
}

const gapOf = (gap: "encrypted" | "unreadable"): DecodedPage => ({
  frames: [],
  gap,
  stampMs: null,
});

export function limitlessPage(bytes: Uint8Array): DecodedPage {
  try {
    const buffer = parseMessage(bytes);
    // `flash_page_error`: the Pendant says the page holds nothing usable.
    if ((numberOf(buffer, 7) ?? 0) !== 0) {
      return gapOf("unreadable");
    }
    const page = childOf(buffer, 6);
    const stamp = numberOf(page, 1);
    if (stamp === undefined) {
      return gapOf("unreadable");
    }
    const frames: Uint8Array[] = [];
    const offsets: number[] = [];
    let encrypted = false;
    for (const raw of allBytes(page, 3)) {
      const chunk = parseMessage(raw);
      const audio = childOf(chunk, 2);
      // Another host pushed a server key: nothing on the page is read as audio.
      encrypted ||= audio.some(([field]) => field === 13);
      const kept = (field: number) =>
        allBytes(audio, field).filter((p) => p.length > 0);
      const beamformed = kept(4);
      const packets = beamformed.length > 0 ? beamformed : kept(5);
      for (const [i, packet] of packets.entries()) {
        frames.push(packet);
        offsets.push((numberOf(chunk, 1) ?? 0) + i * PACKET_MS);
      }
    }
    if (encrypted) {
      return gapOf("encrypted");
    }
    const isCorrupt =
      frames.length * PACKET_MS > PIECE_MS ||
      offsets.some((o) => o < EARLIEST_OFFSET_MS || o > LATEST_OFFSET_MS);
    return isCorrupt
      ? gapOf("unreadable")
      : { frames, gap: null, offsets, stampMs: stamp };
  } catch (error) {
    if (error instanceof Malformed) {
      return gapOf("unreadable");
    }
    throw error;
  }
}
