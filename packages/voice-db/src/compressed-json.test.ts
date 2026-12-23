import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { eq } from "drizzle-orm";

import type { PlainTranscripts } from "./index";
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

test("plain-text transcripts of v0.10 and older are compressed once, after one snapshot, and read back whole", () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-plain-"));
  const file = join(dir, "archive.sqlite");
  const snapshots = () =>
    readdirSync(dir).filter((f) =>
      f.startsWith("archive.before-zstd-transcripts.")
    );
  const ids = Array.from(
    { length: 75 },
    (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`
  );
  try {
    const old = connect(file);
    migrateDb(old);
    expect(snapshots()).toEqual([]);
    for (const id of ids) {
      old
        .insert(transcriptionJobs)
        .values({
          audioSha256: `sha-${id}`,
          billableSeconds: 30,
          id,
          preparedDurationSeconds: 30,
          settings: { keyterms: [], languageCode: "en", numSpeakers: null },
          settingsHash: `hash-${id}`,
          state: "completed",
        })
        .run();
      old.$client
        .query(
          "insert into transcripts (job_id, language_code, parsed, parser_version, raw, created_at) values (?, 'en', ?, 1, ?, 1000)"
        )
        .run(id, JSON.stringify(SAMPLE_PARSED), JSON.stringify(SAMPLE_RAW));
    }
    old.$client.close(true);

    const db = connect(file);
    try {
      // No room for the snapshot (a folder stands where it is copied): the server starts, and nothing is converted.
      const taken = join(dir, "archive.before-zstd-transcripts.partial");
      mkdirSync(join(taken, "x"), { recursive: true });
      const steps: string[] = [];
      const tell = (step: PlainTranscripts) => {
        steps.push(step.state);
      };
      migrateDb(db, tell);
      expect(steps).toEqual(["started", "skipped"]);
      expect(
        db.$client
          .query(
            "select count(*) as n from transcripts where typeof(raw) = 'text'"
          )
          .get()
      ).toEqual({ n: 75 });
      rmSync(taken, { force: true, recursive: true });

      migrateDb(db, tell);
      migrateDb(db, tell);
      expect(steps.slice(2)).toEqual(["started", "done"]);
      const rows = db.select().from(transcripts).all();
      expect(rows.map((row) => row.jobId).toSorted()).toEqual(ids);
      for (const row of rows) {
        expect(row.parsed).toEqual(SAMPLE_PARSED);
        expect(row.raw).toEqual(SAMPLE_RAW);
      }
    } finally {
      db.$client.close(true);
    }
    expect(snapshots()).toHaveLength(1);
    const kept = new Database(join(dir, snapshots()[0] ?? ""), {
      readonly: true,
    });
    expect(
      kept
        .query(
          "select count(*) as n from transcripts where typeof(raw) = 'text'"
        )
        .get()
    ).toEqual({ n: 75 });
    kept.close(true);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
