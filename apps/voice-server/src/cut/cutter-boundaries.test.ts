import { describe, expect, it } from "bun:test";
import { sources, speechFragments, transcriptionJobs } from "@voice/db/schema";
import { memoryAudioStore } from "../store/audio-store";
import { testDb } from "../test-support/testing";
import { priceAdmission } from "../transcribe/scribe-pricing";
import { pendantOggOpus } from "./audio";
import { cut } from "./cutter";

const timing = {
  base: Date.parse("2026-12-01T00:00:00Z"),
  idle: 200_000,
  separator: 400,
  packetMs: 20,
  toc: 8,
};
const boundaries = [
  {
    name: "pause",
    spans: [
      { start: 0, end: 65_000 },
      { start: 75_000, end: 80_000 },
    ],
  },
  {
    name: "cap",
    spans: [
      { start: 0, end: 95_000 },
      { start: 99_000, end: 129_000 },
      { start: 130_000, end: 135_000 },
    ],
  },
];
const seed = async (
  spans: { start: number; end: number }[]
): Promise<
  ReturnType<typeof testDb> & { audio: ReturnType<typeof memoryAudioStore> }
> => {
  const env = testDb();
  const audio = memoryAudioStore();
  env.db
    .insert(sources)
    .values({
      id: "pendant-test",
      heardThrough: new Date(timing.base + timing.idle),
      sentThrough: new Date(timing.base + timing.idle),
    })
    .run();
  await Promise.all(
    spans.map(async ({ start, end }, i): Promise<void> => {
      const key = `fragments/${i}.ogg`;
      await audio.put(
        key,
        pendantOggOpus(
          Array.from(
            { length: (end - start) / timing.packetMs },
            () => new Uint8Array([timing.toc, 0])
          ),
          end - start
        )
      );
      env.db
        .insert(speechFragments)
        .values({
          id: `fragment-${i}`,
          sourceId: "pendant-test",
          audioSha256: key,
          objectKey: key,
          captureStart: new Date(timing.base + start),
          captureEnd: new Date(timing.base + end),
          pages: [[i + 1, i + 1]],
          map: {
            segments: [[timing.base + start, timing.base + end]],
            separatorMs: timing.separator,
          },
        })
        .run();
    })
  );
  return { ...env, audio };
};
describe("cutter boundary decisions", () => {
  it.each(boundaries)(
    "voice-queue-and-backup-bounded: $name keeps its lookahead decision with an idle phone",
    async ({ spans }: (typeof boundaries)[number]): Promise<void> => {
      const env = await seed(spans);
      try {
        await cut(
          env.db,
          env.audio,
          () => new Date(timing.base + timing.idle),
          timing.base + timing.idle,
          priceAdmission
        );
        expect(
          env.db
            .select({
              pages: transcriptionJobs.pages,
              endedOnSilence: transcriptionJobs.endedOnSilence,
            })
            .from(transcriptionJobs)
            .all()
        ).toContainEqual({ pages: [[1, 1]], endedOnSilence: false });
      } finally {
        env.drop();
      }
    }
  );
});
