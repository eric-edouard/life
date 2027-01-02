import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import {
  exchangesBefore,
  noticesOf,
} from "../../agent-service-reads/thread-history-reads";
import { latestAskedAtOf } from "../../agent-service-reads/thread-reads";
import { appendJsonl } from "../../core/jsonl";
import {
  AGENT_SERVICE_STORE,
  FIRST_MESSAGE_STATE,
  OWNER_DATA_DIR,
} from "../../core/paths";
import { setSettings } from "../../core/settings";
import { MAIN_SESSION_PATH } from "../../host/connector/connector-http";
import { localKey } from "../../host/connector/local-key";
import {
  firstMessageOf,
  prepareFirstMessage,
  readPreparedFirstMessage,
} from "../../host/life-thread/first-message";
import { readLifeConversation } from "../../host/life-thread/life-thread";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import * as indexReads from "../../memory/matters/matter-index-reads";
import type {
  MatterBookAndRecords,
  MatterView,
} from "../../memory/matters/matters";
import * as mattersMod from "../../memory/matters/matters";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import {
  CORRECTIONS,
  OWNER_REQUESTS,
  ZONES,
} from "../../memory/store/memory-paths";
import { dayStart, localTime } from "../../memory/time/zone-store";
import * as models from "../../models/llm";
import { Correction } from "../../records/correction";
import type { MatterNow } from "../../records/matter-event";
import { madeBy, said } from "../../test-data/record-fixtures";
import { matterNowFixture } from "../../test-data/test-matters";
import type { AskFile } from "../../wire/main-session-wire";
import { agentToolPortHandler } from "../agent-tool-port";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore, writing } from "../store/agent-service-writes";
import { insertThreadEntryWithFiles } from "../store/thread-writes";
import { setup } from "../test-support/test-agent-service";
import { speakFirstOnOpen } from "./first-message-on-open";
import { messageOf } from "./main-session-prompt";

// Life's first message (docs/glossary.md), from the pass that prepares it to the entry his opening makes. Made-up words.

const BOAT = "matter_0000000000a1";
const TAX = "matter_0000000000b2";
const OWED = "obs_00000000000a";
const NOTED = "obs_00000000000b";
const NOW = new Date("2026-12-16T09:00:00Z");
const SAID = `The yard has a free slot on Friday, so [the boat repair](life:${BOAT}) can move. Want me to book it?`;

const step = (ref: string, text: string) => ({
  at: "2026-11-10T09:00:00Z",
  day: "2026-11-10",
  kind: "to_do" as const,
  quote: "",
  ref,
  text,
});
const view = (id: string, name: string, ref = `${id}-step`): MatterView => ({
  areas: [],
  hasOwnOpenStep: false,
  id,
  important: false,
  lifecycle: "open",
  name,
  openSteps: [step(ref, name)],
  owedTo: [],
  projects: [],
  status: "moving",
  steps: [step(ref, name)],
  waitingOn: [],
  with: [],
});
type Noted = MatterBookAndRecords["records"]["observations"][number];
const noted = (id: string, text: string): Noted => ({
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
let ownerSteps: MatterView[];
let observations: Noted[];
let stored: MatterNow[];
let ask: ReturnType<typeof spyOn<typeof models, "askOnce">>;
let spies: { mockRestore: () => void }[];
let service: AgentService;

const reply = (message: string | null, until: string | null = null) =>
  ask.mockResolvedValue({ message, until });
const shownInput = () =>
  z
    .object({ input: z.record(z.string(), z.unknown()) })
    .parse(ask.mock.calls.at(-1)?.[0]).input;
/** That instant on the day of `NOW`, and the clock set to it. */
const at = (hm: string) => {
  const instant = dayStart("2026-12-16", undefined, hm);
  setSystemTime(instant);
  return instant;
};
const opened = (now = NOW) => speakFirstOnOpen(service, now);
const entries = () =>
  service.db
    .query<
      { answer: string; id: number; kind: string; refs: string; words: null },
      []
    >(
      "select id, words, answer, refs, kind from thread_entry where kind is not null"
    )
    .all();
const asks = (words: string, at: string, files?: AskFile[]) =>
  insertThreadEntryWithFiles(service.db, {
    askedAt: at,
    files,
    key: `key-${at}-${words}`,
    screen: null,
    words,
  });

const deletes = (at: Date) =>
  appendJsonl(CORRECTIONS, Correction, [
    said({
      at: at.toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["obs_00000000000f"],
      said: "0123456789abcdef",
      shown: [],
      withSources: false,
    }),
  ]);
const booked = (): MatterBookAndRecords => ({
  book,
  ownerSteps,
  records: {
    episodeOf: new Map(),
    episodes: [],
    isMailer: () => false,
    ledger: [],
    observations,
    refOf: (r) => r,
    retired: new Map(),
    stamp: undefined,
    todoItems: [],
  },
});
/** `act` lands while the matters are being read, a second after the thread was. */
const whileReading = (act: (at: Date) => void) =>
  spyOn(mattersMod, "readMatterBookAndRecords").mockImplementationOnce(
    async () => {
      await Promise.resolve();
      const at = new Date(Date.now() + 1000);
      setSystemTime(at);
      act(at);
      setSystemTime(new Date(at.getTime() + 1000));
      return booked();
    }
  );

beforeEach(() => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  const dir = dirname(AGENT_SERVICE_STORE);
  rmSync(dir, { force: true, recursive: true });
  service = {
    ...setup().agentService,
    db: openAgentServiceStore(AGENT_SERVICE_STORE),
  };
  setSystemTime(NOW);
  book = [view(BOAT, "Boat repair"), view(TAX, "Tax return")];
  ownerSteps = [view(OWED, "Call the bank", OWED)];
  observations = [noted(NOTED, "The bakery closes in January")];
  stored = [
    matterNowFixture({ delivery: "private", id: BOAT, title: "Boat repair" }),
    matterNowFixture({ id: TAX, title: "Tax return" }),
  ];
  ask = spyOn(models, "askOnce");
  reply(SAID);
  spies = [
    ask,
    spyOn(mattersMod, "readMatterBookAndRecords").mockImplementation(() =>
      Promise.resolve(booked())
    ),
    spyOn(indexReads, "readOpenMatters").mockImplementation(() => stored),
  ];
});
afterEach(() => {
  setSystemTime();
  for (const s of spies) {
    s.mockRestore();
  }
  service.db.close();
  setSettings({ agentService: null });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(FIRST_MESSAGE_STATE, { force: true });
  rmSync(CORRECTIONS, { force: true });
});

test("life-first-message-once: his opening puts the prepared message in the thread once a day, with its records, and an unchanged pass asks once", async () => {
  await prepareFirstMessage(NOW);
  await prepareFirstMessage(NOW);
  expect(ask).toHaveBeenCalledTimes(1);
  // Everything open is shown, whatever its age and even when Life follows it privately.
  expect(shownInput()).toMatchObject({
    matters: [{ ref: BOAT }, { ref: TAX }],
    noted: [{ ref: NOTED }],
    owed: [{ ref: OWED }],
  });

  expect(await opened()).toBe(true);
  expect(entries()).toMatchObject([
    { answer: SAID, kind: "first_message", refs: JSON.stringify([BOAT]) },
  ]);
  expect(await opened()).toBe(false);
  // Said: no call while nothing moved, and no second entry.
  await prepareFirstMessage(NOW);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(await opened()).toBe(false);

  // It is neither a failure notice nor something he asked.
  expect(noticesOf(service.db)).toEqual([]);
  expect(latestAskedAtOf(service.db)).toBeNull();
  // The next day may say one again, and the call sees what it said.
  const next = new Date("2026-12-17T09:00:00Z");
  setSystemTime(next);
  await prepareFirstMessage(next);
  expect(shownInput().said).toMatchObject([{ reactions: [], said: SAID }]);
  expect(await opened(next)).toBe(true);
});

test("life-first-message-stands: what else moves asks again only after two hours; its own record or hour at once", async () => {
  await prepareFirstMessage(at("09:00"));
  observations = [...observations, noted("obs_00000000000c", "Rain on Friday")];
  await prepareFirstMessage(at("10:30"));
  expect(ask).toHaveBeenCalledTimes(1);
  expect(readPreparedFirstMessage()?.message).toBe(SAID);
  await prepareFirstMessage(at("11:00"));
  expect(ask).toHaveBeenCalledTimes(2);
  // Unchanged, it stands all day.
  await prepareFirstMessage(at("18:00"));
  expect(ask).toHaveBeenCalledTimes(2);
  // The record it names moved: at once.
  book = book.map((v) => (v.id === BOAT ? { ...v, name: "Boat, paid" } : v));
  reply(SAID, "19:00");
  await prepareFirstMessage(at("18:10"));
  expect(ask).toHaveBeenCalledTimes(3);
  await prepareFirstMessage(at("18:40"));
  expect(ask).toHaveBeenCalledTimes(3);
  // Its hour passed.
  reply(null);
  await prepareFirstMessage(at("19:00"));
  expect(ask).toHaveBeenCalledTimes(4);
});

test("life-first-message-early-ask: one ask at 00:30 silences nothing, the call is shown it with its time", async () => {
  asks("What time is it?", "2026-12-16T00:30:00.000Z");
  await prepareFirstMessage(NOW);
  expect(shownInput().asks).toEqual([
    { at: localTime("2026-12-16T00:30:00.000Z"), words: "What time is it?" },
  ]);
  expect(shownInput().now).toBe(`Wednesday ${localTime(NOW.toISOString())}`);
  // When a step was recorded, never read as when it is due: its "tomorrow" counts from there.
  expect(shownInput().owed).toMatchObject([
    { recordedOn: "Tuesday 2026-11-10", text: "Call the bank" },
  ]);
  expect(await opened()).toBe(true);
});

test("life-first-message-asked-since: he asked after it was prepared, so it is not offered; the next one is", async () => {
  await prepareFirstMessage(at("09:00"));
  asks("Book the boat repair", at("09:10").toISOString());
  expect(await opened(at("09:11"))).toBe(false);
  expect(entries()).toEqual([]);
  await prepareFirstMessage(at("11:00"));
  expect(ask).toHaveBeenCalledTimes(2);
  expect(await opened(at("11:01"))).toBe(true);
});

test("life-first-message-asked-while-reading: an ask that lands while the matters are read is not in the input, so the message is not offered", async () => {
  whileReading((when) => {
    asks("Book the boat repair", when.toISOString());
  });
  await prepareFirstMessage(at("09:00"));
  expect(shownInput().asks).toEqual([]);
  expect(readPreparedFirstMessage()?.message).toBe(SAID);
  expect(await opened(at("09:01"))).toBe(false);
  expect(entries()).toEqual([]);
});

test("life-first-message-deleted-while-reading: a deletion that lands while the matters are read refuses the message", async () => {
  whileReading(deletes);
  expect((await prepareFirstMessage(at("09:00"))).failed).toBe(1);
  expect(readPreparedFirstMessage()).toBeUndefined();
});

test("life-first-message-file-alone: a file sent with no words is an ask, shown by its name", async () => {
  const photo = [
    { id: `file_${"a".repeat(64)}`, name: "hull.jpg", type: "image/jpeg" },
  ];
  await prepareFirstMessage(at("09:00"));
  asks("", at("09:10").toISOString(), photo);
  expect(await opened(at("09:11"))).toBe(false);
  await prepareFirstMessage(at("11:00"));
  expect(shownInput().asks).toMatchObject([{ files: "hull.jpg", words: "" }]);
  expect(await opened(at("11:01"))).toBe(true);
  // Sent after Life spoke first, it is what he did next.
  writing(service.db, () =>
    asks(
      "",
      at("11:05").toISOString(),
      photo.map((f) => ({ ...f, name: "keel.jpg" }))
    )
  );
  await prepareFirstMessage(at("11:06"), true);
  expect(shownInput().said).toMatchObject([{ nextAsk: "keel.jpg" }]);
});

test("life-first-message-left-behind: a message whose replacement failed or never ran is not said once what it was shown changed", async () => {
  await prepareFirstMessage(at("09:00"));
  observations = [...observations, noted("obs_00000000000c", "Rain on Friday")];
  // No pass ran (the reserve), then one failed.
  expect(await opened(at("11:30"))).toBe(false);
  ask.mockRejectedValue(new Error("made-up failure"));
  expect((await prepareFirstMessage(at("11:30"))).failed).toBe(1);
  expect(await opened(at("11:31"))).toBe(false);
  expect(entries()).toEqual([]);
  reply(SAID);
  await prepareFirstMessage(at("12:00"));
  expect(await opened(at("12:01"))).toBe(true);
});

test("an hour already past is refused with a message and dropped with silence", async () => {
  const past = localTime(new Date(NOW.getTime() - 60_000).toISOString()).slice(
    -5
  );
  reply(SAID, past);
  expect((await prepareFirstMessage(NOW)).failed).toBe(1);
  expect(readPreparedFirstMessage()).toBeUndefined();
  reply(null, past);
  await prepareFirstMessage(NOW);
  expect(readPreparedFirstMessage()).toMatchObject({
    message: null,
    until: null,
  });
  await prepareFirstMessage(NOW);
  expect(ask).toHaveBeenCalledTimes(2);
});

test("silence is kept like a message: the thread opens as usual and the same inputs ask nothing", async () => {
  reply(null);
  await prepareFirstMessage(NOW);
  await prepareFirstMessage(NOW);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(readPreparedFirstMessage()?.message).toBeNull();
  expect(await opened()).toBe(false);
  expect(entries()).toEqual([]);
});

test("nothing outdated: a record closed, changed or hidden since, a passed hour, another day or a deletion says nothing", async () => {
  await prepareFirstMessage(NOW);
  const was = book;
  book = was.filter((v) => v.id !== BOAT);
  expect(await opened()).toBe(false);
  book = was.map((v) =>
    v.id === BOAT ? { ...v, name: "Boat repair, paid" } : v
  );
  expect(await opened()).toBe(false);
  book = was.map((v) =>
    v.id === BOAT ? { ...v, lifecycle: "closed" as const } : v
  );
  expect(await opened()).toBe(false);
  book = was;
  // Another matter moving changes nothing for this one.
  book = was.filter((v) => v.id !== TAX);
  expect(await opened(new Date("2026-12-17T09:00:00Z"))).toBe(false);

  book = was;
  rmSync(FIRST_MESSAGE_STATE);
  reply(SAID, "12:00");
  await prepareFirstMessage(NOW);
  expect(await opened(new Date("2026-12-16T22:00:00Z"))).toBe(false);

  deletes(new Date(NOW.getTime() + 1000));
  expect(await opened()).toBe(false);
  expect(entries()).toEqual([]);
});

test("a matter he put off to a later day or dismissed is not shown; one asleep says until when", async () => {
  const until = "2026-12-20T09:00:00.000Z";
  stored = [
    matterNowFixture({ id: BOAT, snoozedUntil: until }),
    matterNowFixture({
      id: TAX,
      nextStep: {
        kind: "wait_event",
        text: "The letter",
        waitsOn: "the office",
      },
      watch: { ends: false, expects: "the letter", triggers: [], until },
    }),
  ];
  await prepareFirstMessage(NOW);
  expect(shownInput().matters).toMatchObject([
    { asleepUntil: "2026-12-20 10:00", ref: TAX, waitsFor: ["the letter"] },
  ]);
  // Due before the wait ends: not asleep.
  stored = [
    matterNowFixture({
      deadline: "2026-12-18T09:00:00.000Z",
      id: TAX,
      nextStep: {
        kind: "wait_event",
        text: "The letter",
        waitsOn: "the office",
      },
      watch: { ends: false, expects: "the letter", triggers: [], until },
    }),
  ];
  rmSync(FIRST_MESSAGE_STATE, { force: true });
  await prepareFirstMessage(NOW);
  expect(shownInput().matters).toMatchObject([{ asleepUntil: undefined }]);
});

test("a reply naming nothing, too much or what it was not shown is refused, never kept", async () => {
  const shown = new Map(["a", "b", "c", "d"].map((r) => [r, r]));
  const link = (r: string) => `[it](life:${r})`;
  const read = (message: string) =>
    firstMessageOf({ message, until: null }, shown);
  expect(Object.keys(read(`${link("a")} and ${link("b")}`).refs)).toEqual([
    "a",
    "b",
  ]);
  for (const bad of [
    "No link at all.",
    ["a", "b", "c", "d"].map(link).join(" "),
    link("unknown"),
    `${link("a")}\n\`\`\`life:place\n{}\n\`\`\``,
  ]) {
    expect(() => read(bad)).toThrow();
  }
  reply("Something about [a thing](life:matter_ffffffffffff).");
  expect((await prepareFirstMessage(NOW)).failed).toBe(1);
  expect(readPreparedFirstMessage()).toBeUndefined();
  expect(await opened()).toBe(false);
});

test("the dry run says what Life would say and keeps nothing, even after Life spoke first today", async () => {
  await prepareFirstMessage(NOW);
  const refs = readPreparedFirstMessage()?.refs;
  expect(refs).toHaveProperty(BOAT);
  await opened();
  rmSync(FIRST_MESSAGE_STATE, { force: true });
  ask.mockClear();
  const dryRun = await prepareFirstMessage(NOW, true);
  expect(dryRun).toMatchObject({
    prepared: { message: SAID, refs: { [BOAT]: refs?.[BOAT] } },
    wouldAppear: false,
  });
  expect(ask.mock.calls[0]?.[0]).toMatchObject({ ephemeral: true });
  expect(existsSync(FIRST_MESSAGE_STATE)).toBe(false);
  expect(entries()).toHaveLength(1);
});

test("his opening goes through the main session's path, starts no turn, and his next ask is told what Life said, whole", async () => {
  await prepareFirstMessage(NOW);
  const post = (body: unknown) =>
    agentToolPortHandler(service)(
      new Request(`http://127.0.0.1${MAIN_SESSION_PATH}`, {
        body: JSON.stringify(body),
        headers: { authorization: `Bearer ${localKey()}` },
        method: "POST",
      })
    );
  expect((await post({ opened: true, words: "Hi" })).status).toBe(400);
  const answers = await Promise.all(
    [post({ opened: true }), post({ opened: true })].map(async (r) =>
      z.object({ spoke: z.boolean() }).parse(await (await r).json())
    )
  );
  // Two openings at once say it once.
  expect(answers.filter((a) => a.spoke)).toHaveLength(1);
  expect(service.db.query("select count(*) as n from turn").get()).toEqual({
    n: 0,
  });

  const [first] = entries();
  // However many late replies came after it, it is still told.
  writing(service.db, () => {
    for (let i = 0; i < 12; i += 1) {
      service.db.run(
        "insert into thread_entry (asked_at, answered_at, answer, refs, follows) values (?1, ?1, ?2, '[]', ?3)",
        [`2026-12-16T09:01:${10 + i}.000Z`, `Late reply ${i}`, first?.id ?? 0]
      );
    }
  });
  const now = asks("yes, do that", "2026-12-16T09:05:00.000Z");
  const { text } = messageOf(service.db, { words: "yes, do that" }, now);
  expect(text).toContain(
    JSON.stringify({ lifeSpokeFirst: { entry: first?.id, said: SAID } }).slice(
      1,
      -1
    )
  );
  expect(exchangesBefore(service.db, now, 20).at(-1)?.kind).toBe(
    "first_message"
  );
});

test("the thread shows it as Life's answer with no words of his, its links as they are", async () => {
  await prepareFirstMessage(NOW);
  await opened();
  setSystemTime(new Date(NOW.getTime() + 60_000));
  const read = await readLifeConversation();
  expect(JSON.stringify(read)).toContain("can move. Want me to book it?");
});

/** The app opened at `hm` on `day`, a pass having prepared what it could just before. */
const openedAt = async (day: string, hm: string) => {
  const now = dayStart(day, undefined, hm);
  setSystemTime(now);
  await prepareFirstMessage(now);
  return await opened(now);
};

test("life-first-message-late-night: an opening at 03:00 neither says the morning's message nor takes its place", async () => {
  // No sign of him before it.
  expect(await openedAt("2026-12-16", "03:00")).toBe(false);
  expect(await openedAt("2026-12-16", "09:00")).toBe(true);
  // One a day: a long quiet afternoon starts no second one, nor does his late night.
  expect(await openedAt("2026-12-16", "20:00")).toBe(false);
  expect(await openedAt("2026-12-16", "23:30")).toBe(false);
  expect(await openedAt("2026-12-17", "03:00")).toBe(false);
  // Prepared before he comes back, and said when he does.
  expect(await openedAt("2026-12-17", "07:00")).toBe(true);
  expect(await openedAt("2026-12-17", "09:00")).toBe(false);
  expect(entries()).toHaveLength(2);
});

test("life-first-message-asked-first: his ask after the night begins his day, whatever opens next", async () => {
  expect(await openedAt("2026-12-16", "09:00")).toBe(true);
  asks(
    "What time is it?",
    dayStart("2026-12-17", undefined, "08:00").toISOString()
  );
  expect(await openedAt("2026-12-17", "08:30")).toBe(true);
  expect(await openedAt("2026-12-17", "12:00")).toBe(false);
});

test("life-first-message-no-rest: he opens Life every hour, day and night: one a day still, 24 hours apart", async () => {
  const spoke: string[] = [];
  for (let h = 9; h < 9 + 72; h += 1) {
    const day = `2026-12-${16 + Math.floor(h / 24)}`;
    const hm = `${String(h % 24).padStart(2, "0")}:00`;
    // oxlint-disable-next-line no-await-in-loop -- one opening after the other
    if (await openedAt(day, hm)) {
      spoke.push(`${day} ${hm}`);
    }
  }
  expect(spoke).toEqual([
    "2026-12-16 09:00",
    "2026-12-17 09:00",
    "2026-12-18 09:00",
  ]);
});

test("life-first-message-night-worker: awake all night, he hears it when he comes back in the afternoon, not on his shift", async () => {
  const spoke: string[] = [];
  for (const [day, hm] of [
    ["2026-12-16", "16:00"],
    ["2026-12-16", "21:30"],
    ["2026-12-17", "00:30"],
    ["2026-12-17", "03:00"],
    ["2026-12-17", "05:30"],
    ["2026-12-17", "16:00"],
    ["2026-12-18", "03:00"],
    ["2026-12-18", "05:30"],
    ["2026-12-18", "16:00"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one opening after the other
    if (await openedAt(day, hm)) {
      spoke.push(`${day} ${hm}`);
    }
  }
  expect(spoke).toEqual([
    "2026-12-16 16:00",
    "2026-12-17 16:00",
    "2026-12-18 16:00",
  ]);
});

test("life-first-message-zone-change: after a flight his day begins with the morning where he is", async () => {
  const kept = readFileSync(ZONES, "utf-8");
  onTestFinished(() => writeFileSync(ZONES, kept));
  const zone = (from: string, tz: string) =>
    appendFileSync(
      ZONES,
      `${JSON.stringify({ from, schemaVersion: 1, tz })}\n`
    );
  const openedAtInstant = async (iso: string) => {
    const now = new Date(iso);
    setSystemTime(now);
    await prepareFirstMessage(now);
    return await opened(now);
  };
  zone("2026-12-01T00:00:00.000Z", "Europe/Paris");
  expect(await openedAtInstant("2026-12-16T08:00:00.000Z")).toBe(true);
  zone("2026-12-16T19:00:00.000Z", "Asia/Bangkok");
  // 02:30 in Bangkok: still night there, though a new date.
  expect(await openedAtInstant("2026-12-16T19:30:00.000Z")).toBe(false);
  // 08:00 in Bangkok.
  expect(await openedAtInstant("2026-12-17T01:00:00.000Z")).toBe(true);
});

/** An agent's open draft titled `title`, delivered, in the chat `chat`; on `matter` when it names one. */
const card = async (
  title: string,
  o: { chat?: string; matter?: string } = {}
) => {
  const draft = {
    channel: "whatsapp",
    styleDigest: "none",
    text: "See you at seven",
    to: "Climbing group",
  };
  const chat = o.chat ?? `${title}@g.us`;
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_0a0a",
      context: `Made-up reason: ${title}.`,
      deadline: "2026-12-18T09:00:00.000Z",
      draft,
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "skip", label: "Skip" },
      ],
      question: `${title}?`,
      title,
    },
    undefined,
    () => Promise.resolve({ ...draft, chat })
  );
  if (o.matter !== undefined) {
    writeFileSync(
      OWNER_REQUESTS,
      readFileSync(OWNER_REQUESTS, "utf-8").replace(
        `"id":"${id}",`,
        `"id":"${id}","matter":"${o.matter}",`
      )
    );
  }
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" });
  return id;
};
const cardsShown = () =>
  z
    .array(z.object({ ref: z.string() }))
    .parse(shownInput().waitingForAnswer)
    .map((c) => c.ref);

test("life-first-message-cards: an agent's open card reaches the call and can be linked; one put off does not", async () => {
  onTestFinished(() => rmSync(OWNER_REQUESTS, { force: true }));
  const climbers = await card("Answer the climbers");
  const paint = await card("Choose the paint");
  const putsOff = (ref: string) =>
    appendFileSync(
      CORRECTIONS,
      `${JSON.stringify({ at: NOW.toISOString(), kind: "deferred", ref, schemaVersion: 1, until: "2026-12-17T09:00:00.000Z" })}\n`
    );
  putsOff(paint);
  reply(`Should I [answer the climbers](life:${climbers})?`);
  await prepareFirstMessage(NOW);
  expect(shownInput().waitingForAnswer).toMatchObject([
    {
      draft: { text: "See you at seven", to: "Climbing group" },
      question: "Answer the climbers?",
      ref: climbers,
      title: "Answer the climbers",
    },
  ]);
  // Its weekday first: a "tomorrow" in the card's words counts from it.
  expect(JSON.stringify(shownInput().waitingForAnswer)).toMatch(
    /"askedAt":"[A-Z][a-z]+day \d{4}-\d{2}-\d{2} \d{2}:\d{2}"/
  );
  expect(JSON.stringify(shownInput())).not.toContain("Choose the paint");
  // Which open card already buzzed his phone today: by ref, so the put-off one stays out.
  expect(shownInput().notified).toMatchObject([{ ref: climbers }]);
  expect(Object.keys(readPreparedFirstMessage()?.refs ?? {})).toEqual([
    climbers,
  ]);

  // Put off after it was prepared: the message that names it is not said.
  putsOff(climbers);
  expect(await opened()).toBe(false);
  expect(entries()).toEqual([]);
});

test("life-first-message-card-matter: a card on a matter he snoozed or dismissed is not shown, folded into it since or not; one on an open matter is", async () => {
  onTestFinished(() => rmSync(OWNER_REQUESTS, { force: true }));
  const FOLDED = "matter_0000000000c3";
  function mergedInto(id: string): string;
  function mergedInto(id: undefined): undefined;
  function mergedInto(id: string | undefined): string | undefined;
  function mergedInto(id: string | undefined) {
    return id === FOLDED ? BOAT : id;
  }
  const merged = spyOn(indexReads, "readMergedInto").mockReturnValue(
    mergedInto
  );
  try {
    const onBoat = await card("Answer the yard", { matter: BOAT });
    const onFolded = await card("Answer the sailmaker", { matter: FOLDED });
    const onTax = await card("Answer the accountant", { matter: TAX });
    const open = stored;
    await prepareFirstMessage(NOW, true);
    expect(cardsShown().toSorted()).toEqual(
      [onBoat, onFolded, onTax].toSorted()
    );
    stored = open.map((m) =>
      m.id === BOAT
        ? matterNowFixture({
            id: BOAT,
            snoozedUntil: "2026-12-20T09:00:00.000Z",
          })
        : m
    );
    await prepareFirstMessage(NOW, true);
    expect(cardsShown()).toEqual([onTax]);
    stored = open.map((m) =>
      m.id === BOAT
        ? matterNowFixture({
            dismissedAt: "2026-12-15T09:00:00.000Z",
            id: BOAT,
          })
        : m
    );
    await prepareFirstMessage(NOW, true);
    expect(cardsShown()).toEqual([onTax]);
  } finally {
    merged.mockRestore();
  }
});

test("life-first-message-card-sensitive: his words on a person keep a draft into their chat out, though no matter holds it", async () => {
  const PEOPLE = join(OWNER_DATA_DIR, "truth", "people.yaml");
  const people = readFileSync(PEOPLE, "utf-8");
  onTestFinished(() => {
    writeFileSync(PEOPLE, people);
    rmSync(OWNER_REQUESTS, { force: true });
    rmSync(INSTRUCTIONS, { force: true });
  });
  writeFileSync(
    PEOPLE,
    `${people}    handles: { whatsapp: ["+10000000001"] }\n`
  );
  await card("Answer Ana", { chat: "10000000001@s.whatsapp.net" });
  const other = await card("Answer the climbers");
  await prepareFirstMessage(NOW, true);
  expect(cardsShown()).toHaveLength(2);
  appendOwnerInstruction({
    about: "person:test-ana",
    effect: "sensitive",
    said: "made up",
    scope: "made up",
    text: "made up",
  });
  await prepareFirstMessage(NOW, true);
  expect(cardsShown()).toEqual([other]);
});

test("life-first-message-voices: allows life:voices in message and blocks tell for voices alone", () => {
  const shown = new Map([["voices", "digest_v"]]);
  const inMessage = firstMessageOf(
    {
      message:
        "You have a free moment to [name 4 voices](life:voices) before tonight.",
      question: null,
      tell: null,
      until: null,
    },
    shown
  );
  expect(inMessage.refs).toEqual({ voices: "digest_v" });
  expect(inMessage.tell).toBeNull();

  const tellOnlyVoices = firstMessageOf(
    {
      message: null,
      question: null,
      tell: {
        message: "You can [name 4 voices](life:voices) before tonight.",
        until: "22:00",
      },
      until: null,
    },
    shown
  );
  expect(tellOnlyVoices.tell).toBeNull();
});

test("life-first-message-asleep: date-only step due on the same day as wait until stays asleep via shared asleepUntilOf", async () => {
  const open = stored;
  try {
    const sameDayNow = new Date("2026-12-25T09:00:00.000Z");
    const until = "2026-12-25T14:00:00.000Z";
    stored = open.map((m) =>
      m.id === BOAT
        ? matterNowFixture({
            id: BOAT,
            nextStep: {
              kind: "wait_event",
              text: "Wait for yard",
              waitsOn: "the yard",
            },
            steps: [
              {
                due: "2026-12-25",
                kind: "to_do",
                ref: "obs_0000000000a1",
                text: "Check yard quote",
              },
            ],
            watch: { ends: false, expects: "yard reply", triggers: [], until },
          })
        : m
    );
    await prepareFirstMessage(sameDayNow, true);
    const matters = z
      .array(z.object({ asleepUntil: z.string().optional(), ref: z.string() }))
      .parse(shownInput().matters);
    expect(matters.find((m) => m.ref === BOAT)?.asleepUntil).toBe(
      localTime(until)
    );
  } finally {
    stored = open;
  }
});
