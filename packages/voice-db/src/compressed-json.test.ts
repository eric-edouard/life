import { expect, test } from "bun:test";

import { eq } from "drizzle-orm";

import { connect, migrateDb } from "./index";
import { transcriptionJobs, transcripts } from "./schema";

const SAMPLE_PARSED = {
  languageCode: "en",
  languageProbability: 0.99,
  turns: [
    {
      end: 4.2,
      speakerId: "speaker_0",
      start: 0.1,
      text: "The archived transcript payload should compress cleanly with zstd.",
    },
  ],
  words: Array.from({ length: 80 }, (_, index) => ({
    end: index * 0.25 + 0.2,
    logprob: -0.05,
    spacing: index === 0 ? "" : " ",
    speakerId: index % 2 === 0 ? "speaker_0" : "speaker_1",
    start: index * 0.25,
    text: `token_${index % 12}`,
  })),
};

const SAMPLE_RAW = {
  language_code: "en",
  language_probability: 0.99,
  text: SAMPLE_PARSED.words.map((word) => word.text).join(" "),
  words: SAMPLE_PARSED.words.map((word) => ({
    end: word.end,
    logprob: word.logprob,
    speaker_id: word.speakerId,
    start: word.start,
    text: word.text,
    type: "word",
  })),
};

test("transcripts store zstd BLOBs and round-trip through Drizzle select, query and update", () => {
  const db = connect(":memory:");
  try {
    migrateDb(db);
    const jobId = "00000000-0000-4000-8000-000000000001";
    db.insert(transcriptionJobs)
      .values({
        audioSha256: `sha-${jobId}`,
        billableSeconds: 30,
        id: jobId,
        preparedDurationSeconds: 30,
        settings: { keyterms: [], languageCode: "en", numSpeakers: null },
        settingsHash: `hash-${jobId}`,
        state: "completed",
      })
      .run();
    db.insert(transcripts)
      .values({
        jobId,
        languageCode: "en",
        parsed: SAMPLE_PARSED,
        parserVersion: 1,
        raw: SAMPLE_RAW,
      })
      .run();

    const storage = db.$client
      .query<
        {
          parsedBytes: number;
          parsedType: string;
          rawBytes: number;
          rawType: string;
        },
        [string]
      >(
        `select typeof(raw) as rawType, length(raw) as rawBytes,
                typeof(parsed) as parsedType, length(parsed) as parsedBytes
         from transcripts where job_id = ?`
      )
      .get(jobId);
    expect(storage?.rawType).toBe("blob");
    expect(storage?.parsedType).toBe("blob");
    expect(storage?.rawBytes ?? Number.POSITIVE_INFINITY).toBeLessThan(
      JSON.stringify(SAMPLE_RAW).length / 3
    );
    expect(storage?.parsedBytes ?? Number.POSITIVE_INFINITY).toBeLessThan(
      JSON.stringify(SAMPLE_PARSED).length / 3
    );

    const selected = db
      .select({ parsed: transcripts.parsed, raw: transcripts.raw })
      .from(transcripts)
      .where(eq(transcripts.jobId, jobId))
      .get();
    expect(selected?.parsed).toEqual(SAMPLE_PARSED);
    expect(selected?.raw).toEqual(SAMPLE_RAW);

    const queried = db.query.transcripts
      .findFirst({ where: eq(transcripts.jobId, jobId) })
      .sync();
    expect(queried?.parsed).toEqual(SAMPLE_PARSED);
    expect(queried?.raw).toEqual(SAMPLE_RAW);

    const updated = { ...SAMPLE_PARSED, languageCode: "fr" };
    db.update(transcripts)
      .set({ languageCode: "fr", parsed: updated })
      .where(eq(transcripts.jobId, jobId))
      .run();
    const afterUpdate = db
      .select({ parsed: transcripts.parsed })
      .from(transcripts)
      .where(eq(transcripts.jobId, jobId))
      .get();
    expect(afterUpdate?.parsed).toEqual(updated);
  } finally {
    db.$client.close(true);
  }
});
