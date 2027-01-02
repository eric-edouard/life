import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { appendJsonl } from "../../core/jsonl";
import { setSettings, settings } from "../../core/settings";
import { Correction } from "../../records/correction";
import type { SourceEvent } from "../../records/source";
import * as googleCalendarEvents from "../../sources/calendar/google-calendar-events";
import {
  createVoiceNamingHarness,
  VOICE_NAMING_ME_LINE,
  VOICE_NAMING_NOW,
  VOICE_NAMING_V1_LINE,
} from "../../test-data/voice-naming-harness";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { CORRECTIONS } from "../store/memory-paths";
import { readConversationSummaryWork } from "./conversation-summaries";
import { readReplies } from "./read-replies";
import { hideAnswered, voiceNaming } from "./voice-naming";

type Row = Record<string, unknown>;
type VoiceNamingHarness = Awaited<ReturnType<typeof createVoiceNamingHarness>>;
let h: VoiceNamingHarness;
beforeAll(async () => {
  setSettings({ sources: [...settings().sources, "voice"] });
  h = await createVoiceNamingHarness();
});
afterAll(async () => {
  await h.cleanup();
});

const sceneOf: VoiceNamingHarness["sceneOf"] = (o) => h.sceneOf(o);
const row: VoiceNamingHarness["row"] = (job, o) => h.row(job, o);
const stepOf: VoiceNamingHarness["stepOf"] = (reply) => h.stepOf(reply);
const namingWorkOf: VoiceNamingHarness["namingWorkOf"] = (found, s, o) =>
  h.namingWorkOf(found, s, o);
const workOf: VoiceNamingHarness["workOf"] = (s, chats, o) =>
  h.workOf(s, chats, o);
const run: VoiceNamingHarness["run"] = (s, reply) => h.run(s, reply);

test("an unnamed voice is a V in the lines; its reply is kept only as far as it checks, stored under the unnamed turn's key; nothing is asked twice", async () => {
  const t = sceneOf({
    voices: (job) => [row(job, { likeness: [{ personId: "p1", score: 0.8 }] })],
  });
  const { done, work } = await run(t, () => ({
    voices: [
      { confidence: "sure", lines: [1], person: "person:ghost", voice: "V1" },
    ],
  }));
  expect(work.counts).toEqual({ calls: 1, parts: 1 });
  expect(done).toEqual({ calls: 1, stored: 1 });
  expect(h.asked[0]?.lines[1]).toMatch(VOICE_NAMING_V1_LINE);
  expect(h.asked[0]?.lines[0]).toMatch(VOICE_NAMING_ME_LINE);
  // The one entry named someone not offered: stored as an empty answer, never as a name.
  const stored = readReplies(t.where).flat();
  expect(stored).toHaveLength(1);
  expect(JSON.stringify(stored[0])).not.toContain("person:ghost");
  expect(JSON.stringify(stored[0])).toContain("voice:speaker_1");
  expect((await workOf(t)).counts.calls).toBe(0);
});

test("a run whose calendar read fails asks nothing, so the part is asked again once it reads", async () => {
  const t = sceneOf({ voices: (job) => [row(job)] });
  setSettings({
    appointmentsCalendar: { account: "a@example.com", calendar: "Life" },
  });
  const failing = spyOn(
    googleCalendarEvents,
    "readCalendarEvents"
  ).mockRejectedValue(new Error("gog down"));
  try {
    expect((await workOf(t)).counts.calls).toBe(0);
  } finally {
    failing.mockRestore();
    setSettings({ appointmentsCalendar: null });
  }
  expect((await workOf(t)).counts.calls).toBe(1);
});

test("a person matched by sound is not a possible speaker, and their voice is a V; the same person answered by him the day before is offered", async () => {
  const day = (answer: string | null) => {
    const s = sceneOf({
      before: true,
      name: "Dana",
      voices: (job, before) => [
        row(job, { basis: "recognized", personId: "p1", status: "person" }),
        row(before, {
          basis: answer,
          personId: "p1",
          status: "person",
        }),
      ],
    });
    return run(s, () => ({ voices: [] }));
  };
  // Matched by the voice server's sound yesterday only (never answered by him): not offered, so today's match is shown as a V.
  const bySound = (await day("recognized")).work;
  expect(bySound.counts.parts).toBe(1);
  const input0 = bySound.asked[0]?.call.input;
  const shown = (input0?.lines ?? []).join("\n");
  expect(shown).toContain(" V1: ");
  expect(shown).not.toContain("Dana");
  expect(input0?.people).toEqual([]);
  // Answered by him yesterday: offered, so the recognized voice keeps its name and nothing is left to name.
  expect((await day("owner")).work.counts.parts).toBe(0);
});

const CALL: SourceEvent = {
  at: "2026-10-09T09:58:00.000Z",
  chat: "+15550000001",
  fromMe: false,
  id: "call-1",
  phoneCall: { seconds: 3600, video: false },
  sender: "+15550000001",
  source: "phone",
  text: "",
};

test("a turn of someone inside a phone call with them is not heard in person, even when his answer named it", async () => {
  const scene = (chats: SourceEvent[]) => {
    const s = sceneOf({
      before: true,
      name: "Dana",
      voices: (job, before) => [
        row(job, { basis: "recognized", personId: "p1", status: "person" }),
        row(before, { basis: "owner", personId: "p1", status: "person" }),
      ],
    });
    return workOf(s, chats);
  };
  // No call: answered yesterday, so offered, and today's match keeps its name.
  expect((await scene([])).counts.parts).toBe(0);
  // The answer was given during a call with her: she is not offered, today's match is a V.
  expect((await scene([CALL])).counts.parts).toBe(1);
  // A call that ended before the turns leaves it as it was.
  const early = { ...CALL, at: "2026-10-09T08:00:00.000Z" };
  expect((await scene([early])).counts.parts).toBe(0);
  // A disputed WhatsApp call still excludes overlapping turns from heard-in-person,
  // while not counting as an answered call day in the naming brief.
  const disputed: SourceEvent = {
    ...CALL,
    phoneCall: {
      history: { at: CALL.at, seconds: 0 },
      seconds: 3600,
      video: false,
    },
    source: "whatsapp",
  };
  expect((await scene([disputed])).counts.parts).toBe(1);
  const disputedEarly: SourceEvent = {
    ...disputed,
    at: "2026-10-09T08:00:00.000Z",
    phoneCall: {
      history: { at: "2026-10-09T08:00:00.000Z", seconds: 0 },
      seconds: 3600,
      video: false,
    },
  };
  const briefScene = sceneOf({
    before: true,
    name: "Dana",
    voices: (job, before) => [
      row(job, { basis: null, personId: null, status: "unnamed" }),
      row(before, { basis: "owner", personId: "p1", status: "person" }),
    ],
  });
  const briefInput = (await workOf(briefScene, [disputedEarly])).asked[0]?.call
    .input;
  expect(JSON.stringify(briefInput?.people ?? [])).not.toContain("by call");
});

test("a night with nothing new makes no call to lifelog's voices", async () => {
  const s = sceneOf({ voices: (job) => [row(job)] });
  await run(s, () => ({ voices: [] }));
  let calls = 0;
  h.replaceServer({
    "/conversations/c1": () => ({ latestRun: null }),
    [`/transcription-jobs/${s.job}/transcript`]: () => ({
      turns: Array.from({ length: 20 }, (_, t) => ({
        speakerId: `speaker_${t % 2}`,
        text: `remark ${t} ${"w".repeat(1000)}`,
      })),
    }),
    "/speakers/voices": () => {
      calls += 1;
      return [];
    },
  });
  expect((await workOf(s)).counts).toEqual({ calls: 0, parts: 0 });
  expect(calls).toBe(0);
});

test("a voice named later by his answer asks its part again, and the old guess no longer matches", async () => {
  const s = sceneOf({ others: 2, voices: (job) => [row(job)] });
  await run(s, () => ({ voices: [] }));
  expect((await workOf(s)).counts.calls).toBe(0);
  const store = s.open();
  voiceDbOf(store).run(
    "update turns set person_id = 'p1', person_name = 'Dana' where job_id = ? and turn_index % 3 = 1",
    [s.job]
  );
  store.close();
  const again = await workOf(s);
  expect(again.counts).toEqual({ calls: 1, parts: 1 });
  expect(readReplies(s.where).flat()).toHaveLength(1);
});

test("the hidden run shows a voice he answered as an unnamed V with no likeness, and asks only parts holding one", async () => {
  const answered = {
    basis: "owner",
    // Below SOUNDS_LIKE so sound seeding does not offer Dana; tests that the hidden answer itself does not offer her.
    likeness: [{ personId: "p1", score: 0.4 }],
    personId: "p1",
    status: "person",
  };
  const worksOf = async (o: Row) => {
    const s = sceneOf({ name: "Dana", voices: (job) => [row(job, o)] });
    const found = await readConversationSummaryWork(
      VOICE_NAMING_NOW,
      h.people,
      {},
      s.where,
      s.open
    );
    return {
      hidden: await namingWorkOf(found, s, { hiding: hideAnswered }),
      shown: await namingWorkOf(found, s),
    };
  };
  const one = await worksOf(answered);
  // Not hidden, his answer names the voice and nothing is asked; hidden, it is V1 with no name.
  expect(one.shown.counts.parts).toBe(0);
  const input0 = one.hidden.asked[0]?.call.input;
  if (!input0) {
    throw new Error("expected hidden naming input");
  }
  expect(input0.lines.join("\n")).toContain(" V1: ");
  expect(input0.lines.join("\n")).not.toContain("Dana");
  expect(input0.voices).toEqual([{ likeness: [], voice: "V1" }]);
  // His answer on the hidden voice does not make its person a possible speaker: that would hand the model the truth.
  expect(input0.people).toEqual([]);
  // A voice the voice server named by sound and a mixed one hide nothing; one he answered not relevant is hidden too.
  expect(
    (await worksOf({ ...answered, basis: "recognized" })).hidden.counts.parts
  ).toBe(0);
  expect(
    (await worksOf({ ...answered, mixed: true })).hidden.counts.parts
  ).toBe(0);
  expect(
    (await worksOf({ ...answered, personId: null, status: "not_relevant" }))
      .hidden.counts.parts
  ).toBe(1);
});

const strangerRow = (job: string) =>
  row(job, { basis: "owner", status: "unknown" });
const storedVoices = (where: string) =>
  readReplies(where).flatMap((f) =>
    f.map((l) => ("voices" in l.reply ? l.reply.voices : undefined))
  );

test('a voice he answered "A stranger" is stored unknown, whatever the model said or left out', async () => {
  const named = sceneOf({ voices: (job) => [strangerRow(job)] });
  const { done } = await run(named, () => ({
    voices: [{ confidence: "sure", lines: [1], person: "me", voice: "V1" }],
  }));
  expect(done.stored).toBe(1);
  const unknown = [
    { confidence: "weak", lines: [1], person: "unknown", voice: "V1" },
  ];
  expect(storedVoices(named.where)).toEqual([unknown]);
  const left = sceneOf({ voices: (job) => [strangerRow(job)] });
  await run(left, () => ({ voices: [] }));
  expect(storedVoices(left.where)).toEqual([unknown]);
  // Its token and key stay: nothing is asked twice, and a guess under the same key is superseded by the newer line.
  expect((await workOf(left)).counts.calls).toBe(0);
});

test('the hidden run hides a voice he answered "A stranger" and does not check it as answered', async () => {
  const s = sceneOf({ voices: (job) => [strangerRow(job)] });
  const found = await readConversationSummaryWork(
    VOICE_NAMING_NOW,
    h.people,
    {},
    s.where,
    s.open
  );
  const work = await namingWorkOf(found, s, { hiding: hideAnswered });
  expect(work.counts.parts).toBe(1);
  await voiceNaming(
    work,
    40,
    s.where,
    stepOf(() => ({
      voices: [{ confidence: "sure", lines: [1], person: "me", voice: "V1" }],
    }))
  );
  expect(storedVoices(s.where)).toEqual([
    [{ confidence: "sure", lines: [1], person: "me", voice: "V1" }],
  ]);
});

test("an older voice server with no voices route stops the step with a plain message", async () => {
  const s = sceneOf({});
  await expect(workOf(s)).rejects.toThrow("needs a newer voice server");
});

test("a voice he answered as a lifelog id the directory knows only by name still makes that person a possible speaker, keeps their likeness, and a recognized voice of theirs is checked against who could be there", async () => {
  // "p9" is the voice server's id: the directory knows only "Dana", the name the voice server gave it on the turns.
  const day = (answer: string | null) =>
    run(
      sceneOf({
        before: true,
        id: "p9",
        name: "Dana",
        voices: (job, before) => [
          row(job, { basis: "recognized", personId: "p9", status: "person" }),
          row(before, { basis: answer, personId: "p9", status: "person" }),
        ],
      }),
      () => ({ voices: [] })
    );
  expect((await day("recognized")).work.counts.parts).toBe(1);
  expect((await day("owner")).work.counts.parts).toBe(0);
  const s = sceneOf({
    before: true,
    id: "p9",
    name: "Dana",
    others: 2,
    voices: (job, before) => [
      row(job, {
        likeness: [{ personId: "p9", score: 0.8 }],
        speakerLabel: "speaker_2",
      }),
      row(before, { basis: "owner", personId: "p9", status: "person" }),
    ],
  });
  const { work } = await run(s, () => ({ voices: [] }));
  const asked0 = work.asked[0]?.call.input;
  if (!asked0) {
    throw new Error("expected naming input");
  }
  expect(asked0.voices[0]?.likeness).toEqual([
    { person: "person:dana", score: 0.8 },
  ]);
  // The brief counts the same turn that made her possible: heard in person on one day.
  expect(asked0.people[0]?.brief).toContain("heard in person on 1 days");
  // case naming-brief-counts-recognised: recognised by sound yesterday, never answered, she still counts as met then.
  const met = await run(
    sceneOf({
      before: true,
      id: "p9",
      name: "Dana",
      others: 2,
      voices: (job, before) => [
        row(job, {
          likeness: [{ personId: "p9", score: 0.8 }],
          speakerLabel: "speaker_2",
        }),
        row(before, { basis: "recognized", personId: "p9", status: "person" }),
      ],
    }),
    () => ({ voices: [] })
  );
  expect(JSON.stringify(met.work.asked[0]?.call.input)).toContain(
    "heard in person on 1 days"
  );
});

test("again asks a part with a stored reply once more, and the newest line is the current one", async () => {
  const s = sceneOf({ voices: (job) => [row(job)] });
  await run(s, () => ({ voices: [] }));
  const found = await readConversationSummaryWork(
    VOICE_NAMING_NOW,
    h.people,
    {},
    s.where,
    s.open
  );
  expect((await workOf(s)).counts.calls).toBe(0);
  const again = await namingWorkOf(found, s, { again: true });
  expect(again.counts).toEqual({ calls: 1, parts: 1 });
  await voiceNaming(
    again,
    40,
    s.where,
    stepOf(() => ({ voices: [] }))
  );
  expect(readReplies(s.where).flat()).toHaveLength(2);
});

test("Voice's group is one V for the model, with the name it heard, and its guess is stored for each recording voice", async () => {
  const s = sceneOf({
    others: 2,
    queue: (job) => [
      {
        clips: [],
        conversations: 1,
        evidence: [],
        id: "group-1",
        isLikely: false,
        kind: "new_person",
        likely: [],
        name: "Zed",
        personId: null,
        voices: ["speaker_1", "speaker_2"].map((speakerLabel) => ({
          conversationId: "c1",
          jobId: job,
          speakerLabel,
        })),
        words: 100,
      },
    ],
    voices: (job) => [row(job), row(job, { speakerLabel: "speaker_2" })],
  });
  await run(s, () => ({
    voices: [{ confidence: "sure", lines: [1, 2], person: "me", voice: "V1" }],
  }));
  const [shown] = h.asked;
  expect(shown?.lines.join("\n")).not.toContain(" V2: ");
  expect(shown?.voices).toEqual([{ heard: "Zed", likeness: [], voice: "V1" }]);
  expect(storedVoices(s.where)).toEqual([
    [
      { confidence: "sure", lines: [1], person: "me", voice: "V1" },
      { confidence: "sure", lines: [2], person: "me", voice: "V2" },
    ],
  ]);
});

test("a short conversation is read only near a call or a plan; the people he wrote to before it are offered with their chats' titles", async () => {
  const s = sceneOf({ count: 4, voices: (job) => [row(job)] });
  expect((await workOf(s)).counts.calls).toBe(0);
  const plan: SourceEvent = {
    at: "2026-10-10T09:30:00.000Z",
    chat: "+15550000001",
    chatName: "Dana / Dee",
    fromMe: false,
    id: "m1",
    sender: "+15550000001",
    source: "whatsapp",
    text: "on my way",
  };
  const work = await workOf(s, [plan]);
  expect(work.counts.calls).toBe(1);
  const shown = work.asked[0]?.call.input;
  if (!shown) {
    throw new Error("expected naming input");
  }
  expect(shown.people).toMatchObject([
    { chats: ["Dana / Dee"], name: "dana", ref: "person:dana" },
  ]);
  expect(shown.messages.join("\n")).toContain("on my way");
});

test("queued short conversations are always worth naming, carry recurring evidence, seed strong sound matches, and take cap priority", async () => {
  const s = sceneOf({
    count: 4,
    queue: (job) => [
      {
        clips: [],
        conversations: 3,
        evidence: [
          {
            at: "2026-10-08T10:00:00.000Z",
            conversationId: "c0",
            text: "Hey Dana",
          },
          {
            at: "2026-10-10T10:00:00.000Z",
            conversationId: "c1",
            text: "Same conversation quote",
          },
        ],
        exchanges: 2,
        id: "g-short",
        isLikely: false,
        kind: "new_person",
        likely: [],
        name: "Dana",
        personId: null,
        seconds: 12,
        voices: [
          { conversationId: "c1", jobId: job, speakerLabel: "speaker_1" },
        ],
        words: 350,
      },
    ],
    voices: (job) => [row(job, { likeness: [{ personId: "p1", score: 0.8 }] })],
  });
  const work = await workOf(s);
  expect(work.counts.calls).toBe(1);
  expect(work.asked[0]?.queued).toBe(true);
  const shown = work.asked[0]?.call.input;
  if (!shown) {
    throw new Error("expected naming input");
  }
  expect(shown.people.map((p) => p.ref)).toContain("person:dana");
  expect(shown.voices).toEqual([
    {
      evidence: ["Hey Dana"],
      heard: "Dana",
      likeness: [{ person: "person:dana", score: 0.8 }],
      voice: "V1",
    },
  ]);

  // Cap priority: an older queued part runs ahead of a newer non-queued part when cap is 1.
  const seen: string[] = [];
  const [base] = work.asked;
  if (!base) {
    throw new Error("missing asked item");
  }
  await voiceNaming(
    {
      asked: [
        {
          ...base,
          at: "2026-10-12T10:00:00.000Z",
          call: { ...base.call, input: { ...shown, day: "2026-10-12" } },
          queued: false,
        },
        {
          ...base,
          at: "2026-10-10T10:00:00.000Z",
          call: { ...base.call, input: { ...shown, day: "2026-10-10" } },
          queued: true,
        },
      ],
    },
    1,
    s.where,
    stepOf((arg) => {
      seen.push(arg.day);
      return { voices: [] };
    })
  );
  expect(seen).toEqual(["2026-10-10"]);

  // A basis: "recognized" voice with strong likeness (>= SOUNDS_LIKE) and no other Life sign is still seeded into possible.
  const rec = sceneOf({
    name: "Dana",
    voices: (job) => [
      row(job, {
        basis: "recognized",
        likeness: [{ personId: "p1", score: 0.85 }],
        personId: "p1",
        status: "person",
      }),
    ],
  });
  const recWork = await workOf(rec);
  expect(recWork.counts.calls).toBe(1);
  const recInput = recWork.asked[0]?.call.input;
  if (!recInput) {
    throw new Error("expected naming input");
  }
  expect(recInput.people.map((p) => p.ref)).toContain("person:dana");
  expect(recInput.voices).toEqual([
    { likeness: [{ person: "person:dana", score: 0.85 }], voice: "V1" },
  ]);
});

// Regression case reply-stored-after-delete-mid-call: a naming guess is used whatever its stamp, so one heard from words
// he deleted while the call ran stayed.
test("reply-stored-after-delete-mid-call: a naming read he deleted something during stores nothing, and no later call goes out", async () => {
  const t = sceneOf({ voices: (job) => [row(job)] });
  const work = await workOf(t);
  const again = [...work.asked, ...work.asked];
  try {
    h.resetAsked();
    const done = await voiceNaming(
      { asked: again.slice(0, 1) },
      40,
      t.where,
      stepOf(() => {
        appendJsonl(CORRECTIONS, Correction, [
          {
            at: new Date().toISOString(),
            cuts: [],
            kind: "deleted",
            oldHashes: [],
            refs: ["unit_a"],
            said: "0123456789abcdef",
            schemaVersion: 1,
            shown: [],
            withSources: false,
          },
        ]);
        return {
          voices: [
            { confidence: "sure", lines: [1], person: "stranger", voice: "V1" },
          ],
        };
      })
    );
    expect(done.stored).toBe(0);
    expect(readReplies(t.where).flat()).toEqual([]);
    // Words read before the deletion are not sent after it.
    h.resetAsked();
    await voiceNaming(
      { asked: again.slice(1) },
      40,
      t.where,
      stepOf(() => ({ voices: [] }))
    );
    expect(h.asked).toEqual([]);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});
