// The setup recognize.test.ts and upkeep.test.ts share: one test database and app, and the helpers that seed
// conversations, voice samples and the owner's answers into it.
import { afterAll, beforeAll, beforeEach, expect } from "bun:test";
import { randomUUID } from "node:crypto";

import type { Turn } from "@voice/db/schema";
import {
  conversations,
  people as peopleTable,
  speakerAssignments,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";

import { createApp } from "../src/app";
import { services } from "../src/services";
import { recognize as recognizeJob } from "../src/speakers/recognize";
import { sampleRange } from "../src/speakers/sample-quality";
import {
  holdingConversations,
  keepServerSamples,
  loadTranscript,
} from "../src/store/people/samples";
import {
  mapJob,
  OWNER_TOKEN,
  seedTranscript,
  testConfig,
  testDb,
} from "./testing";

export let env: Awaited<ReturnType<typeof testDb>>;
export let app: ReturnType<typeof createApp>;

/** Registers the hooks: a fresh test database and app for the file, emptied before each test. */
export function setUpRecognizeDb() {
  beforeAll(() => {
    env = testDb();
    app = createApp(
      services(
        testConfig("http://localhost:1", {
          IDENTITY_SECRET: "identity-test-secret",
          IDENTITY_URL: "http://localhost:1",
        }),
        env.db
      )
    );
  });
  afterAll(() => {
    env.drop();
  });
  beforeEach(() => {
    env.reset();
    evenings.clear();
  });
}

export const auth = { Authorization: `Bearer ${OWNER_TOKEN}` };

// A unit vector from sparse (axis, value) pairs.
export function v(...entries: [number, number][]) {
  const out = Array.from({ length: 192 }, () => 0);
  for (const [axis, value] of entries) {
    out[axis] = value;
  }
  const norm = Math.hypot(...out);
  return out.map((x) => x / norm);
}
let axis = 100;
export const stranger = () => {
  axis += 1;
  return v([axis, 1]);
};

export const turn = (speakerId: string, start: number, end: number): Turn => ({
  end,
  speakerId,
  start,
  text: "…",
});

// A transcript in a conversation of its own, a day after the one before (never nearby).
let seeded = 0;
export function transcript(turns: Turn[]) {
  const id = crypto.randomUUID();
  const jobId = seedTranscript(env.db, turns);
  const at = Date.parse("2026-09-01T00:00:00Z") + seeded * 86_400_000;
  seeded += 1;
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(at + 3_600_000),
      captureStartedAt: new Date(at),
      id,
    })
    .run();
  mapJob(env.db, jobId, [[at, at + 3_600_000]]);
  return jobId;
}

// One turn's voice sample, as the server cuts it (excerpts.ts): 200 when kept, 422 for a turn that
// isn't clean, 404 for no such turn.
export function upload(jobId: string, turnIndex: number, vector: number[]) {
  const t = loadTranscript(env.db, jobId);
  const spoken = t?.parsed.turns[turnIndex];
  if (
    t === null ||
    spoken === undefined ||
    spoken.speakerId === null ||
    spoken.speakerId === ""
  ) {
    return { status: 404 };
  }
  const range = sampleRange(t.parsed, turnIndex);
  if (!range) {
    return { status: 422 };
  }
  // No conversation holds the job yet: the server cuts it later.
  const [conversationId] = holdingConversations(env.db, jobId);
  if (conversationId === undefined || conversationId === "") {
    return { status: 404 };
  }
  keepServerSamples(env.db, jobId, [
    {
      conversationId,
      durationSeconds: Math.min(30, range[1] - range[0]),
      embedding: vector,
      jobId,
      modelId: "test/ecapa",
      modelRevision: "r1",
      speakerLabel: spoken.speakerId,
      turnIndex,
    },
  ]);
  return { status: 200 };
}

// A job's speaker rows as stored, with the person's name.
export const speakersOf = (jobId: string): Row[] =>
  env.db
    .select({ personName: peopleTable.name, row: speakerAssignments })
    .from(speakerAssignments)
    .leftJoin(peopleTable, eq(peopleTable.id, speakerAssignments.personId))
    .where(eq(speakerAssignments.jobId, jobId))
    .orderBy(
      speakerAssignments.speakerLabel,
      sql`${speakerAssignments.turnIndex} asc nulls first`
    )
    .all()
    .map(({ personName, row }) => ({ ...row, personName }));

// Two speakers alternating 5 s turns: 10 s of clean speech each.
export function conversation(voice0: number[], voice1: number[]) {
  const jobId = transcript([
    turn("speaker_0", 0, 5),
    turn("speaker_1", 5, 10),
    turn("speaker_0", 10, 15),
    turn("speaker_1", 15, 20),
  ]);
  const uploads = [voice0, voice1, voice0, voice1].map((voice, i) =>
    upload(jobId, i, voice)
  );
  expect(uploads.map((r) => r.status)).toEqual([200, 200, 200, 200]);
  return jobId;
}

export interface Row {
  candidateId: string | null;
  candidates: unknown;
  mixed: boolean;
  personId: string | null;
  personName: string | null;
  score: number | null;
  source: string;
  speakerLabel: string;
  status: string;
  turnIndex: number | null;
}
export interface Person {
  aliases: string[];
  id: string;
  name: string;
}
interface Evidence {
  jobId: string;
  turnIndex: number;
}

export function recognizeSpeakers(jobId: string) {
  expect(recognizeJob(env.db, jobId)).not.toBeNull();
  return speakersOf(jobId);
}

export async function assignSpeaker(
  jobId: string,
  label: string,
  body: Record<string, unknown>
) {
  const res = await app.request(`/transcripts/${jobId}/speakers/${label}`, {
    body: JSON.stringify(body),
    headers: { ...auth, "Content-Type": "application/json" },
    method: "PUT",
  });
  expect(res.status).toBe(200);
  return speakersOf(jobId);
}

// Every person, by name, with their voice evidence in turn order.
export const people = () => {
  const all = env.db.select().from(peopleTable).orderBy(peopleTable.name).all();
  const evidence = env.db
    .select({
      jobId: voiceSamples.jobId,
      personId: voiceProfiles.personId,
      turnIndex: voiceSamples.turnIndex,
    })
    .from(voiceProfiles)
    .innerJoin(voiceSamples, eq(voiceSamples.id, voiceProfiles.sampleId))
    .orderBy(voiceSamples.jobId, voiceSamples.turnIndex)
    .all();
  return all.map((p) => ({
    ...p,
    evidence: evidence.filter(
      (e): e is Evidence & { personId: string } => e.personId === p.id
    ),
  }));
};
export const speaker = (rows: Row[], label: string) =>
  rows.find((r) => r.speakerLabel === label && r.turnIndex === null);

// The owner names speaker_0 of a fresh conversation: 2 turns of evidence.
export async function enroll(name: string, voice: number[]) {
  const jobId = conversation(voice, stranger());
  const rows = await assignSpeaker(jobId, "speaker_0", {
    target: { id: randomUUID(), kind: "new", name },
  });
  return { jobId, personId: speaker(rows, "speaker_0")?.personId ?? "" };
}

// A conversation of `voice` and a stranger, captured `minutes` into one evening.
const evening = Date.parse("2026-10-12T19:38:00Z");
const evenings = new Map<number, string>();
export function recording(voice: number[], minutes: number) {
  const jobId = conversation(voice, stranger());
  const holder = holdingConversations(env.db, jobId)[0] ?? "";
  const start = evening + minutes * 60_000;
  env.db
    .update(conversations)
    .set({
      captureEndedAt: new Date(start + 20_000),
      captureStartedAt: new Date(start),
    })
    .where(eq(conversations.id, holder))
    .run();
  mapJob(env.db, jobId, [[start, start + 20_000]]);
  const hour = Math.floor(minutes / 60);
  const shared = evenings.get(hour);
  if (shared !== undefined && shared !== "") {
    env.db
      .update(voiceSamples)
      .set({ conversationId: shared })
      .where(eq(voiceSamples.jobId, jobId))
      .run();
    env.db.delete(conversations).where(eq(conversations.id, holder)).run();
    env.db
      .update(conversations)
      .set({ captureEndedAt: new Date(start + 20_000) })
      .where(eq(conversations.id, shared))
      .run();
  } else {
    evenings.set(hour, holder);
  }
  return jobId;
}
