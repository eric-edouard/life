import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { entriesHeldByMainTurn } from "../../agent-service-reads/main-turn-hold";
import { threadEntryOf } from "../../agent-service-reads/thread-reads";
import { appendJsonl } from "../../core/jsonl";
import { LOG_DIR, logFileOf } from "../../core/log";
import { AGENT_SERVICE_STORE, FIRST_MESSAGE_STATE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import {
  firstMessageOf,
  prepareFirstMessage,
  readPreparedFirstMessage,
} from "../../host/life-thread/first-message";
import { CHAT_MARKS } from "../../host/messaging/chat-marks";
import * as ownerState from "../../host/owner-requests/owner-state";
import { readOtherNotifications } from "../../host/owner-requests/yesterday-notifications";
import * as memoryReads from "../../memory/index/memory-reads";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import * as indexReads from "../../memory/matters/matter-index-reads";
import type {
  MatterBookAndRecords,
  MatterView,
} from "../../memory/matters/matters";
import * as mattersMod from "../../memory/matters/matters";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { CORRECTIONS, OWNER_REQUESTS } from "../../memory/store/memory-paths";
import { dayStart } from "../../memory/time/zone-store";
import * as models from "../../models/llm";
import * as voiceServerPush from "../../phone-push/voice-server-push";
import { Correction } from "../../records/correction";
import type { MatterNow } from "../../records/matter-event";
import fixtures from "../../test-data/model-stage-fixtures.json";
import {
  madeBy,
  said,
  unit as unitFixture,
} from "../../test-data/record-fixtures";
import { matterNowFixture } from "../../test-data/test-matters";
import { runPhases, TICK_PHASES } from "../agent-service-cycle";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore, writing } from "../store/agent-service-writes";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import { insertThreadEntryWithFiles } from "../store/thread-writes";
import { setup, startMainTurn } from "../test-support/test-agent-service";
import { readPeopleOnce } from "../wakes/agent-service-polls";
import { changeReminder } from "./change-reminder";
import { speakFirstOnOpen } from "./first-message-on-open";
import { ringDueReminders } from "./reminders";
import { tellNow } from "./tell-now";
import { startThreadPushRetries } from "./thread-pushes";

// Tell now (docs/glossary.md), from the pass that chooses it to the one push it makes. Made-up words.

const FORM = "matter_0000000000c3";
const BOAT = "matter_0000000000a1";
const TAX = "matter_0000000000b2";
const NOTE = "obs_00000000000c";
const OWED = "obs_00000000000a";
const TOLD = `[The stall form](life:${FORM}) closes at 18:00 today and is not handed in.`;
const SPOKEN = `[The boat repair](life:${BOAT}) can move to Friday.`;

const step = (ref: string, text: string) => ({
  at: "2026-12-14T09:00:00Z",
  day: "2026-12-14",
  kind: "to_do" as const,
  quote: "",
  ref,
  text,
});
const view = (id: string, name: string): MatterView => ({
  areas: [],
  hasOwnOpenStep: false,
  id,
  important: false,
  lifecycle: "open",
  name,
  openSteps: [step(`${id}-step`, name)],
  owedTo: [],
  projects: [],
  status: "moving",
  steps: [step(`${id}-step`, name)],
  waitingOn: [],
  with: [],
});

const noted = (
  id: string,
  text: string
): MatterBookAndRecords["records"]["observations"][number] => ({
  area: null,
  at: "2026-12-16T08:00:00Z",
  confidence: 1,
  date: "2026-12-16",
  id,
  importance: 2,
  madeBy: { ...madeBy, unitHash: "0123456789abcdef" },
  quote: text,
  refiled: false,
  schemaVersion: 1,
  source: { channel: "voice", ref: id },
  speaker: "person:owner",
  speakerName: undefined,
  subjects: [],
  text,
  type: "news",
  tz: "UTC",
  unit: "voice:made-up",
  unmapped: false,
  validFrom: null,
  validTo: null,
  when: null,
});

let book: MatterView[];
let observations: MatterBookAndRecords["records"]["observations"];
let stored: MatterNow[];
let ownerSteps: MatterView[];
let service: AgentService;
let badUntil: number | undefined;
let ask: ReturnType<typeof spyOn<typeof models, "askOnce">>;
let push: ReturnType<typeof spyOn<typeof voiceServerPush, "notifyPhone">>;
let spies: { mockRestore: () => void }[];

const at = (hm: string) => {
  const instant = dayStart("2026-12-16", undefined, hm);
  setSystemTime(instant);
  return instant;
};
const reply = (
  message: string | null = null,
  tell: string | null = TOLD,
  until: string | null = "18:00"
) =>
  ask.mockResolvedValue({
    message,
    tell: tell === null ? null : { message: tell, until },
    until: null,
  });
const form = (over: Partial<Parameters<typeof matterNowFixture>[0]> = {}) =>
  matterNowFixture({
    deadline: "2026-12-16T18:00:00Z",
    id: FORM,
    title: "Market stall form",
    ...over,
  });
const restored = (over: Partial<Parameters<typeof matterNowFixture>[0]>) => {
  stored = stored.map((m) => (m.id === FORM ? form(over) : m));
};
const shownInput = () =>
  z
    .object({ input: z.record(z.string(), z.unknown()) })
    .parse(ask.mock.calls.at(-1)?.[0]).input;
const rowsOfDay = () =>
  readOtherNotifications({
    from: dayStart("2026-12-16").getTime(),
    to: dayStart("2026-12-17").getTime(),
  });
const entries = () =>
  service.db
    .query<{ answer: string; id: number; kind: string }, []>(
      "select id, answer, kind from thread_entry where kind is not null order by id"
    )
    .all();
const told = () => entries().filter((e) => e.kind === "told_now");
/** The pass, then the tick, at `hm`; then what the tick did not wait for. */
const run = async (hm: string) => {
  const now = at(hm);
  await prepareFirstMessage(now);
  await tellNow(service);
  await Bun.sleep(0);
};
const tick = async () => {
  await tellNow(service);
  await Bun.sleep(0);
};
const instruct = (effect: "interrupt" | "quiet" | "sensitive") => {
  appendOwnerInstruction({
    about: `matter:${FORM}`,
    effect,
    said: "made up",
    scope: "made up",
    text: "made up",
  });
};
const level = (minInterruptImpact: "asked" | "medium") => {
  setSettings({ preferences: { minInterruptImpact } });
};

beforeEach(() => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
    preferences: null,
  });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  service = {
    ...setup().agentService,
    db: openAgentServiceStore(AGENT_SERVICE_STORE),
  };
  at("09:00");
  // Entry ids start over with each store: no earlier test's accepted push may name one.
  rmSync(join(LOG_DIR, logFileOf("2026-12-16")), { force: true });
  badUntil = undefined;
  observations = [];
  ownerSteps = [];
  book = [view(FORM, "Market stall form"), view(BOAT, "Boat repair")];
  stored = [form(), matterNowFixture({ id: BOAT, title: "Boat repair" })];
  ask = spyOn(models, "askOnce");
  reply();
  push = spyOn(voiceServerPush, "notifyPhone").mockResolvedValue(true);
  spies = [
    ask,
    push,
    spyOn(mattersMod, "readMatterBookAndRecords").mockImplementation(() =>
      Promise.resolve({
        book,
        ownerSteps,
        records: {
          episodeOf: new Map(),
          episodes: [],
          isMailer: () => false,
          ledger: [],
          observations,
          refOf: (r: string) => r,
          retired: new Map(),
          stamp: undefined,
          todoItems: [],
        },
      })
    ),
    spyOn(memoryReads, "readRawUnitsByIds").mockImplementation((ids) =>
      ids.map((id) => unitFixture({ id, key: CHAT }))
    ),
    spyOn(indexReads, "readOpenMatters").mockImplementation(() => stored),
    spyOn(ownerState, "ownerMomentNow").mockImplementation(() =>
      Promise.resolve({ badUntil, line: "made up" })
    ),
  ];
});
afterEach(() => {
  setSystemTime();
  for (const s of spies) {
    s.mockRestore();
  }
  service.db.close();
  setSettings({ agentService: null, preferences: null });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  for (const file of [
    FIRST_MESSAGE_STATE,
    CORRECTIONS,
    INSTRUCTIONS,
    CHAT_MARKS,
    OWNER_REQUESTS,
  ]) {
    rmSync(file, { force: true });
  }
});

test("tell-now-once: told and rung once, across ticks, a restart and a crash before the file was cleared", async () => {
  await prepareFirstMessage(at("09:00"));
  const prepared = readFileSync(FIRST_MESSAGE_STATE, "utf-8");
  await tick();
  expect(told()).toMatchObject([{ answer: TOLD }]);
  expect(push).toHaveBeenCalledTimes(1);
  expect(push.mock.calls[0]?.[0]).toMatchObject({ kind: "thread.answered" });
  await tick();
  service.db.close();
  service.db = openAgentServiceStore(AGENT_SERVICE_STORE);
  writeFileSync(FIRST_MESSAGE_STATE, prepared);
  await tick();
  // Chosen again two hours on: the record reads the same, and dropping it asks nothing more.
  book = book.map((v) => (v.id === BOAT ? { ...v, name: "Boat, paid" } : v));
  await run("11:30");
  await run("12:00");
  expect(ask).toHaveBeenCalledTimes(2);
  expect(told()).toHaveLength(1);
  expect(push).toHaveBeenCalledTimes(1);
});

test("tell-now-changed: a new deadline is told again at once", async () => {
  await run("09:00");
  await run("12:00");
  const before = told().length;
  restored({ deadline: "2026-12-16T17:00:00Z" });
  await run("12:05");
  expect(told()).toHaveLength(before + 1);
});

test("tell-now-asleep: only when it next wakes moved: never told again", async () => {
  await run("09:00");
  restored({ deferredAt: "2026-12-16T09:30:00Z" });
  book = book.map((v) => (v.id === BOAT ? { ...v, name: "Boat, paid" } : v));
  await run("11:30");
  expect(told()).toHaveLength(1);
});

test("tell-now-only-asked: under Only what I ask it waits in the chat, even when an interrupt covers it", async () => {
  level("asked");
  instruct("interrupt");
  await run("09:00");
  expect(told()).toHaveLength(1);
  expect(push).not.toHaveBeenCalled();
  expect(readUnsentThreadPushes(service.db)).toEqual([]);
});

test("tell-now-level-changed: Only what I ask chosen between the write and the send: nothing rings", async () => {
  push.mockResolvedValue(false);
  await run("09:00");
  expect(push).toHaveBeenCalledTimes(1);
  level("asked");
  at("09:05");
  startThreadPushRetries(service.db);
  await Bun.sleep(0);
  expect(push).toHaveBeenCalledTimes(1);
  expect(readUnsentThreadPushes(service.db)).toEqual([]);
  expect(threadEntryOf(service.db, told()[0]?.id ?? 0)).not.toBeNull();
});

test("tell-now-late: a push that failed is not retried once the chance has closed", async () => {
  push.mockResolvedValue(false);
  await run("09:00");
  expect(push).toHaveBeenCalledTimes(1);
  at("18:00");
  startThreadPushRetries(service.db);
  await Bun.sleep(0);
  expect(push).toHaveBeenCalledTimes(1);
  expect(readUnsentThreadPushes(service.db)).toEqual([]);
  expect(told()).toHaveLength(1);
});

test.each(["quiet", "sensitive"] as const)(
  "tell-now-%s: his word keeps it off his lock screen, and it waits in the chat",
  async (effect) => {
    instruct(effect);
    await run("09:00");
    expect(told()).toHaveLength(1);
    expect(push).not.toHaveBeenCalled();
  }
);

test("tell-now-main-turn: it waits for the main session's turn to end, then is told once", async () => {
  const turn = startMainTurn(service);
  await run("09:01");
  await tick();
  expect(told()).toEqual([]);
  turn.end();
  await tick();
  expect(told()).toHaveLength(1);
  expect(push).toHaveBeenCalledTimes(1);
});

test("tell-now-main-turn-closing: a chance that closes within 10 minutes is told, rung and in his thread during the turn", async () => {
  reply(null, TOLD, "09:09");
  startMainTurn(service);
  await run("09:01");
  expect(told()).toHaveLength(1);
  expect(push).toHaveBeenCalledTimes(1);
  expect(entriesHeldByMainTurn(service.db).size).toBe(0);
});

test("tell-now-busy: a bad moment holds it until it ends", async () => {
  badUntil = dayStart("2026-12-16", undefined, "10:00").getTime();
  await run("09:00");
  expect(told()).toEqual([]);
  // Held: nothing is read again before the hold ends.
  const reads = spyOn(mattersMod, "readMatterBookAndRecords");
  const before = reads.mock.calls.length;
  await tick();
  expect(reads).toHaveBeenCalledTimes(before);
  badUntil = undefined;
  at("10:00");
  await tick();
  expect(told()).toHaveLength(1);
  expect(push).toHaveBeenCalledTimes(1);
});

const DROPPED = {
  asked: () => {
    insertThreadEntryWithFiles(service.db, {
      askedAt: at("09:01").toISOString(),
      key: "made-up",
      screen: null,
      words: "What about the form?",
    });
  },
  changed: () => {
    restored({ deadline: "2026-12-16T12:00:00Z" });
  },
  deleted: () => {
    appendJsonl(CORRECTIONS, Correction, [
      said({
        at: at("09:01").toISOString(),
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["obs_00000000000f"],
        said: "0123456789abcdef",
        shown: [],
        withSources: false,
      }),
    ]);
  },
  over: () => {
    at("18:00");
  },
};
test.each(Object.entries(DROPPED))(
  "tell-now-%s: not told",
  async (_, happens) => {
    await prepareFirstMessage(at("09:00"));
    happens();
    await tick();
    expect(told()).toEqual([]);
    expect(push).not.toHaveBeenCalled();
  }
);

test("tell-now-first-message: telling never uses up the day's first message, and after it a tell still goes", async () => {
  reply(SPOKEN, null);
  await prepareFirstMessage(at("09:00"));
  expect(await speakFirstOnOpen(service, at("09:01"))).toBe(true);
  reply(SPOKEN);
  restored({ deadline: "2026-12-16T17:00:00Z" });
  await run("09:30");
  expect(ask).toHaveBeenCalledTimes(2);
  // Code refuses the second opening message, not the tell.
  expect(readPreparedFirstMessage()?.message).toBeNull();
  expect(entries().map((e) => e.kind)).toEqual(["first_message", "told_now"]);
  expect(await speakFirstOnOpen(service, at("09:31"))).toBe(false);
});

test("tell-now-morning: the pass that may write again asks at once, so a night's tell costs no morning message", async () => {
  const before = dayStart("2026-12-15", undefined, "09:00");
  setSystemTime(before);
  reply(SPOKEN, null);
  await prepareFirstMessage(before);
  expect(await speakFirstOnOpen(service, before)).toBe(true);
  await prepareFirstMessage(at("03:00"));
  expect(shownInput().mayWrite).toBe(false);
  // Ninety minutes on, inside the two hours: only that it may write moved.
  await prepareFirstMessage(at("04:30"));
  expect(shownInput().mayWrite).toBe(true);
});

test("tell-now-then-first-message: a tell delivered first leaves the opening its message", async () => {
  reply(SPOKEN);
  await run("09:00");
  expect(told()).toHaveLength(1);
  expect(await speakFirstOnOpen(service, at("09:01"))).toBe(true);
});

test("tell-now-both: the record told now is left out of the opening", async () => {
  reply(TOLD);
  await run("09:00");
  expect(await speakFirstOnOpen(service, at("09:01"))).toBe(false);
  expect(entries().map((e) => e.kind)).toEqual(["told_now"]);
});

test("tell-now-new: a new matter asks again at once; a new noted line waits its two hours", async () => {
  reply(null, null);
  await run("09:00");
  observations = [noted("obs_00000000000c", "Rain on Friday")];
  await run("09:30");
  expect(ask).toHaveBeenCalledTimes(1);
  book = [...book, view(TAX, "Tax return")];
  stored = [...stored, matterNowFixture({ id: TAX, title: "Tax return" })];
  await run("10:00");
  expect(ask).toHaveBeenCalledTimes(2);
});

test("tell-now-yesterday: it is listed with what each level would have done, beside the rings", async () => {
  level("asked");
  await run("09:00");
  expect(await rowsOfDay()).toMatchObject([
    {
      atLevels: {
        asked: { result: "silent" },
        high: { isAbout: true, result: "pushed" },
      },
      result: "silent",
      title: "The stall form closes at 18:00 today and is not handed in.",
    },
  ]);
});

test("tell-now-reminders: the call sees what will ring and what rang, and Yesterday lists the ring", async () => {
  const title = "Hand in the stall form";
  reply(null, null);
  changeReminder(
    service.db,
    {
      action: "set",
      said: "made up",
      title,
      when: { at: "2026-12-16T17:00" },
    },
    "made up",
    null
  );
  await run("09:00");
  expect(shownInput().reminders).toEqual([
    { next: "Wednesday 2026-12-16 17:00", title },
  ]);
  at("17:00");
  ringDueReminders(service);
  await Bun.sleep(0);
  restored({ deadline: "2026-12-16T19:00:00Z" });
  await run("17:01");
  expect(shownInput().rang).toMatchObject([{ title }]);
  expect(await rowsOfDay()).toMatchObject([{ result: "pushed", title }]);
});

test("tell-now-until-null: a chance that closes after today is delivered", async () => {
  reply(null, TOLD, null);
  await run("18:30");
  expect(told()).toHaveLength(1);
  expect(push).toHaveBeenCalledTimes(1);
});

test("tell-now-until-null-meeting: a busy evening holds it, since that chance is not near", async () => {
  reply(null, TOLD, null);
  badUntil = dayStart("2026-12-16", undefined, "23:30").getTime();
  await run("21:30");
  expect(told()).toEqual([]);
  expect(push).not.toHaveBeenCalled();
});

test("tell-now-until-null-late: a push that keeps failing ends with its day", async () => {
  reply(null, TOLD, null);
  push.mockResolvedValue(false);
  await run("18:30");
  expect(push).toHaveBeenCalledTimes(1);
  setSystemTime(dayStart("2026-12-17", undefined, "03:00"));
  startThreadPushRetries(service.db);
  await Bun.sleep(0);
  expect(push).toHaveBeenCalledTimes(1);
  expect(readUnsentThreadPushes(service.db)).toEqual([]);
});

test("tell-now-yesterdays: one chosen yesterday and never delivered is dropped", async () => {
  reply(null, TOLD, null);
  await prepareFirstMessage(at("23:00"));
  setSystemTime(dayStart("2026-12-17", undefined, "00:10"));
  await tick();
  expect(told()).toEqual([]);
});

test.each([
  ["08:00", "09:00"],
  ["09:00", "21:00"],
])(
  "tell-now-past-hour: %s, already gone at %s, is never kept",
  async (until, now) => {
    reply(null, TOLD, until);
    await prepareFirstMessage(at(now));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(readPreparedFirstMessage()?.tell).toBeNull();
  }
);

test("tell-now-after-midnight: an hour that comes again tonight is still ahead", async () => {
  reply(null, TOLD, "00:59");
  await run("17:47");
  expect(told()).toHaveLength(1);
  expect(push).toHaveBeenCalledTimes(1);
});

test("tell-now-across-midnight: held past midnight, it is still told before its hour", async () => {
  reply(null, TOLD, "04:00");
  badUntil = dayStart("2026-12-17", undefined, "00:05").getTime();
  await run("23:30");
  expect(told()).toEqual([]);
  badUntil = undefined;
  setSystemTime(dayStart("2026-12-17", undefined, "00:06"));
  await tick();
  expect(told()).toHaveLength(1);
});

test("tell-now-requests-only: agents that work only when asked never keep Life's own word from him", async () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
      requestedWorkSince: "2026-12-14T09:00:00.000Z",
    },
  });
  await prepareFirstMessage(at("09:00"));
  await runPhases(
    TICK_PHASES.filter((p) => p.name === "tell_now"),
    service,
    { isPollDue: false, people: readPeopleOnce() }
  );
  await Bun.sleep(0);
  expect(told()).toHaveLength(1);
  expect(push).toHaveBeenCalledTimes(1);
});

test.each(["asked", "changed"] as const)(
  "tell-now-again-%s: dropped unsaid, the next pass asks again with it in view",
  async (why) => {
    await prepareFirstMessage(at("09:00"));
    if (why === "asked") {
      DROPPED.asked();
    } else {
      book = book.map((v) =>
        v.id === FORM ? { ...v, openSteps: [step("s", "Sign, then send")] } : v
      );
    }
    await tick();
    expect(told()).toEqual([]);
    await run("09:30");
    expect(ask).toHaveBeenCalledTimes(2);
    expect(told()).toHaveLength(1);
  }
);

test("tell-now-again-noted: a noted line's tell dropped for an ask is asked again too", async () => {
  book = [];
  stored = [];
  observations = [noted(NOTE, "The stall closes at 18:00")];
  reply(null, `[The stall](life:${NOTE}) closes at 18:00.`);
  await prepareFirstMessage(at("09:00"));
  DROPPED.asked();
  await tick();
  await run("09:30");
  expect(told()).toHaveLength(1);
});

test("tell-now-pair: an old thing named beside a new one is told once, and alone never again", async () => {
  await run("09:00");
  book = [...book, view(TAX, "Tax return")];
  stored = [
    ...stored,
    matterNowFixture({
      deadline: "2026-12-16T12:00:00Z",
      id: TAX,
      title: "Tax return",
    }),
  ];
  reply(null, `${TOLD} So does [the tax return](life:${TAX}).`);
  await run("09:30");
  expect(told()).toHaveLength(2);
  // Chosen again, together and alone: both read as told.
  book = book.map((v) => (v.id === BOAT ? { ...v, name: "Boat, paid" } : v));
  await run("12:00");
  reply();
  book = book.map((v) => (v.id === BOAT ? { ...v, name: "Boat, sold" } : v));
  await run("14:30");
  expect(ask).toHaveBeenCalledTimes(4);
  expect(told()).toHaveLength(2);
});

const PERSON = "person:test-ana";
/** The chat every made-up observation was read in. */
const CHAT = "!climbers:life.test";
const ABOUT = [
  ["quiet", PERSON],
  ["sensitive", PERSON],
  ["quiet", "channel:voice"],
  ["sensitive", "project:boat"],
  ["quiet", `channel:${CHAT}`],
  ["sensitive", `channel:${CHAT}`],
] as const;

test.each(
  (
    [
      ["noted", NOTE],
      ["owed", OWED],
    ] as const
  ).flatMap(([record, ref]) =>
    ABOUT.map(([effect, about]) => [record, effect, about, ref] as const)
  )
)(
  "tell-now-about-%s: %s on %s keeps it off his lock screen",
  async (record, effect, about, ref) => {
    observations = [
      {
        ...noted(ref, "Ana's test closes at 18:00"),
        subjects: ["project:boat"],
      },
    ];
    if (record === "owed") {
      const called = { ...step(ref, "Call"), with: PERSON };
      ownerSteps = [
        {
          ...view(ref, "Call the lab"),
          openSteps: [called],
          steps: [called],
        },
      ];
    } else {
      observations = observations.map((o) => ({ ...o, speaker: PERSON }));
    }
    appendOwnerInstruction({
      about,
      effect,
      said: "made up",
      scope: "made up",
      text: "made up",
    });
    reply(null, `[The test](life:${ref}) closes at 18:00.`);
    await run("09:00");
    expect(told()).toHaveLength(1);
    expect(push).not.toHaveBeenCalled();
  }
);

test.each(["quiet", "sensitive"] as const)(
  "tell-now-chat-%s: his words on a chat hold for a matter with a step read in it, and for no other",
  async (effect) => {
    const read = step(NOTE, "Hand the form in");
    book = book.map((v) => (v.id === FORM ? { ...v, steps: [read] } : v));
    observations = [noted(NOTE, "Hand the form in")];
    for (const [about, rings] of [
      ["channel:!other:life.test", 1],
      [`channel:${CHAT}`, 0],
    ] as const) {
      push.mockClear();
      rmSync(INSTRUCTIONS, { force: true });
      restored({ deadline: `2026-12-16T1${7 + rings}:00:00Z` });
      appendOwnerInstruction({
        about,
        effect,
        said: "made up",
        scope: "made up",
        text: "made up",
      });
      await run(rings === 1 ? "09:00" : "12:00");
      expect(push).toHaveBeenCalledTimes(rings);
    }
    expect(told()).toHaveLength(2);
  }
);

test.each(["off", "quiet"] as const)(
  "tell-now-muted-%s: a card into a chat he muted waits in the chat",
  async (notify) => {
    const chat = "10000000009@s.whatsapp.net";
    writeFileSync(
      CHAT_MARKS,
      JSON.stringify({
        changed: [],
        chats: { [`chat:whatsapp|${chat}`]: { notify } },
        people: {},
        seq: 1,
        sources: {},
      })
    );
    const draft = {
      channel: "whatsapp",
      styleDigest: "none",
      text: "See you at seven",
      to: "Climbing group",
    };
    const { id } = await submitOwnerRequest(
      "agent_service",
      {
        agent: "agt_0a0a",
        context: "Made-up reason.",
        deadline: "2026-12-16T18:00:00.000Z",
        draft,
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "skip", label: "Skip" },
        ],
        question: "Answer the climbers?",
        title: "Answer the climbers",
      },
      undefined,
      () => Promise.resolve({ ...draft, chat })
    );
    reply(null, `[The climbers](life:${id}) need an answer by 18:00.`);
    await run("09:00");
    expect(told()).toHaveLength(1);
    expect(push).not.toHaveBeenCalled();
  }
);

test.each([
  "[bank](https://evil.example)",
  "see https://evil.example",
  "see www.evil.example",
  "see evil.example/pay",
  "[bank][1]\n\n[1]: //evil.example/x",
  "<mailto:a@evil.example>",
  "[bank](//evil.example)",
  "[confirm it](life://pair?code=1)",
  "[confirm it](life:&#47;&#47;pair)",
  "<a@evil.example>",
  "[it][1]\n\n[1]: https&#58;//evil.example\n\n",
  "![scan](/x.png)",
])("tell-now-link: %s is refused in either message", (link) => {
  const shown = new Map([[FORM, "d"]]);
  const words = `Pay at ${link} for [the form](life:${FORM}).`;
  for (const sent of [
    { message: words, tell: null },
    { message: null, tell: { message: words, until: null } },
  ]) {
    expect(() => firstMessageOf({ ...sent, until: null }, shown)).toThrow(
      "links only to records"
    );
  }
});

test("tell-now-noted-by: a noted line says who said it and where", async () => {
  observations = [{ ...noted(NOTE, "Act now"), speakerName: "A stranger" }];
  await run("09:00");
  expect(shownInput().noted).toMatchObject([
    { by: "A stranger", via: "voice" },
  ]);
});

// The live cases must show the model what a real call shows it.
test("tell-now-cases: every prompt case has exactly the keys a real call sends", async () => {
  await run("09:00");
  const sent = Object.keys(shownInput()).toSorted();
  const { cases } = fixtures["life-first-message"];
  expect(cases.map((c) => [c.id, Object.keys(c.input).toSorted()])).toEqual(
    cases.map((c) => [c.id, sent])
  );
});

test("tell-now-shown: the call is shown his level, reminders, what was told and whether it may write", async () => {
  await run("09:00");
  await run("12:00");
  restored({ deadline: "2026-12-16T17:00:00Z" });
  await run("12:05");
  expect(shownInput()).toMatchObject({
    interruptions: "Life decides",
    mayWrite: true,
    moment: "made up",
    reminders: [],
    told: [{ at: "Wednesday 2026-12-16 09:00", said: TOLD }],
  });
  // As a wall clock where he is, however the record stores it.
  expect(shownInput().matters).toContainEqual(
    expect.objectContaining({ deadline: "2026-12-16 18:00" })
  );
});

test("tell-now-rings-that-sound: a good moment is no ring, and one settled unsaid did not ring", async () => {
  reply(null, null);
  const id = changeReminder(
    service.db,
    {
      action: "set",
      said: "made up",
      title: "Back up the photos",
      when: { at: "2026-12-16T17:00", look: "good_moment" },
    },
    "made up",
    null
  ).result.id;
  await run("09:00");
  expect(shownInput().reminders).toEqual([]);
  // As a `quiet` settlement leaves it: its entry and its Done at one instant.
  writing(service.db, () => {
    service.db
      .query(
        "insert into thread_entry (id, asked_at, answer, refs, answered_at, kind) values (900, ?1, '', '[]', ?1, 'reminder')"
      )
      .run(at("09:30").toISOString());
    service.db
      .query(
        "update reminder set entry_id = 900, state = 'done', answered = 'done', answered_at = ?1, ended_at = ?1 where id = ?2"
      )
      .run(at("09:30").toISOString(), id);
  });
  restored({ deadline: "2026-12-16T19:00:00Z" });
  await run("12:05");
  expect(shownInput().rang).toEqual([]);
});
