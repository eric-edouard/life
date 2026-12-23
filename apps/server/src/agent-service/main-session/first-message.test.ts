import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import {
  exchangesBefore,
  latestAskedAtOf,
  noticesOf,
} from "../../agent-service-reads/thread-reads";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_SERVICE_STORE, FIRST_MESSAGE_STATE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { MAIN_SESSION_PATH } from "../../host/connector/connector-http";
import { localKey } from "../../host/connector/local-key";
import {
  firstMessageOf,
  prepareFirstMessage,
  readPreparedFirstMessage,
} from "../../host/life-thread/first-message";
import { readLifeConversation } from "../../host/life-thread/life-thread";
import * as indexReads from "../../memory/matters/matter-index-reads";
import * as mattersMod from "../../memory/matters/matters";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { dayStart, localTime } from "../../memory/time/zone-store";
import * as models from "../../models/llm";
import { Correction } from "../../records/correction";
import type { MatterNow } from "../../records/matter-event";
import { matterNowFixture } from "../../test-data/test-matters";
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
const view = (id: string, name: string, over: object = {}) => ({
  important: false,
  lifecycle: "open",
  name,
  openSteps: [step(`${id}-step`, `Next on ${name}`)],
  steps: [step(`${id}-step`, `Next on ${name}`)],
  ...over,
});
const noted = (id: string, text: string, date = "2026-12-16") => ({
  date,
  id,
  source: { channel: "voice" },
  text,
  type: "event",
});

let book: Record<string, unknown>[];
let ownerSteps: Record<string, unknown>[];
let observations: ReturnType<typeof noted>[];
let stored: MatterNow[];
let ask: ReturnType<typeof spyOn<typeof models, "askOnce">>;
let spies: { mockRestore: () => void }[];
let service: AgentService;

const reply = (message: string | null, until: string | null = null) =>
  ask.mockResolvedValue({ message, until } as never);
const shownInput = () =>
  (ask.mock.calls.at(-1)?.[0] as unknown as { input: Record<string, never> })
    .input as Record<string, unknown>;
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
const asks = (words: string, at: string) =>
  insertThreadEntryWithFiles(service.db, {
    askedAt: at,
    files: undefined,
    key: `key-${words}`,
    screen: null,
    words,
  } as never);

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
  book = [
    { ...view(BOAT, "Boat repair"), id: BOAT },
    { ...view(TAX, "Tax return"), id: TAX },
  ];
  ownerSteps = [
    {
      ...view(OWED, "Call the bank"),
      id: OWED,
      openSteps: [step(OWED, "Call the bank")],
      steps: [step(OWED, "Call the bank")],
    },
  ];
  observations = [noted(NOTED, "The bakery closes in January")];
  stored = [
    matterNowFixture({ delivery: "private", id: BOAT, title: "Boat repair" }),
    matterNowFixture({ id: TAX, title: "Tax return" }),
  ];
  ask = spyOn(models, "askOnce");
  reply(SAID);
  spies = [
    ask,
    spyOn(mattersMod, "readMatterBookAndRecords").mockImplementation((() =>
      Promise.resolve({
        book,
        ownerSteps,
        records: { observations, retired: new Map() },
      })) as never),
    spyOn(indexReads, "readOpenMatters").mockImplementation(() => stored),
  ];
});
afterEach(() => {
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
  expect(
    ["matters", "owed", "noted"].map((k) =>
      (shownInput()[k] as { ref: string }[]).map((r) => r.ref)
    )
  ).toEqual([[BOAT, TAX], [OWED], [NOTED]]);

  expect(await opened()).toBe(true);
  expect(entries()).toMatchObject([
    { answer: SAID, kind: "first_message", refs: JSON.stringify([BOAT]) },
  ]);
  expect(await opened()).toBe(false);
  // Said: nothing more is prepared today, and what was is gone.
  await prepareFirstMessage(NOW);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(existsSync(FIRST_MESSAGE_STATE)).toBe(false);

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
  book = was.map((v) => (v.id === BOAT ? { ...v, lifecycle: "closed" } : v));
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

  appendJsonl(CORRECTIONS, Correction, [
    {
      at: new Date(NOW.getTime() + 1000).toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["obs_00000000000f"],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    } as never,
  ]);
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
    { asleepUntil: until, ref: TAX, waitsFor: ["the letter"] },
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
    `${link("a")}\n\`\`\`life:phrase\n{}\n\`\`\``,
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
  await opened();
  rmSync(FIRST_MESSAGE_STATE);
  ask.mockClear();
  const said = await prepareFirstMessage(NOW, true);
  expect(said).toMatchObject({
    prepared: { message: SAID, refs: { [BOAT]: expect.any(String) } },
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
      (await r).json()
    )
  );
  // Two openings at once say it once.
  expect(answers.map((a) => a.spoke).toSorted()).toEqual([false, true]);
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
