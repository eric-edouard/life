import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { countRows } from "@voice/db";
import {
  conversations,
  events,
  people as peopleTable,
  speakerAssignments,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { Row } from "../../test-support/recognize-fixture";
import {
  app,
  assignSpeaker,
  auth,
  conversation,
  enroll,
  env,
  people,
  recognizeSpeakers,
  setUpRecognizeDb,
  speaker,
  speakersOf,
  stranger,
  transcript,
  turn,
  upload,
  v,
} from "../../test-support/recognize-fixture";
import { mapJob } from "../../test-support/testing";
import { expireVoiceSamples } from "../store/people/assignments";
import { holdingConversations } from "../store/people/samples";
import { centroid } from "./decide";
import { assign as answerSpeaker, merge } from "./owner-actions";
import { weighProfiles } from "./profiles";
import { regroup, sweep, voiceUpkeep } from "./upkeep";

const personSchema = z.object({
  aliases: z.array(z.string()),
  id: z.string(),
  name: z.string(),
});

setUpRecognizeDb();

test("a recurring unnamed voice becomes a candidate at night, not a person", async () => {
  const voice = v([11, 1]);
  const first = conversation(voice, stranger());
  recognizeSpeakers(first);
  const second = conversation(voice, stranger());
  // Grouped only by the nightly regroup.
  expect(speaker(recognizeSpeakers(second), "speaker_0")?.status).toBe(
    "unknown"
  );
  await regroup(env.db);
  const candidate = speaker(speakersOf(second), "speaker_0");
  expect(candidate).toMatchObject({ personId: null, status: "candidate" });
  const earlier = speakersOf(first);
  expect(speaker(earlier, "speaker_0")?.candidateId).toBe(
    candidate?.candidateId ?? "missing"
  );
  expect(people()).toEqual([]);
});

test("renaming keeps the evidence and refuses blank names and strangers", async () => {
  const a = await enroll("Clara", v([0, 1]));
  const rename = (id: string, name: string) =>
    app.request(`/people/${id}`, {
      body: JSON.stringify({ name }),
      headers: { ...auth, "Content-Type": "application/json" },
      method: "PATCH",
    });
  const res = await rename(a.personId, "  Alicia ");
  expect(res.status).toBe(200);
  const renamed = personSchema.parse(await res.json());
  expect(renamed.name).toBe("Alicia");
  expect(people()[0]?.evidence).toHaveLength(2);
  expect((await rename(a.personId, "   ")).status).toBe(400);
  expect((await rename(crypto.randomUUID(), "Bob")).status).toBe(404);
  expect(people().map((p) => p.name)).toEqual(["Alicia"]);

  // Other names: the whole list, each once, never the name itself; a rename keeps them.
  const called = await app.request(`/people/${a.personId}`, {
    body: JSON.stringify({ aliases: ["Ali", " ali ", "Alicia", "Lissy"] }),
    headers: { ...auth, "Content-Type": "application/json" },
    method: "PATCH",
  });
  expect(personSchema.parse(await called.json()).aliases).toEqual([
    "Ali",
    "Lissy",
  ]);
  expect(
    personSchema.parse(await (await rename(a.personId, "Clara")).json()).aliases
  ).toEqual(["Ali", "Lissy"]);
});

test("the sweep names old conversations once the owner names the voice", async () => {
  const voice = v([20, 1]);
  const old = conversation(voice, stranger());
  expect(speaker(recognizeSpeakers(old), "speaker_0")?.status).toBe("unknown");
  const { jobId: enrolled } = await enroll("Hervé", voice);
  // Settled before the sweep, so only the old conversation can change.
  await sweep(env.db);
  env.db
    .delete(speakerAssignments)
    .where(eq(speakerAssignments.jobId, old))
    .run();
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: old,
      source: "recognized",
      speakerLabel: "speaker_0",
      status: "unknown",
    })
    .run();

  const before = env.db.select().from(speakerAssignments).all();
  const result = await sweep(env.db);
  expect(result.changed).toBe(1);
  expect(enrolled).not.toBe(old);
  const rows = recognizeSpeakers(old);
  expect(speaker(rows, "speaker_0")).toMatchObject({
    personName: "Hervé",
    source: "recognized",
  });
  // Nothing else was rewritten, and a second sweep writes nothing.
  const after = env.db.select().from(speakerAssignments).all();
  const untouched = before.filter((r) => r.jobId !== old);
  expect(after.filter((r) => r.jobId !== old)).toEqual(untouched);
  expect((await sweep(env.db)).changed).toBe(0);
});

test("a profile is one exemplar per conversation, of its clips of 3 s or more", () => {
  const row = (
    conversationId: string,
    embedding: number[],
    durationSeconds = 5
  ) => ({
    conversationId,
    durationSeconds,
    embedding,
    isOwner: false,
    modelId: "test/ecapa",
    modelRevision: "r1",
    personId: "clara",
    sampleId: randomUUID(),
  });
  const [profile] =
    weighProfiles(
      [
        row("dinner", v([30, 1])),
        row("dinner", v([31, 1])),
        row("call", v([32, 1])),
        row("call", v([33, 1]), 2),
      ],
      []
    ).get("test/ecapa@r1")?.people ?? [];
  expect(profile?.exemplars).toEqual([
    centroid([v([30, 1]), v([31, 1])]),
    v([32, 1]),
  ]);
});

test("regrouping splits a group that drifted", async () => {
  const a = v([40, 1]);
  const b = v([41, 1]);
  const jobs = [
    conversation(a, stranger()),
    conversation(a, stranger()),
    conversation(b, stranger()),
  ];
  jobs.map(recognizeSpeakers);
  // Force one group over all three, as the old chaining could.
  env.db
    .update(speakerAssignments)
    .set({ candidateId: crypto.randomUUID(), status: "candidate" })
    .where(eq(speakerAssignments.speakerLabel, "speaker_0"))
    .run();
  expect(await regroup(env.db)).toBe(1);
  const rows = env.db
    .select()
    .from(speakerAssignments)
    .where(eq(speakerAssignments.speakerLabel, "speaker_0"))
    .all();
  const byJob = new Map(rows.map((r) => [r.jobId, r]));
  expect(byJob.get(jobs[0] ?? "")?.candidateId).toBe(
    byJob.get(jobs[1] ?? "")?.candidateId ?? "missing"
  );
  expect(byJob.get(jobs[2] ?? "")).toMatchObject({
    candidateId: null,
    status: "unknown",
  });
});

test("unnamed samples survive beyond 30 days and old voices can still be named", async () => {
  const voice = v([50, 1]);
  const { jobId: enrolled } = await enroll("Mira", voice);
  const later = conversation(voice, stranger());
  expect(speaker(recognizeSpeakers(later), "speaker_0")?.personName).toBe(
    "Mira"
  );

  env.db
    .update(voiceSamples)
    .set({
      createdAt: new Date(Date.now() - 31 * 24 * 3600 * 1000),
    })
    .run();
  // All samples stay, but only Mira's owner-attributed clips are evidence.
  expect(expireVoiceSamples(env.db)).toBe(0);
  expect(countRows(env.db, voiceSamples)).toBe(8);
  expect(countRows(env.db, voiceProfiles)).toBe(2);
  // The later conversation keeps its name through a sweep.
  await sweep(env.db);
  const rows = recognizeSpeakers(later);
  expect(speaker(rows, "speaker_0")?.personName).toBe("Mira");
  expect(enrolled).toBeTruthy();
});

test("the owner's own turns inside another speaker become his, with a turn sampled later too", async () => {
  const me = await enroll("Dave (Me)", v([60, 1]));
  env.db
    .update(peopleTable)
    .set({ isOwner: true })
    .where(eq(peopleTable.id, me.personId))
    .run();
  const guest = v([61, 1]);
  // speaker_1 is mostly a guest, with two of the owner's turns (one of them short) and one not
  // sampled yet.
  const jobId = transcript([
    turn("speaker_1", 0, 5),
    turn("speaker_1", 5, 10),
    turn("speaker_1", 10, 15),
    turn("speaker_1", 15, 20),
    turn("speaker_1", 20, 21.6),
    turn("speaker_1", 25, 30),
    turn("speaker_1", 30, 35),
  ]);
  const holder = holdingConversations(env.db, jobId)[0] ?? "";
  const anHourAgo = Date.now() - 3_600_000;
  env.db
    .update(conversations)
    .set({
      captureEndedAt: new Date(anHourAgo + 35_000),
      captureStartedAt: new Date(anHourAgo),
    })
    .where(eq(conversations.id, holder))
    .run();
  mapJob(env.db, jobId, [[anHourAgo, anHourAgo + 35_000]]);
  const voices = [guest, v([60, 1]), guest, guest, v([60, 1]), guest];
  voices.map((voice, i) => upload(jobId, i, voice));

  const rows = recognizeSpeakers(jobId);
  const turns = (r: Row[]) =>
    r.filter((x) => x.turnIndex !== null).map((x) => [x.turnIndex, x.personId]);
  expect(turns(rows)).toEqual([
    [1, me.personId],
    [4, me.personId],
  ]);
  // The rest is one other voice, judged without his turns.
  expect(speaker(rows, "speaker_1")).toMatchObject({ personId: null });
  // The last turn, sampled later: his too.
  upload(jobId, 6, v([60, 1]));
  expect(turns(recognizeSpeakers(jobId))).toEqual([
    [1, me.personId],
    [4, me.personId],
    [6, me.personId],
  ]);

  // The owner's correction of one moved turn wins, through every later run.
  await assignSpeaker(jobId, "speaker_1", {
    target: { id: randomUUID(), kind: "new", name: "Guest" },
    turnIndex: 6,
  });
  const corrected = recognizeSpeakers(jobId);
  expect(corrected.find((r) => r.turnIndex === 6)?.source).toBe("owner");
  // Without voice data, the moved turn stays his.
  env.db
    .update(voiceSamples)
    .set({ createdAt: new Date(Date.now() - 31 * 24 * 3600 * 1000) })
    .where(eq(voiceSamples.jobId, jobId))
    .run();
  expireVoiceSamples(env.db);
  await sweep(env.db);
  expect(turns(recognizeSpeakers(jobId))).toContainEqual([1, me.personId]);
});

// Oct 13: the owner's "Several people" marked voices mixed, and the sweep 60 s later recomputed the
// mark away. Oct 14: sweeps wrote score-less "unknown" rows for transcripts with no samples yet,
// which let summaries start before recognition.
test("a sweep keeps a mixed mark, and writes nothing for a transcript without samples", async () => {
  const mixed = conversation(v([30, 1]), stranger());
  recognizeSpeakers(mixed);
  env.db
    .update(speakerAssignments)
    .set({ mixed: true })
    .where(eq(speakerAssignments.jobId, mixed))
    .run();
  const bare = transcript([turn("speaker_0", 0, 5), turn("speaker_1", 5, 10)]);
  await sweep(env.db);
  const rows = env.db.select().from(speakerAssignments).all();
  expect(rows.filter((r) => r.jobId === mixed).every((r) => r.mixed)).toBe(
    true
  );
  expect(rows.filter((r) => r.jobId === bare)).toEqual([]);
});

// Oct 15: "several people" named nobody, so the voice's words stayed no one's. Now the owner says
// who is in it, and each sampled turn is decided among them alone.
test("a voice of several people: each sampled turn among the owner's candidates, once", async () => {
  const me = await enroll("Dave", v([40, 1]));
  env.db
    .update(peopleTable)
    .set({ isOwner: true })
    .where(eq(peopleTable.id, me.personId))
    .run();
  const clara = await enroll("Clara", v([41, 1]));
  const jobId = transcript(
    [0, 1, 2, 3, 4].map((i) => turn("speaker_0", i * 5, i * 5 + 5))
  );
  // Me, Clara, someone else, a weak Clara (0.45 alike).
  const voices = [
    v([40, 1]),
    v([41, 1]),
    stranger(),
    v([41, 0.45], [42, 0.89]),
  ];
  voices.map((voice, i) => upload(jobId, i, voice));
  const several = (unknown: boolean) =>
    answerSpeaker(env.db, {
      jobId,
      speakerLabel: "speaker_0",
      target: {
        candidates: { people: [me.personId, clara.personId], unknown },
        kind: "several",
        // naming-queue.ts picks the one to fall back on: Clara, in the closed set.
        personId: unknown ? null : clara.personId,
      },
      turnIndex: null,
    });
  const turns = (r: Row[]) =>
    r.filter((x) => x.turnIndex !== null).map((x) => [x.turnIndex, x.personId]);

  // With someone unknown too, the usual thresholds: the weak turn stays undecided, and nobody is
  // the voice as a whole.
  several(true);
  let rows = recognizeSpeakers(jobId);
  expect(turns(rows)).toEqual([
    [0, me.personId],
    [1, clara.personId],
  ]);
  expect(speaker(rows, "speaker_0")).toMatchObject({
    personId: null,
    source: "owner",
  });

  // A closed set takes the weak match; the undecided turn falls back on Clara, the one besides
  // the owner. Turns decided before stay as they were.
  several(false);
  rows = recognizeSpeakers(jobId);
  expect(turns(rows)).toEqual([
    [0, me.personId],
    [1, clara.personId],
    [3, clara.personId],
  ]);
  expect(speaker(rows, "speaker_0")).toMatchObject({
    personId: clara.personId,
    status: "person",
  });

  // Written once: a later profile change moves no turn.
  env.db
    .delete(voiceProfiles)
    .where(eq(voiceProfiles.personId, clara.personId))
    .run();
  await sweep(env.db);
  expect(turns(speakersOf(jobId))).toEqual(turns(rows));

  // The voice is nobody's evidence, even its new samples.
  upload(jobId, 4, v([40, 1]));
  const evidence = people().flatMap((p) => p.evidence);
  expect(evidence.filter((e) => e.jobId === jobId)).toEqual([]);
  // A passage the owner confirms (the split after Done) is his row, and its person's evidence.
  answerSpeaker(env.db, {
    jobId,
    speakerLabel: "speaker_0",
    target: { kind: "person", personId: me.personId },
    turnIndex: 4,
  });
  const mine = people().find((p) => p.id === me.personId);
  expect(mine?.evidence).toContainEqual({
    jobId,
    personId: me.personId,
    turnIndex: 4,
  });

  // A candidate merged away stays, under the id they merged into, once (Clara into me).
  merge(env.db, me.personId, clara.personId);
  expect(speaker(speakersOf(jobId), "speaker_0")?.candidates).toEqual({
    people: [me.personId],
    unknown: false,
  });
});

test("the nightly upkeep runs once a night, across a restart too", async () => {
  const night = new Date("2026-10-11T04:00:00Z");
  expect(
    await voiceUpkeep(env.db).nightly(new Date("2026-10-11T02:00:00Z"))
  ).toBeNull();
  await voiceUpkeep(env.db).nightly(night);
  await voiceUpkeep(env.db).nightly(new Date("2026-10-11T09:00:00Z"));
  await voiceUpkeep(env.db).nightly(new Date("2026-10-12T04:00:00Z"));
  const runs = env.db
    .select({ day: sql<string>`${events.fields}->>'day'` })
    .from(events)
    .where(eq(events.name, "voices.upkeep"))
    .all();
  expect(runs.map((r) => r.day)).toEqual(["2026-10-11", "2026-10-12"]);
});

test("sweep yields to the event loop and refreshes profiles after mid-sweep changes", async () => {
  const voiceA = v([70, 1]);
  const voiceB = v([70, 0.99], [71, 0.14]);
  const kept = await enroll("Kept", voiceA);
  const dropped = await enroll("Dropped", voiceB);
  const jobs = Array.from({ length: 6 }, () =>
    conversation(voiceB, stranger())
  );
  // Seed initial unknown rows so sweep rewrites them on the next pass.
  for (const jobId of jobs) {
    recognizeSpeakers(jobId);
  }
  env.db
    .delete(speakerAssignments)
    .where(eq(speakerAssignments.source, "recognized"))
    .run();

  let ranDuringSweep = false;
  let sweepDone = false;
  const timer = setTimeout(() => {
    ranDuringSweep = !sweepDone;
    merge(env.db, kept.personId, dropped.personId);
  }, 0);

  await sweep(env.db, 0);
  sweepDone = true;
  clearTimeout(timer);

  expect(ranDuringSweep).toBe(true);
  // No recognized row may point at the merged-away person id.
  const rows = env.db.select().from(speakerAssignments).all();
  expect(rows.some((r) => r.personId === dropped.personId)).toBe(false);
  expect(
    jobs.some(
      (jobId) =>
        speaker(speakersOf(jobId), "speaker_0")?.personId === kept.personId
    )
  ).toBe(true);
});
