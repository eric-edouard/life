import { afterAll, expect, test } from "bun:test";

import { z } from "zod";

import { STALE_OWNER_REQUEST } from "../../memory/owner-requests/owner-request-version";
import type { NamingQueueItem } from "../../sources/voice-server/voice-server-speakers";
import {
  ownAnswerOf,
  readSpeakerVoices,
} from "../../sources/voice-server/voice-server-speakers";
import { voiceServer } from "../../test-data/store-fixtures";
import { readPendingOwnerRequests } from "../inbox/inbox";
import { answerWithResult } from "./answer-result";

// Consumer-level regression proof for vertical 1 S5:
// "A stranger", "TV or video", and "Don't ask again" surface with Rule 10 wording, stay distinct through
// `answerWithResult` -> `POST /naming-queue/answer`, reject stale `cardVersion`, and read back as three distinct
// owner answers (`unknown`, `media` -> `other`, `not_relevant`).

const PostedAnswerSchema = z.object({
  answer: z.object({ kind: z.string() }),
  voices: z.array(z.object({ jobId: z.string(), speakerLabel: z.string() })),
});
type PostedAnswer = z.infer<typeof PostedAnswerSchema>;

const JOB_ID = "00000000-0000-4000-8000-000000000501";
const CONV_ID = "00000000-0000-4000-8000-000000000502";

const makeQueueItem = (
  id: string,
  speakerLabel: string,
  text: string
): NamingQueueItem => ({
  clips: [
    {
      at: "2026-12-18T09:00:00.000Z",
      audio: { end: 5, jobId: JOB_ID, start: 0 },
      text,
      until: "2026-12-18T09:00:05.000Z",
      words: [[0, 500, text.length]],
    },
  ],
  conversations: 1,
  evidence: [
    {
      at: "2026-12-18T09:00:00.000Z",
      conversationId: CONV_ID,
      text,
    },
  ],
  id,
  isLikely: false,
  kind: "new_person",
  likely: [],
  name: null,
  personId: null,
  voices: [{ conversationId: CONV_ID, jobId: JOB_ID, speakerLabel }],
  words: 12,
});

// In-memory stub mirroring the voice server's HTTP contract; real SQLite storage, strangerRows,
// and media turn filtering are proven end to end in apps/voice-server/src/routes/speakers.test.ts.
const STATUS_BY_KIND: Record<string, string> = {
  media: "media",
  not_relevant: "not_relevant",
  stranger: "unknown",
};

const posted: PostedAnswer[] = [];
const storedStatus = new Map<string, string>();
let queueItems: NamingQueueItem[] = [
  makeQueueItem("s5-stranger", "A", "Excuse me, is this seat taken?"),
  makeQueueItem("s5-media", "B", "And after the break, the weekend forecast"),
  makeQueueItem("s5-not-relevant", "C", "Order forty-two is ready"),
];

const server = voiceServer({
  "/naming-queue": () => queueItems,
  "/naming-queue/answer": (body: unknown) => {
    const req = PostedAnswerSchema.parse(body);
    posted.push(req);
    const status = STATUS_BY_KIND[req.answer.kind];
    for (const v of req.voices) {
      if (status !== undefined) {
        storedStatus.set(v.speakerLabel, status);
      }
    }
    const answeredLabels = new Set(req.voices.map((v) => v.speakerLabel));
    queueItems = queueItems.filter((item) =>
      item.voices.every((v) => !answeredLabels.has(v.speakerLabel))
    );
    return { personId: null };
  },
  "/speakers/voices": () =>
    ["A", "B", "C"].map((speakerLabel) => {
      const status = storedStatus.get(speakerLabel) ?? null;
      return {
        basis: status === null ? null : "owner",
        jobId: JOB_ID,
        likeness: [],
        mixed: false,
        personId: null,
        speakerLabel,
        status,
      };
    }),
});
afterAll(() => server.close());

const call = (
  ref: string,
  options: string[],
  cardVersion: string,
  answerKey: string
) =>
  answerWithResult(
    ref,
    { cardVersion, options },
    {
      answerKey,
      isHisPhone: true,
      reader: { clientId: "phone", kind: "app" as const },
      report: () => undefined,
    }
  );

const readVoiceCards = async () => {
  const res = await readPendingOwnerRequests(20, { his: true });
  if ("unchanged" in res) {
    throw new Error("expected full inbox response");
  }
  return res.requestsForOwner.filter((c) => c.group === "voice");
};

test("S5 voices end-to-end: stranger, TV or video, and Don't ask again keep Rule 10 wording and three distinct voice-server outcomes", async () => {
  const cards = await readVoiceCards();
  const byId = (id: string) => {
    const found = cards.find((c) => c.ref.startsWith(`voice:${id}~`));
    if (!found) {
      throw new Error(`missing voice card ${id}`);
    }
    return found;
  };

  const strangerCard = byId("s5-stranger");
  const mediaCard = byId("s5-media");
  const notRelevantCard = byId("s5-not-relevant");

  // Rule 10 wording on every voice card: three separate answers with updated labels.
  expect(strangerCard.options.map((o) => [o.id, o.label])).toEqual([
    ["this-is", "Someone else…"],
    ["not-anyone-i-know", "A stranger"],
    ["media", "TV or video"],
    ["not-relevant", "Don't ask again"],
  ]);

  // Stale cardVersion is refused before touching the voice server.
  await expect(
    call(strangerCard.ref, ["not-anyone-i-know"], "0000000000000000", "stale")
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(posted).toHaveLength(0);

  // Answer each voice card with one of the three distinct non-naming answers.
  const rStranger = await call(
    strangerCard.ref,
    ["not-anyone-i-know"],
    strangerCard.cardVersion,
    "tap-stranger"
  );
  const rMedia = await call(
    mediaCard.ref,
    ["media"],
    mediaCard.cardVersion,
    "tap-media"
  );
  const rNotRelevant = await call(
    notRelevantCard.ref,
    ["not-relevant"],
    notRelevantCard.cardVersion,
    "tap-not-relevant"
  );

  expect(rStranger).toMatchObject({
    changed: { answer: "not_anyone", person: null },
    kind: "voice",
  });
  expect(rMedia).toMatchObject({
    changed: { answer: "media", person: null },
    kind: "voice",
  });
  expect(rNotRelevant).toMatchObject({
    changed: { answer: "not_relevant", person: null },
    kind: "voice",
  });

  // Voice server received three distinct answer kinds for the three exact speakers.
  expect(posted).toEqual([
    {
      answer: { kind: "stranger" },
      voices: [{ jobId: JOB_ID, speakerLabel: "A" }],
    },
    {
      answer: { kind: "media" },
      voices: [{ jobId: JOB_ID, speakerLabel: "B" }],
    },
    {
      answer: { kind: "not_relevant" },
      voices: [{ jobId: JOB_ID, speakerLabel: "C" }],
    },
  ]);

  // All three leave the queue and read back distinctly from GET /speakers/voices.
  expect(await readVoiceCards()).toHaveLength(0);
  const rows = await readSpeakerVoices(
    new Date("2026-12-18T08:00:00.000Z"),
    new Date("2026-12-18T10:00:00.000Z")
  );
  const rowByLabel = new Map(rows.map((r) => [r.speakerLabel, r]));
  expect(rowByLabel.get("A")?.status).toBe("unknown");
  expect(rowByLabel.get("B")?.status).toBe("media");
  expect(rowByLabel.get("C")?.status).toBe("not_relevant");
  expect(ownAnswerOf(rowByLabel.get("A"))).toEqual({ kind: "unknown" });
  expect(ownAnswerOf(rowByLabel.get("B"))).toEqual({ kind: "other" });
  expect(ownAnswerOf(rowByLabel.get("C"))).toEqual({ kind: "not_relevant" });
});
