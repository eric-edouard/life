import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { countRows } from "@voice/db";
import {
  people as peopleTable,
  transcriptionJobs,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { eq } from "drizzle-orm";

import {
  app,
  assignSpeaker,
  auth,
  conversation,
  enroll,
  env,
  people,
  recognizeSpeakers,
  recording,
  setUpRecognizeDb,
  speaker,
  speakersOf,
  stranger,
  transcript,
  turn,
  upload,
  v,
} from "../../test-support/recognize-fixture";
import { seedTranscript } from "../../test-support/testing";
import { strangerRows } from "../store/people/profiles";
import { nearbyVoices, recognize as recognizeJob } from "./recognize";
import { regroup } from "./upkeep";

setUpRecognizeDb();

test("recognition matches a known voice and never enrols anything", async () => {
  const clara = await enroll("Clara", v([0, 1]));
  const jobId = conversation(v([0, 1], [5, 0.2]), stranger());
  const jobsBefore = countRows(env.db, transcriptionJobs);

  const rows = recognizeSpeakers(jobId);
  expect(speaker(rows, "speaker_0")).toMatchObject({
    personId: clara.personId,
    personName: "Clara",
    source: "recognized",
    status: "person",
  });
  expect(speaker(rows, "speaker_1")?.status).toBe("unknown");

  const all = people();
  expect(all.map((p) => p.name)).toEqual(["Clara"]);
  expect(all[0]?.evidence.every((e) => e.jobId === clara.jobId)).toBe(true);
  expect(all[0]?.evidence).toHaveLength(2);
  expect(countRows(env.db, transcriptionJobs)).toBe(jobsBefore);
});

test("a match needs both the threshold and a margin over the runner-up", async () => {
  await enroll("Carol", v([2, 1]));
  await enroll("Dana", v([2, 1], [3, 0.5])); // cosine 0.89 to Carol
  const jobId = conversation(v([2, 1], [3, 0.25]), v([9, 1]));

  const rows = recognizeSpeakers(jobId);
  const between = speaker(rows, "speaker_0");
  expect(between?.status).toBe("unknown");
  expect(between?.score).toBeGreaterThan(0.9); // close to both, so ambiguous
  expect(speaker(rows, "speaker_1")?.status).toBe("unknown");
});

test("the owner split in two less alike voices keeps both halves", async () => {
  const me = await enroll("Dave (Me)", v([0, 1]));
  env.db
    .update(peopleTable)
    .set({ isOwner: true })
    .where(eq(peopleTable.id, me.personId))
    .run();
  await enroll("Avery", v([80, 1]));
  // Both match him (0.67 and 0.64) but are only 0.43 alike: the transcriber split him, not two people.
  const jobId = conversation(v([0, 1], [5, 1.1]), v([0, 1], [6, 1.2]));
  const rows = recognizeSpeakers(jobId);
  expect(speaker(rows, "speaker_0")?.personId).toBe(me.personId);
  expect(speaker(rows, "speaker_1")?.personId).toBe(me.personId);
});

test("a pass reads nearby voices again once their recording is recognized again", async () => {
  const carol = await enroll("Carol", v([2, 1]));
  const here = recording(stranger(), 0);
  const near = recording(v([2, 1]), 20);
  recognizeSpeakers(recording(v([2, 1]), 300));
  const nearby = nearbyVoices();
  expect(nearby.read(env.db, here)).toEqual([]);
  // Recognized in the same pass: read again.
  recognizeJob(env.db, near, nearby);
  expect(nearby.read(env.db, here).map((n) => n.personId)).toEqual([
    carol.personId,
  ]);
});

test("a voice too close to two people is the one of them named nearby", async () => {
  const carol = await enroll("Carol", v([2, 1]));
  const dana = await enroll("Dana", v([2, 1], [3, 0.5])); // cosine 0.89 to Carol
  // 0.98 to Dana and 0.97 to Carol: ambiguous on profiles alone.
  const unsure = v([2, 1], [3, 0.25]);
  // Clear matches of Carol (0.70) and Dana (0.80) that sound unlike it (0.61, 0.65): presence only.
  const carolLike = v([2, 0.7], [3, -0.3], [9, 0.648]);
  const danaLike = v([2, 0.3], [3, 0.6]);
  const named = (jobId: string) =>
    speaker(recognizeSpeakers(jobId), "speaker_0");

  const alone = recording(unsure, 0);
  expect(named(alone)?.personId).toBeNull();
  // Carol named nearby, but the voice is nearer Dana: still unknown.
  expect(named(recording(carolLike, 20))?.personId).toBe(carol.personId);
  expect(named(alone)?.personId).toBeNull();
  expect(named(recording(danaLike, 30))?.personId).toBe(dana.personId);
  expect(named(alone)?.personId).toBeNull();
  // Later, only Dana is around: the voice is hers, with its profile score and margin kept.
  const later = recording(unsure, 300);
  named(recording(danaLike, 310));
  expect(named(later)).toMatchObject({ personId: dana.personId });
  expect(named(later)?.score).toBeGreaterThan(0.97);
  // A name given this way names nobody else: near only that voice, the same voice stays unknown.
  expect(named(recording(unsure, 258))?.personId).toBeNull();
});

test("a voice that misses its profile takes a name from its conversation, never by a chain", async () => {
  const dave = await enroll("Dave", v([40, 1]));
  // The first voice matches; the second is like it, the third like only the second.
  const first = recording(v([40, 1], [41, 0.6]), 0);
  const second = recording(v([40, 0.5], [41, 0.6], [42, 0.3]), 30);
  const third = recording(v([40, 0.2], [41, 0.5], [42, 0.6]), 60);
  const later = recording(v([40, 0.5], [41, 0.6], [42, 0.3]), 300);

  expect(speaker(recognizeSpeakers(first), "speaker_0")?.personId).toBe(
    dave.personId
  );
  const named = speaker(recognizeSpeakers(second), "speaker_0");
  expect(named).toMatchObject({
    personId: dave.personId,
    source: "recognized",
  });
  expect(named?.score).toBeLessThan(0.6);
  // Only the second voice is near the third, and a name given this way names nobody else.
  expect(speaker(recognizeSpeakers(third), "speaker_0")?.personId).toBeNull();
  // Hours later the same voice is just a stranger again.
  expect(speaker(recognizeSpeakers(later), "speaker_0")?.personId).toBeNull();
  // A just-matching 0.62 passes nothing on (a guest matched a thin profile at 0.60 on Oct 11).
  const borderline = recording(v([40, 0.62], [43, 0.785]), 150);
  const guest = recording(v([40, 0.45], [43, 0.8], [44, 0.3]), 160);
  expect(
    speaker(recognizeSpeakers(borderline), "speaker_0")?.personId
  ).toBeNull();
  expect(speaker(recognizeSpeakers(guest), "speaker_0")?.personId).toBeNull();
});

test('a voice like one he answered "Not anyone I know" for is a stranger, nearby too', async () => {
  const clara = await enroll("Clara", v([50, 1]));
  const named = (jobId: string) =>
    speaker(recognizeSpeakers(jobId), "speaker_0");
  // 0.71 to Clara: recognized as her, until he says it isn't anyone he knows.
  const unknown = recording(v([50, 1], [51, 1]), 0);
  expect(named(unknown)?.personId).toBe(clara.personId);
  await assignSpeaker(unknown, "speaker_0", { target: { kind: "unknown" } });
  expect(named(recording(v([50, 1]), 10))?.personId).toBe(clara.personId);
  // 0.67 to Clara but 1.00 to that voice: a stranger, though Clara is named minutes away.
  expect(named(recording(v([50, 1], [51, 1.1]), 20))).toMatchObject({
    candidateId: null,
    personId: null,
    status: "stranger",
  });
  // Unlike the stranger (0.48), but too weak for a lone profile (0.67).
  expect(named(recording(v([50, 1], [52, 1.1]), 30))?.personId).toBeNull();
  // A stronger match clears the lone-profile margin and stays hers.
  expect(named(recording(v([50, 0.8], [52, 0.6]), 40))?.personId).toBe(
    clara.personId
  );
});

test("a stranger stays one: not regrouped, nothing rewritten, and after its voice data goes", async () => {
  await enroll("Clara", v([50, 1]));
  const unknown = recording(v([50, 1], [51, 1]), 0);
  await assignSpeaker(unknown, "speaker_0", { target: { kind: "unknown" } });
  const voice = recording(v([50, 1], [51, 1.1]), 20);
  expect(speaker(recognizeSpeakers(voice), "speaker_0")?.status).toBe(
    "stranger"
  );
  expect(await regroup(env.db)).toBe(0);
  expect(recognizeJob(env.db, voice)).toBe(false);
  env.db.delete(voiceSamples).where(eq(voiceSamples.jobId, voice)).run();
  expect(recognizeJob(env.db, voice)).toBe(false);
  expect(speaker(speakersOf(voice), "speaker_0")?.status).toBe("stranger");
});

test("a voice that missed its match and sounds like a stranger isn't named from nearby", async () => {
  await enroll("Carol", v([60, 1]));
  await enroll("Dana", v([60, 1], [61, 0.5])); // too close to Carol for a margin
  const unknown = recording(v([60, 1], [61, 0.25], [62, 1]), 0);
  await assignSpeaker(unknown, "speaker_0", { target: { kind: "unknown" } });
  // Carol named minutes away; this voice is between Carol and Dana, and like the stranger.
  recording(v([60, 1]), 5);
  const voice = recording(v([60, 1], [61, 0.25], [62, 1.1]), 10);
  expect(speaker(recognizeSpeakers(voice), "speaker_0")).toMatchObject({
    personId: null,
    status: "stranger",
  });
});

test("a stranger's clips: the turns he said aren't anyone he knows, never several people or media", async () => {
  const ana = await enroll("Ana", v([70, 1]));
  const clip = (at: number) => v([at, 1]);
  // speaker_0 is Ana but turn 2 isn't anyone he knows; speaker_1 isn't, but turn 3 is Ana.
  const jobId = transcript([
    turn("speaker_0", 0, 5),
    turn("speaker_1", 5, 10),
    turn("speaker_0", 10, 15),
    turn("speaker_1", 15, 20),
  ]);
  [71, 72, 73, 74].map((at, i) => upload(jobId, i, clip(at)));
  await assignSpeaker(jobId, "speaker_0", {
    target: { kind: "person", personId: ana.personId },
  });
  await assignSpeaker(jobId, "speaker_0", {
    target: { kind: "unknown" },
    turnIndex: 2,
  });
  await assignSpeaker(jobId, "speaker_1", { target: { kind: "unknown" } });
  await assignSpeaker(jobId, "speaker_1", {
    target: { kind: "person", personId: ana.personId },
    turnIndex: 3,
  });
  // Media and several people say nobody he doesn't know.
  const other = conversation(clip(75), clip(76));
  await assignSpeaker(other, "speaker_0", { target: { kind: "media" } });
  await assignSpeaker(other, "speaker_1", {
    target: { kind: "several", people: [ana.personId], unknown: true },
  });
  // Each clip's voice is its own axis: turns 1 and 2.
  expect(
    strangerRows(env.db)
      .map((r) => r.embedding.indexOf(1))
      .sort((a, b) => a - b)
  ).toEqual([72, 73]);
});

test("owner assignments survive re-recognition", async () => {
  await enroll("Clara", v([0, 1]));
  const jobId = conversation(v([0, 1]), stranger());
  expect(speaker(recognizeSpeakers(jobId), "speaker_0")?.status).toBe("person");

  await assignSpeaker(jobId, "speaker_0", { target: { kind: "unknown" } });
  await assignSpeaker(jobId, "speaker_1", {
    target: { id: randomUUID(), kind: "new", name: "Bob" },
  });
  const rows = recognizeSpeakers(jobId);
  expect(speaker(rows, "speaker_0")).toMatchObject({
    source: "owner",
    status: "unknown",
  });
  expect(speaker(rows, "speaker_1")).toMatchObject({
    personName: "Bob",
    source: "owner",
  });
});

test("a single-turn correction moves exactly that turn's evidence", async () => {
  const clara = await enroll("Clara", v([0, 1]));
  const evidenceOf = (name: string) =>
    people()
      .find((p) => p.name === name)
      ?.evidence.map((e) => e.turnIndex);

  // Turn 2 was really Bob.
  await assignSpeaker(clara.jobId, "speaker_0", {
    target: { id: randomUUID(), kind: "new", name: "Bob" },
    turnIndex: 2,
  });
  expect(evidenceOf("Clara")).toEqual([0]);
  expect(evidenceOf("Bob")).toEqual([2]);

  // Several people speak in turn 0: nobody's evidence.
  await assignSpeaker(clara.jobId, "speaker_0", {
    target: { kind: "several", people: [], unknown: true },
    turnIndex: 0,
  });
  expect(evidenceOf("Clara")).toEqual([]);

  // Later the whole speaker is set to unknown: Bob keeps the corrected turn.
  await assignSpeaker(clara.jobId, "speaker_0", {
    target: { kind: "unknown" },
  });
  expect(evidenceOf("Clara")).toEqual([]);
  expect(evidenceOf("Bob")).toEqual([2]);
});

test("media is never a voice: it drops the scope's evidence and survives recognition", async () => {
  const clara = await enroll("Clara", v([0, 1]));
  const evidence = () =>
    people()
      .find((p) => p.name === "Clara")
      ?.evidence.map((e) => e.turnIndex);
  expect(evidence()).toEqual([0, 2]);

  // Turn 2 was the TV.
  let rows = await assignSpeaker(clara.jobId, "speaker_0", {
    target: { kind: "media" },
    turnIndex: 2,
  });
  expect(rows.find((r) => r.turnIndex === 2)).toMatchObject({
    personId: null,
    source: "owner",
    status: "media",
  });
  expect(evidence()).toEqual([0]);

  // Then all of speaker_0 and all of speaker_1 are media: no voice evidence is left.
  await assignSpeaker(clara.jobId, "speaker_1", { target: { kind: "media" } });
  rows = await assignSpeaker(clara.jobId, "speaker_0", {
    target: { kind: "media" },
  });
  expect(speaker(rows, "speaker_0")).toMatchObject({
    personId: null,
    source: "owner",
    status: "media",
  });
  expect(evidence()).toEqual([]);
  expect(countRows(env.db, voiceProfiles)).toBe(0);

  rows = recognizeSpeakers(clara.jobId);
  expect(speaker(rows, "speaker_0")?.status).toBe("media");
  expect(speaker(rows, "speaker_1")?.status).toBe("media");
  expect(countRows(env.db, voiceProfiles)).toBe(0);
});

test("merging moves evidence and assignments", async () => {
  const a = await enroll("Clara", v([0, 1]));
  const b = await enroll("Ali", v([0, 1], [7, 0.1]));
  const res = await app.request(`/people/${a.personId}/merge`, {
    body: JSON.stringify({ personId: b.personId }),
    headers: { ...auth, "Content-Type": "application/json" },
    method: "POST",
  });
  expect(res.status).toBe(200);
  const all = people();
  expect(all).toHaveLength(1);
  expect(all[0]?.evidence).toHaveLength(4);
  // The merged name stays one of hers.
  expect(all[0]?.aliases).toEqual(["Ali"]);
  const rows = speakersOf(b.jobId);
  expect(speaker(rows, "speaker_0")?.personId).toBe(a.personId);
});

test("unclean turns are refused and a short speaker is named at the short bar", async () => {
  await enroll("Clara", v([0, 1]));
  const messy = transcript([
    turn("speaker_0", 0, 5),
    turn("speaker_1", 4, 9), // overlaps turn 0
    turn("speaker_0", 9, 10), // too short
    turn("speaker_0", 10, 15),
  ]);
  expect(upload(messy, 0, v([0, 1])).status).toBe(422);
  expect(upload(messy, 2, v([0, 1])).status).toBe(422);
  expect(upload(messy, 9, v([0, 1])).status).toBe(404);
  expect(upload(messy, 3, v([0, 1])).status).toBe(200);
  // A word the provider stretched over 6 s: what it covers wasn't transcribed.
  const stretched = seedTranscript(
    env.db,
    [turn("speaker_0", 0, 8)],
    [
      {
        end: 1,
        logprob: null,
        spacing: "",
        speakerId: "speaker_0",
        start: 0,
        text: "Oui",
      },
      {
        end: 8,
        logprob: null,
        spacing: " ",
        speakerId: "speaker_0",
        start: 1.5,
        text: "donc",
      },
    ]
  );
  expect(upload(stretched, 0, v([0, 1])).status).toBe(422);

  const rows = recognizeSpeakers(messy); // 5 s of clean speech < 8 s: the short bar, a person only
  expect(speaker(rows, "speaker_0")).toMatchObject({ status: "person" });
});
