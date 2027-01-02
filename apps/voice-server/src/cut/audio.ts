// Ogg Opus (RFC 7845) without decoding: measures uploaded audio, so the cost guard never trusts a
// client-declared duration, and joins speech fragments into one job's audio by moving packets.
import type { JobMap } from "@voice/db/schema";

import type { Interval } from "../shared/index";
import { oggOpusSeconds, readOggOpus, startsOf } from "../shared/index";

const OGG_CAPTURE = 0x4f_67_67_53; // "OggS"
const GRANULES_PER_MS = 48;
const PAGE_HEADER_BYTES = 27;
const PACKETS_PER_PAGE = 50;
// The serial and the tags the phone's own writer uses (`OggOpusWriter`), so a joined file reads like a block.
const SERIAL = 0x6c_69_66_65;
const ascii = (text: string) => [...new TextEncoder().encode(text)];
const TAGS = new Uint8Array([
  ...ascii("OpusTags"),
  ...[4, 0, 0, 0],
  ...ascii("life"),
  ...[0, 0, 0, 0],
]);

// An Ogg Opus file's audio packets, or null when it isn't one.
export const oggOpusPackets = (bytes: Uint8Array) =>
  readOggOpus(bytes)?.audio ?? null;

export { oggOpusSeconds } from "../shared/index";

// 48 kHz samples of an Opus frame by its TOC configuration (RFC 6716, 3.1): SILK, hybrid, CELT.
const FRAME_SAMPLES = [
  ...[1, 2, 3].flatMap(() => [480, 960, 1920, 2880]),
  ...[480, 960, 480, 960],
  ...[1, 2, 3, 4].flatMap(() => [120, 240, 480, 960]),
];

// 48 kHz samples one Opus packet decodes to: its frame size times one, two, or (code 3) the count
// in its second byte.
function packetSamples([toc = 0, frames = 0]: Uint8Array) {
  const count = [1, 2, 2, frames % 64][toc % 4] ?? 0;
  return (FRAME_SAMPLES[Math.floor(toc / 8)] ?? 0) * count;
}

const UINT32_MOD = 2 ** 32;
const UINT32_TOP_BIT = 2 ** 31;
const CRC_POLY = 0x04_c1_1d_b7;

function xor32(a: number, b: number): number {
  let out = 0;
  let bit = 1;
  let x = a;
  let y = b;
  while (x > 0 || y > 0) {
    if (x % 2 !== y % 2) {
      out += bit;
    }
    x = Math.floor(x / 2);
    y = Math.floor(y / 2);
    bit *= 2;
  }
  return out;
}

// Ogg's CRC-32: polynomial 0x04C11DB7, not reflected, starting at 0.
const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index * 2 ** 24;
  for (let bit = 0; bit < 8; bit += 1) {
    const shifted = (value * 2) % UINT32_MOD;
    value = value >= UINT32_TOP_BIT ? xor32(shifted, CRC_POLY) : shifted;
  }
  return value;
});

function oggPage(
  packets: Uint8Array[],
  granule: number,
  sequence: number,
  flags: number
) {
  const lacing = packets.flatMap((p) => [
    ...Array.from({ length: Math.floor(p.length / 255) }, () => 255),
    p.length % 255,
  ]);
  const page = concatTypedArrays(
    [new Uint8Array(PAGE_HEADER_BYTES), new Uint8Array(lacing), ...packets],
    Uint8Array
  );
  const view = new DataView(page.buffer);
  view.setUint32(0, OGG_CAPTURE);
  page[5] = flags;
  view.setBigInt64(6, BigInt(granule), true);
  view.setUint32(14, SERIAL, true);
  view.setUint32(18, sequence, true);
  page[26] = lacing.length;
  let crc = 0;
  for (const byte of page) {
    const tableIndex = xor32(Math.floor(crc / 2 ** 24), byte);
    crc = xor32((crc * 256) % UINT32_MOD, CRC_TABLE[tableIndex] ?? 0);
  }
  view.setUint32(22, crc, true);
  return page;
}

// One Ogg Opus file of speech and the map that places it in capture time.
export interface MappedAudio {
  audio: Uint8Array;
  map: JobMap;
}

// Joins fragments, in order, into one Ogg Opus stream by moving their packets: no decoding, so no
// loss. The first fragment's OpusHead leads; each later fragment's encoder delay (its pre-skip)
// and the previous one's padding stay in the audio, so its stretches start a few ms off the
// uniform separator rule, and the map's `starts` says exactly where each begins. The stream ends
// with the last stretch, its trailing separator trimmed. Null when a fragment isn't Ogg Opus,
// keeps no stretch, or its map runs past its audio.
// ponytail: every fragment is taken to share the first's channels and input rate (the phone renders
// them all alike), and 50 packets fill at most 255 lacing values only below 1,275 bytes a packet
// (24 kbps makes about 60); compare the OpusHeads and cut pages by lacing count if that changes.
export function joinOggOpus(fragments: MappedAudio[]): MappedAudio | null {
  const head = fragments[0] && readOggOpus(fragments[0].audio);
  if (!head) {
    return null;
  }
  const map: Required<JobMap> = {
    segments: [],
    separatorMs: fragments[0]?.map.separatorMs ?? 0,
    starts: [],
  };
  const packets: { at: number; packet: Uint8Array }[] = [];
  let decoded = 0;
  for (const fragment of fragments) {
    const file = readOggOpus(fragment.audio);
    const end = keptEnd(fragment.map);
    if (!file || end === null || end * GRANULES_PER_MS > file.samples) {
      return null;
    }
    const shift = (decoded + file.preSkip - head.preSkip) / GRANULES_PER_MS;
    map.segments.push(...fragment.map.segments);
    map.starts.push(...startsOf(fragment.map).map((s) => s + shift));
    for (const packet of file.audio) {
      packets.push({ at: decoded, packet });
      decoded += packetSamples(packet);
    }
  }
  const end = head.preSkip + (keptEnd(map) ?? 0) * GRANULES_PER_MS;
  // Packets wholly past the end are the trailing separator: left out.
  const kept = packets.filter((p) => p.at < end).map((p) => p.packet);
  return { audio: oggOpusFile(head.head, kept, end), map };
}

// An Ogg Opus file of `packets` after the OpusHead `head`, ending at granule `end` (48 kHz samples,
// pre-skip included), 50 packets a page.
function oggOpusFile(head: Uint8Array, packets: Uint8Array[], end: number) {
  const pages = [oggPage([head], 0, 0, 0x02), oggPage([TAGS], 0, 1, 0)];
  let done = 0;
  for (let at = 0; at < packets.length; at += PACKETS_PER_PAGE) {
    const page = packets.slice(at, at + PACKETS_PER_PAGE);
    done += page.reduce((sum, p) => sum + packetSamples(p), 0);
    const last = at + PACKETS_PER_PAGE >= packets.length;
    pages.push(oggPage(page, last ? end : done, pages.length, last ? 0x04 : 0));
  }
  return concatTypedArrays(pages, Uint8Array);
}

// Where a stretch of a cut came from: `at` seconds in the cut are `from` seconds in the original.
export interface CutSpan {
  at: number;
  from: number;
}

// The packets of an Ogg Opus file wholly inside `ranges` (seconds of its audio, sorted, apart),
// moved into one Ogg Opus file as joinOggOpus does: no decoding, so no loss, to the packet (20 ms).
// Null when it isn't Ogg Opus or no packet fits inside a range.
export function cutOggOpus(bytes: Uint8Array, ranges: [number, number][]) {
  const file = readOggOpus(bytes);
  if (!file) {
    return null;
  }
  const seconds = (samples: number) =>
    (samples - file.preSkip) / (GRANULES_PER_MS * 1000);
  const kept: Uint8Array[] = [];
  const spans: CutSpan[] = [];
  let decoded = 0;
  let out = 0;
  let open = -1;
  for (const packet of file.audio) {
    const at = seconds(decoded);
    // A packet straddling either boundary may contain speech that must stay local.
    const until = seconds(decoded + packetSamples(packet));
    const range = ranges.findIndex(
      ([start, end]) => start <= at && until <= end
    );
    if (range !== -1) {
      if (range !== open) {
        spans.push({ at: seconds(out), from: at });
      }
      kept.push(packet);
      out += packetSamples(packet);
    }
    open = range;
    decoded += packetSamples(packet);
  }
  return kept.length > 0
    ? { audio: oggOpusFile(file.head, kept, out), spans }
    : null;
}

// What of a mapped file was captured in `ranges`, by whole packets as cutOggOpus: a file of its own and the map of what is
// really in it. Null when nothing is.
export function cutToCapture({ audio, map }: MappedAudio, ranges: Interval[]) {
  const starts = startsOf(map);
  const stretches = map.segments.flatMap(([from, to], i) =>
    ranges.flatMap(([a, b]) => {
      const start = Math.max(from, a);
      const end = Math.min(to, b);
      const shift = from - (starts[i] ?? 0);
      return start < end ? [{ end, shift, start }] : [];
    })
  );
  const file = cutOggOpus(
    audio,
    stretches.map(({ end, shift, start }): Interval => [
      (start - shift) / 1000,
      (end - shift) / 1000,
    ])
  );
  const length = file ? oggOpusSeconds(file.audio) : null;
  if (file === null || length === null) {
    return null;
  }
  const out: Required<JobMap> = { segments: [], separatorMs: 0, starts: [] };
  for (const [i, { at, from }] of file.spans.entries()) {
    // The encoder's delay is cut from the first packet's front as it plays.
    const start = Math.max(at, 0);
    const ms = Math.floor(((file.spans[i + 1]?.at ?? length) - start) * 1000);
    const inFile = (from + start - at) * 1000;
    const own = stretches.find(
      (s) => s.start - s.shift <= from * 1000 && inFile < s.end - s.shift
    );
    if (own && ms > 0) {
      const captured = Math.round(inFile + own.shift);
      out.segments.push([captured, captured + ms]);
      out.starts.push(start * 1000);
    }
  }
  return out.segments.length > 0 ? { audio: file.audio, map: out } : null;
}

// 16 kHz mono Pendant packets as an Ogg Opus file of `ms` milliseconds, as they are: no pre-skip,
// so each packet plays where the timeline put it.
export function pendantOggOpus(packets: Uint8Array[], ms: number) {
  const head = new Uint8Array([
    ...ascii("OpusHead"),
    1,
    1,
    0,
    0,
    ...[0x80, 0x3e, 0, 0],
    0,
    0,
    0,
  ]);
  return oggOpusFile(head, packets, ms * GRANULES_PER_MS);
}

// Where a map's last kept stretch ends in its audio (ms), or null when it keeps none.
function keptEnd(map: JobMap) {
  const last = map.segments.at(-1);
  return last ? (startsOf(map).at(-1) ?? 0) + last[1] - last[0] : null;
}

/** Joins samples or bytes preserving values and respecting each view's bounds. */
export const concatTypedArrays = <
  T extends Uint8Array<ArrayBuffer> | Float32Array<ArrayBuffer>,
>(
  parts: (Uint8Array | Float32Array)[],
  ArrayType: new (length: number) => T
): T => {
  const out = new ArrayType(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};
