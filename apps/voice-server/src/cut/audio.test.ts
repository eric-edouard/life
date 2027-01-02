import { describe, expect, it, test } from "bun:test";

import { z } from "zod";

import { oggOpus } from "../../test-support/testing";
import { captureMillis, keptAt } from "../transcribe/transcript";
import {
  concatTypedArrays,
  cutOggOpus,
  cutToCapture,
  joinOggOpus,
  oggOpusPackets,
  oggOpusSeconds,
  pendantOggOpus,
} from "./audio";

test("Ogg Opus duration: last granule minus pre-skip, whole pages only", () => {
  expect(oggOpusSeconds(oggOpus(12.5))).toBe(12.5);
  expect(oggOpusSeconds(oggOpus(12.5, 0))).toBe(12.5);

  // A trailing page on which no packet ends (granule -1) keeps the previous granule.
  const file = oggOpus(3);
  const open = new Uint8Array([...file, ...file.subarray(-92)]);
  new DataView(open.buffer).setBigInt64(file.length + 6, -1n, true);
  expect(oggOpusSeconds(open)).toBe(3);

  expect(oggOpusSeconds(file.subarray(0, -1))).toBeNull();
  expect(oggOpusSeconds(file.subarray(0, 47))).toBeNull(); // OpusHead page only
  expect(oggOpusSeconds(new Uint8Array(64))).toBeNull();
});

// fixtures/fragments: three fragments of 1 kHz tone bursts, as the phone will render them (stretches
// 400 ms apart, a trailing separator), made with
//   ffmpeg -f lavfi -i "aevalsrc='0.5*sin(2*PI*1000*t)*between(t,0.3,0.35)…':s=16000:d=3.3" \
//     -ac 1 -c:a libopus -b:a 24k -map_metadata -1 -fflags +bitexact -flags:a +bitexact a.ogg
// Kit's AudioPipelineTests decode joined.ogg and find each tone where `starts` says.
const Stretch = z.tuple([z.number(), z.number()]);
const Mapped = z.object({
  audio: z.instanceof(Uint8Array),
  map: z.object({ segments: z.array(Stretch), separatorMs: z.number() }),
});
const FixtureSchema = z.object({
  fragments: z.array(
    z.object({
      file: z.string(),
      segments: z.array(Stretch),
    })
  ),
  joined: z.object({
    file: z.string(),
    seconds: z.number(),
    starts: z.array(z.number()),
  }),
  separatorMs: z.number(),
  tones: z.array(
    z.object({
      capture: z.number(),
      prepared: z.number(),
    })
  ),
});

const dir = new URL("../../../../fixtures/fragments/", import.meta.url);
const fixture = FixtureSchema.parse(
  await Bun.file(new URL("fragments.json", dir)).json()
);
const read = async (file: string) =>
  new Uint8Array(await Bun.file(new URL(file, dir)).arrayBuffer());
const fragments = await Promise.all(
  fixture.fragments.map(async (f) => ({
    audio: await read(f.file),
    map: { segments: f.segments, separatorMs: fixture.separatorMs },
  }))
);

test("joined fragments: exact length, and each stretch starts where its packets put it", async () => {
  const joined = joinOggOpus(fragments);
  if (!joined) {
    throw new Error("not joined");
  }
  // Fragment a holds 3.3 s after a 312-sample pre-skip: 166 packets of 20 ms, so b's audio
  // begins 3320 ms in, not at the uniform rule's 3300; b's 2.4 s take 121 packets, so c's at 5740.
  expect(joined.map).toEqual({
    segments: fixture.fragments.flatMap((f) => f.segments),
    separatorMs: 400,
    starts: fixture.joined.starts,
  });
  // The stream ends with c's last stretch: its trailing separator is trimmed.
  expect(oggOpusSeconds(joined.audio)).toBe(fixture.joined.seconds);
  for (const tone of fixture.tones) {
    expect(keptAt(joined.map, tone.capture)?.prepared).toBe(tone.prepared);
    expect(captureMillis(joined.map, tone.prepared / 1000)).toBe(tone.capture);
  }
  if (process.env.WRITE_WIRE !== undefined && process.env.WRITE_WIRE !== "") {
    await Bun.write(new URL(fixture.joined.file, dir), joined.audio);
  }
  expect(joined.audio).toEqual(await read(fixture.joined.file));
});

test("cut to capture times, a fragment keeps only what was said then, where its map says, and still joins", () => {
  const typed: unknown = fragments;
  const [a, b] = z.tuple([Mapped, Mapped]).rest(Mapped).parse(typed);
  const [first, second] = z
    .tuple([Stretch, Stretch])
    .rest(Stretch)
    .parse(a.map.segments);
  // All of its first stretch and the start of its second.
  const cut = cutToCapture(a, [[first[0], second[0] + 500]]);
  if (!cut) {
    throw new Error("nothing kept");
  }
  const kept = cut.map.segments;
  expect(kept).toHaveLength(2);
  // To a packet, and never past what was asked.
  const isWithin = (i: number, from: number, to: number) => {
    expect(kept[i]?.[0]).toBeWithin(from, from + 21);
    expect(kept[i]?.[1]).toBeWithin(to - 40, to + 1);
  };
  isWithin(0, ...first);
  isWithin(1, second[0], second[0] + 500);
  expect(joinOggOpus([cut, b])?.map.segments).toEqual([
    ...kept,
    ...b.map.segments,
  ]);
  expect(cutToCapture(a, [[0, 1]])).toBeNull();
});

test("a time in a seam moves forward to the next stretch; past the end there is none", () => {
  const joined = joinOggOpus(fragments);
  if (!joined) {
    throw new Error("not joined");
  }
  const b = joined.map.segments[2];
  // 3300 ms is where the uniform rule starts b; the joined audio is still in a's padding.
  expect(captureMillis(joined.map, 3.3)).toBe(b?.[0] ?? 0);
  expect(captureMillis(joined.map, 3.33)).toBe((b?.[0] ?? 0) + 10);
  expect(captureMillis(joined.map, 8.34)).toBeNull();
});

test("a fragment that isn't Ogg Opus, keeps nothing, or whose map outruns its audio joins nothing", () => {
  const [a] = fragments;
  if (!a) {
    throw new Error("missing fixture fragment");
  }
  expect(joinOggOpus([])).toBeNull();
  expect(
    joinOggOpus([{ audio: new Uint8Array(64), map: a.map }, a])
  ).toBeNull();
  expect(
    joinOggOpus([a, { ...a, map: { segments: [], separatorMs: 400 } }])
  ).toBeNull();
  // a's stretches end at 2.9 s of its 3.3 s; 0.5 s more is past its audio.
  const [first, second] = a.map.segments;
  if (!(first && second)) {
    throw new Error("expected two stretches in fixture fragment");
  }
  const [from, to] = second;
  expect(
    joinOggOpus([
      { ...a, map: { ...a.map, segments: [first, [from, to + 500]] } },
    ])
  ).toBeNull();
});

test("a cut keeps the packets contained in its ranges, and says where each range landed", () => {
  // 10 s of 20 ms packets (TOC 8: one SILK frame of 960 samples), each marked by its index.
  const packets = Array.from(
    { length: 500 },
    (_, i) => new Uint8Array([8, i % 256])
  );
  const cut = cutOggOpus(pendantOggOpus(packets, 10_000), [
    [1, 2],
    [5, 6],
  ]);
  expect(cut?.spans).toEqual([
    { at: 0, from: 1 },
    { at: 1, from: 5 },
  ]);
  expect(oggOpusSeconds(cut?.audio ?? new Uint8Array())).toBe(2);
  const kept = oggOpusPackets(cut?.audio ?? new Uint8Array()) ?? [];
  expect(kept.map((p) => p[1])).toEqual([
    ...Array.from({ length: 50 }, (_, i) => 50 + i),
    ...Array.from({ length: 50 }, (_, i) => (250 + i) % 256),
  ]);
  const clipped = cutOggOpus(pendantOggOpus(packets, 10_000), [[1.001, 1.079]]);
  expect(clipped?.spans).toEqual([{ at: 0, from: 1.02 }]);
  expect(
    oggOpusPackets(clipped?.audio ?? new Uint8Array())?.map((p) => p[1])
  ).toEqual([51, 52]);
  expect(cutOggOpus(pendantOggOpus(packets, 10_000), [[20, 21]])).toBeNull();
});

describe("typed array concatenation", () => {
  it("preserves values and view bounds without aliasing the inputs", () => {
    const outside = 99;
    const second = 2;
    const third = 3;
    const bytes = new Uint8Array([outside, 1, second, outside]);
    const joined = concatTypedArrays(
      [bytes.subarray(1, third), new Uint8Array(), new Uint8Array([third])],
      Uint8Array
    );
    expect([...joined]).toStrictEqual([1, second, third]);
    joined[0] = 0;
    expect(bytes[1]).toBe(1);
    expect(concatTypedArrays([], Uint8Array)).toStrictEqual(new Uint8Array());
  });
  it("keeps floating point samples and empty inputs", () => {
    const outside = 99;
    const third = 3;
    const quiet = -0.5;
    const soft = 0.25;
    const loud = 1.5;
    const samples = new Float32Array([outside, quiet, soft, outside]);
    expect([
      ...concatTypedArrays(
        [samples.subarray(1, third), new Float32Array([loud])],
        Float32Array
      ),
    ]).toStrictEqual([quiet, soft, loud]);
    expect(concatTypedArrays([], Float32Array)).toStrictEqual(
      new Float32Array()
    );
  });
});
