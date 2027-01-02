import { expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import { sources, speechFragments, transcriptionJobs } from "@voice/db/schema";
import { z } from "zod";

import { testDb } from "../../test-support/testing";
import { memoryAudioStore } from "../store/audio/audio-store";
import { sourcePages } from "../store/jobs/jobs";
import { priceAdmission } from "../transcribe/mai-pricing";
import { cut, storeFragment } from "./cutter";

test("voice-paid-work-maybe-billed-refused: crashes after object puts preserve pages and clean unowned audio", async () => {
  const env = testDb();
  const audio = memoryAudioStore();
  const dir = new URL("../../../../fixtures/fragments/", import.meta.url);
  const fixture = z
    .object({
      fragments: z.array(
        z.object({
          file: z.string(),
          segments: z.array(z.tuple([z.number(), z.number()])),
        })
      ),
      separatorMs: z.number(),
    })
    .parse(await Bun.file(new URL("fragments.json", dir)).json());
  const [first] = fixture.fragments;
  if (!first) {
    throw new Error("missing fixture fragment");
  }
  const bytes = await Bun.file(new URL(first.file, dir)).bytes();
  const upload = {
    audioSha256: sha256Hex(bytes),
    map: {
      segments: first.segments,
      separatorMs: fixture.separatorMs,
    },
    pages: [[1, 10]] as [number, number][],
    sourceId: "crash-fixture",
  };
  const end = upload.map.segments.at(-1)?.[1] ?? 0;
  const close = () => cut(env.db, audio, end + 60_000, priceAdmission);
  const fragments = () => env.db.select().from(speechFragments).all();
  const jobs = () => env.db.select().from(transcriptionJobs).all();
  try {
    env.db.$client.run(
      "create trigger reject_fragment before insert on speech_fragments begin select raise(abort, 'injected fragment crash'); end"
    );
    try {
      await expect(storeFragment(env.db, audio, upload, bytes)).rejects.toThrow(
        "injected fragment crash"
      );
      expect(fragments()).toHaveLength(0);
      expect([...audio.objects.keys()]).toEqual([]);
    } finally {
      env.db.$client.run("drop trigger reject_fragment");
    }
    await storeFragment(env.db, audio, upload, bytes);
    env.db
      .insert(sources)
      .values({
        heardThrough: new Date(end + 60_000),
        id: upload.sourceId,
        sentThrough: new Date(end + 60_000),
      })
      .run();
    env.db.$client.run(
      "create trigger reject_admission before insert on transcription_jobs begin select raise(abort, 'injected admission crash'); end"
    );
    try {
      await close();
      expect(jobs()).toHaveLength(0);
      expect(fragments()).toHaveLength(1);
      expect([...audio.objects.keys()]).toEqual([
        fragments()[0]?.objectKey ?? "",
      ]);
    } finally {
      env.db.$client.run("drop trigger reject_admission");
    }
    // Admission commits before fragment-object cleanup. A failed cleanup cannot release its pages.
    const remove = audio.delete;
    audio.delete = () =>
      Promise.reject(new Error("injected fragment cleanup crash"));
    try {
      await close();
      expect(jobs()).toHaveLength(1);
      expect(fragments()).toHaveLength(1);
      expect(fragments()[0]?.objectKey).toBeNull();
      await close();
      expect(jobs()).toHaveLength(1);
      expect(sourcePages(env.db, upload.sourceId).blocks).toEqual([
        { pages: upload.pages },
      ]);
    } finally {
      audio.delete = remove;
    }
  } finally {
    env.drop();
  }
});
