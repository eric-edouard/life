import { describe, expect, test as it, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ListenedSource } from "../../events/events";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import * as matterDirect from "../../memory/matters/matter-direct";
import {
  readMatterById,
  readOpenMatters,
  readUnmergedMatters,
} from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import * as zoneStore from "../../memory/time/zone-store";
import { MatterWatch } from "../../records/matter-event";
import type { MatterNow } from "../../records/matter-event";
import {
  expiredWatchesOf,
  lookForMatterWaits,
  matchesOf,
  openWatchesOf,
  readMatterWakes,
  recordWaitMatches,
  seenKeyOf,
} from "./matter-waits";

// The one watch loop (#2443, C2): made-up chats, messages, and amounts.

const SINCE = "2026-11-28T10:00:00.000Z";

const matter = (
  id: string,
  triggers: MatterWatch["triggers"],
  ends = false,
  over: Partial<MatterNow> = {}
): MatterNow => ({
  control: "life",
  goal: "a goal",
  id,
  lastEventAt: SINCE,
  lifecycle: "open",
  origin: "ask",
  people: [],
  primary: { at: SINCE, ref: `msg:whatsapp|${id}` },
  projects: [],
  revision: 1,
  splitInto: [],
  steps: [],
  watch: { ends, expects: "a fact", since: SINCE, triggers },
  ...over,
});

const message = (
  chat: string,
  at: string,
  id = `${chat}-${at}`,
  text = "on my way"
) => ({
  matchable: { channel: "whatsapp", chat, fromMe: false, text },
  source: { at, channel: "whatsapp", ref: `msg:whatsapp|${id}` },
});

const payment = (eur: number, id: string) => ({
  matchable: {
    channel: "payments",
    isNamedOnly: true,
    quantities: { eur_out: eur },
  },
  source: {
    at: "2026-11-29T08:00:00.000Z",
    channel: "payments",
    ref: `payments:${id}`,
  },
});

const DEPOSIT = [
  {
    above: 249.995,
    below: 250.005,
    channels: ["payments"],
    from_me: false,
    quantity: "eur_out",
  },
];

test("a matter's watch matches the first event from its chat at or after its since, never an earlier one or another chat", () => {
  const waiting = openWatchesOf([
    matter("matter_000000000001", [{ chat: "chat-locksmith", from_me: false }]),
  ]);
  const found = matchesOf(waiting, [
    message("chat-locksmith", "2026-11-28T09:00:00.000Z"),
    message("chat-other", "2026-11-28T11:00:00.000Z"),
    message("chat-locksmith", "2026-11-28T12:00:00.000Z", "r1"),
    message("chat-locksmith", "2026-11-28T13:00:00.000Z", "r2"),
  ]);
  expect(found.get("matter_000000000001")?.[0]?.ref).toBe("msg:whatsapp|r1");
});

test("a matter watch omitting `from_me` stays incoming-only so his own follow-up never closes it", () => {
  const waiting = openWatchesOf([
    matter("matter_000000000099", [{ chat: "chat-locksmith" }], true),
  ]);
  const own = {
    matchable: {
      channel: "whatsapp",
      chat: "chat-locksmith",
      fromMe: true,
      text: "just checking in",
    },
    source: {
      at: "2026-11-28T12:00:00.000Z",
      channel: "whatsapp",
      ref: "msg:whatsapp|own1",
    },
  };
  expect(matchesOf(waiting, [own]).size).toBe(0);
  expect(
    matchesOf(waiting, [
      own,
      message("chat-locksmith", "2026-11-28T12:05:00.000Z", "reply1"),
    ]).get("matter_000000000099")?.[0]?.ref
  ).toBe("msg:whatsapp|reply1");
});

test("silence matches nothing; a payment by its amount settles one matter only, and never one already claimed", () => {
  const waiting = openWatchesOf([
    matter("matter_000000000002", DEPOSIT, true),
    matter("matter_000000000003", DEPOSIT, true),
  ]);
  expect(matchesOf(waiting, []).size).toBe(0);
  const one = matchesOf(waiting, [payment(250, "p1"), payment(80, "p2")]);
  expect([...one.keys()]).toEqual(["matter_000000000002"]);
  const two = matchesOf(waiting, [payment(250, "p1"), payment(250, "p3")]);
  expect(two.get("matter_000000000003")?.[0]?.ref).toBe("payments:p3");
  const claimed = matchesOf(
    waiting,
    [payment(250, "p1")],
    new Set(["payments:p1"])
  );
  expect(claimed.size).toBe(0);
});

test("one message answers every matter waiting on its chat; a closed matter waits for nothing", () => {
  const waiting = openWatchesOf([
    matter("matter_000000000004", [{ chat: "chat-locksmith", from_me: false }]),
    matter("matter_000000000005", [{ chat: "chat-locksmith", from_me: false }]),
    {
      ...matter("matter_000000000006", [
        { chat: "chat-locksmith", from_me: false },
      ]),
      lifecycle: "closed" as const,
    },
  ]);
  const found = matchesOf(waiting, [
    message("chat-locksmith", "2026-11-28T12:00:00.000Z", "r1"),
  ]);
  expect([...found.keys()]).toEqual([
    "matter_000000000004",
    "matter_000000000005",
  ]);
});

test("a payment booked without an instant matches a watch begun the same day, by day; never one begun after it", () => {
  const waiting = openWatchesOf([matter("matter_000000000007", DEPOSIT, true)]);
  const dateOnly = (day: string) => ({
    ...payment(250, `d-${day}`),
    source: { at: `${day}T00:00:00.000Z`, ref: `payments:d-${day}` },
    when: { day },
  });
  expect(matchesOf(waiting, [dateOnly("2026-11-27")]).size).toBe(0);
  expect(
    matchesOf(waiting, [dateOnly("2026-11-28")]).get("matter_000000000007")?.[0]
      ?.ref
  ).toBe("payments:d-2026-11-28");
});

test("a watch that does not end its matter never matches the same payment twice, yet still hears an earlier one booked late", () => {
  const waiting = openWatchesOf([matter("matter_000000000008", DEPOSIT)]);
  const late = {
    ...payment(250, "p0"),
    source: { at: "2026-11-28T11:00:00.000Z", ref: "payments:p0" },
  };
  const first = matchesOf(waiting, [payment(250, "p1")]);
  expect(first.get("matter_000000000008")?.[0]?.ref).toBe("payments:p1");
  const seen = new Set([seenKeyOf("matter_000000000008", "payments:p1")]);
  expect(matchesOf(waiting, [payment(250, "p1")], new Set(), seen).size).toBe(
    0
  );
  expect(
    matchesOf(waiting, [payment(250, "p1"), late], new Set(), seen).get(
      "matter_000000000008"
    )?.[0]?.ref
  ).toBe("payments:p0");
});

test("a match emits a facts-only wake, is seen, and writes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-waits-"));
  const logFile = join(dir, "matter-log.jsonl");
  const waited = matter("matter_000000000010", [
    { chat: "chat-locksmith", from_me: false },
  ]);
  const now = new Date("2026-11-28T13:00:00.000Z");
  const waiting = openWatchesOf([waited]);
  const matched = matchesOf(waiting, [
    message("chat-locksmith", "2026-11-28T12:00:00.000Z", "r1", "secret words"),
  ]);
  const seen: Record<string, string> = {};
  const res = recordWaitMatches(matched, waiting, seen, now, logFile);
  expect(Object.keys(seen)).toEqual([seenKeyOf(waited.id, "msg:whatsapp|r1")]);
  expect(existsSync(logFile)).toBe(false);
  expect(res.wakes).toEqual([
    {
      at: now.toISOString(),
      eventId: `${waited.id}:watch:msg:whatsapp|r1`,
      matter: waited.id,
      source: {
        at: "2026-11-28T12:00:00.000Z",
        channel: "whatsapp",
        sourceRef: "msg:whatsapp|r1",
      },
      why: "watch",
    },
  ]);
  expect(JSON.stringify(res.wakes)).not.toContain("secret words");
});

// Regression case: one-watch-narrow-code-close
test("one-watch-narrow-code-close: narrow ends:true watch closes by code with raw ref in the log; broad filter only emits matter.woke", () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-waits-code-close-"));
  const logFile = join(dir, "matter-log.jsonl");
  const narrowId = "matter_00000000c201";
  const broadId = "matter_00000000c202";
  const now = new Date("2026-11-29T10:00:00.000Z");

  // An open matter with a narrow watch.
  appendMatterEvent(
    {
      at: SINCE,
      by: "owner",
      goal: "Deposit of 250 EUR is paid",
      kind: "opened",
      matterId: narrowId,
      origin: "ask",
      people: [],
      primary: { at: SINCE, ref: "msg:whatsapp|ask1" },
      projects: [],
    },
    { file: logFile }
  );
  appendMatterEvent(
    {
      at: SINCE,
      by: "code",
      kind: "watch",
      matterId: narrowId,
      watch: {
        ends: true,
        expects: "250 EUR deposit booked",
        triggers: DEPOSIT,
      },
    },
    { file: logFile }
  );
  // A broad watch with ends:true (no text_matches!) must NOT close by code.
  const broad = matter(
    broadId,
    [{ chat: "chat-locksmith", from_me: false }],
    true
  );

  const logMatters = readUnmergedMatters(NO_DELETIONS, logFile);
  const waiting = openWatchesOf([...logMatters, broad]);
  expect(waiting.find((w) => w.id === narrowId)?.canCloseByCode).toBe(true);
  expect(waiting.find((w) => w.id === broadId)?.canCloseByCode).toBe(false);

  const matched = matchesOf(waiting, [
    payment(250, "p-deposit"),
    message(
      "chat-locksmith",
      "2026-11-29T09:00:00.000Z",
      "m-broad",
      "maybe Tuesday"
    ),
  ]);
  const seen: Record<string, string> = {};
  const res = recordWaitMatches(matched, waiting, seen, now, logFile);

  expect(res.closed).toEqual([narrowId]);
  expect(res.claimedPayments).toEqual(["payments:p-deposit"]);
  expect(res.wakes).toEqual([
    {
      at: now.toISOString(),
      eventId: `${broadId}:watch:msg:whatsapp|m-broad`,
      matter: broadId,
      source: {
        at: "2026-11-29T09:00:00.000Z",
        channel: "whatsapp",
        sourceRef: "msg:whatsapp|m-broad",
      },
      why: "watch",
    },
  ]);

  const closedLog = readMatterById(narrowId, NO_DELETIONS, logFile);
  expect(closedLog?.lifecycle).toBe("closed");
  expect(closedLog?.closed).toEqual({
    at: now.toISOString(),
    ending: "done",
    proof: "code",
    refs: [
      {
        at: "2026-11-29T08:00:00.000Z",
        channel: "payments",
        ref: "payments:p-deposit",
      },
    ],
  });
});

// Regression case payment-claim-reads-like-log: after his reopen, a matched payment wrote a close on the payment's own
// instant that every read of the log refused, and claimed the payment for a matter that stayed open.
test("payment-claim-reads-like-log: after his reopen, a matched payment neither closes the matter nor is claimed", () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-waits-reopened-"));
  const logFile = join(dir, "matter-log.jsonl");
  const id = "matter_00000000c203";
  expect(
    appendMatterEvent(
      {
        at: SINCE,
        by: "owner",
        goal: "Deposit of 250 EUR is paid",
        kind: "opened",
        matterId: id,
        origin: "ask",
        people: [],
        primary: { at: SINCE, ref: "msg:whatsapp|ask2" },
        projects: [],
      },
      { file: logFile }
    ).refused
  ).toBeUndefined();
  expect(
    appendMatterEvent(
      {
        at: SINCE,
        by: "owner",
        ending: "done",
        kind: "closed",
        matterId: id,
        refs: [],
      },
      { file: logFile }
    ).refused
  ).toBeUndefined();
  expect(
    appendMatterEvent(
      { at: SINCE, by: "owner", kind: "reopened", matterId: id, refs: [] },
      { file: logFile }
    ).refused
  ).toBeUndefined();
  expect(
    appendMatterEvent(
      {
        at: SINCE,
        by: "code",
        kind: "watch",
        matterId: id,
        watch: {
          ends: true,
          expects: "250 EUR deposit booked",
          triggers: DEPOSIT,
        },
      },
      { file: logFile }
    ).refused
  ).toBeUndefined();
  const read = () => readUnmergedMatters(NO_DELETIONS, logFile)[0];
  const current = read();
  if (!current) {
    throw new Error("expected reopened matter");
  }
  const waiting = openWatchesOf([current]);
  expect(waiting[0]?.canCloseByCode).toBe(true);
  const res = recordWaitMatches(
    matchesOf(waiting, [payment(250, "p-after-reopen")]),
    waiting,
    {},
    new Date("2026-11-29T10:00:00.000Z"),
    logFile
  );
  expect(res).toMatchObject({ claimedPayments: [], closed: [] });
  expect(read()?.lifecycle).toBe("open");
});

// Regression case: one-watch-owner-hold-until-hand-back (watch evaluator side)
test("heldSince / control:owner blocks non-ending watch matches and until-expiry wakes", () => {
  const until = "2026-11-28T12:00:00.000Z";
  const now = new Date("2026-11-28T13:00:00.000Z");
  const heldLog: MatterNow = {
    control: "owner",
    goal: "Owner handles locksmith",
    id: "matter_00000000c210",
    lastEventAt: SINCE,
    lifecycle: "open",
    origin: "ask",
    people: [],
    primary: { at: SINCE, ref: "msg:whatsapp|h1" },
    projects: [],
    revision: 1,
    splitInto: [],
    steps: [],
    watch: {
      ends: false,
      expects: "Locksmith reply",
      since: SINCE,
      triggers: [{ chat: "chat-locksmith", from_me: false }],
      until,
    },
  };
  const openLog: MatterNow = {
    ...heldLog,
    control: "life",
    id: "matter_00000000c211",
  };
  const waiting = openWatchesOf([heldLog, openLog]);
  const matched = matchesOf(waiting, [
    message("chat-locksmith", "2026-11-28T11:00:00.000Z", "m1"),
  ]);
  expect([...matched.keys()]).toEqual([openLog.id]);
  const expired = expiredWatchesOf(waiting, new Set(), new Set(), now);
  expect(expired.map((w) => w.matter)).toEqual([openLog.id]);
  expect(expired[0]).toEqual({
    at: now.toISOString(),
    eventId: `${openLog.id}:until:${until}`,
    matter: openLog.id,
    until,
    why: "until",
  });
});

test("lookForMatterWaits persists facts-only wakes for until expiry and reads them via readMatterWakes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-waits-loop-"));
  const logFile = join(dir, "matter-log.jsonl");
  const indexFile = join(dir, "matter-index.json");
  const cursorFile = join(dir, "matter-waits.json");
  const id = "matter_00000000c220";
  const until = "2026-11-28T12:00:00.000Z";
  appendMatterEvent(
    {
      at: SINCE,
      by: "owner",
      goal: "Follow up on parcel",
      kind: "opened",
      matterId: id,
      origin: "ask",
      people: [],
      primary: { at: SINCE, ref: "msg:whatsapp|p0" },
      projects: [],
    },
    { file: logFile }
  );
  appendMatterEvent(
    {
      at: SINCE,
      by: "code",
      kind: "watch",
      matterId: id,
      watch: {
        ends: false,
        expects: "Tracking number",
        triggers: [{ chat: "chat-parcel", from_me: false }],
        until,
      },
    },
    { file: logFile }
  );
  const now = new Date("2026-11-28T13:00:00.000Z");
  const first = await lookForMatterWaits(now, {
    channels: [],
    cursorFile,
    indexFile,
    logFile,
    sources: [],
  });
  expect(first.wakes).toEqual([
    {
      at: now.toISOString(),
      eventId: `${id}:until:${until}`,
      matter: id,
      until,
      why: "until",
    },
  ]);
  expect(readMatterWakes(cursorFile, now)).toEqual(first.wakes);
  // Second run sees the same expiry already handled and emits no duplicate.
  const second = await lookForMatterWaits(now, {
    channels: [],
    cursorFile,
    indexFile,
    logFile,
    sources: [],
  });
  expect(second.wakes).toEqual([]);
});

const SILENT_AFTER_SECS = 3600;

const seedWatchMatter = (
  logFile: string,
  info: {
    at: string;
    chat: string;
    effectiveAt?: string;
    id: string;
    watchAt?: string;
  }
): void => {
  appendMatterEvent(
    {
      at: info.at,
      by: "owner",
      goal: "Vendor confirmation",
      kind: "opened",
      matterId: info.id,
      origin: "ask",
      people: [],
      primary: { at: info.at, ref: `msg:whatsapp|${info.id}` },
      projects: [],
    },
    { file: logFile }
  );
  appendMatterEvent(
    {
      at: info.watchAt ?? info.at,
      by: "code",
      kind: "watch",
      matterId: info.id,
      watch: {
        ...(info.effectiveAt !== undefined && info.effectiveAt !== ""
          ? { effectiveAt: info.effectiveAt }
          : {}),
        ends: false,
        expects: "Reply",
        triggers: [{ chat: info.chat }],
      },
    },
    { file: logFile }
  );
};

const makeReplaySource = (state: {
  isDisconnected: boolean;
}): ListenedSource => {
  const events = [
    {
      at: "2026-11-28T10:05:00.000Z",
      chat: "chat-intervening",
      fromMe: false,
      id: "m_intervening",
      sender: "vendor@example.test",
      source: "whatsapp" as const,
      text: "Confirmed for Tuesday",
    },
    {
      at: "2026-11-28T10:10:00.000Z",
      chat: "chat-noise",
      fromMe: false,
      id: "m_noise",
      sender: "other@example.test",
      source: "whatsapp" as const,
      text: "Unrelated chatter",
    },
  ];
  return {
    incoming: (
      from?: number
    ): { end: number; rows: { at: string; id: string; row: number }[] } => ({
      end: events.length,
      rows:
        from === undefined
          ? []
          : events
              .slice(from)
              .map((e, i) => ({ at: e.at, id: e.id, row: from + i })),
    }),
    kind: "chat" as const,
    label: "WhatsApp",
    name: "whatsapp" as const,
    read: (since: Date): typeof events => {
      if (state.isDisconnected) {
        throw new Error("whatsapp disconnected");
      }
      return events.filter((e) => Date.parse(e.at) >= since.getTime());
    },
    onMap: false,
    silentAfter: SILENT_AFTER_SECS,
  };
};

const setupReplayRecoveryDirs = async (): Promise<{
  cursorFile: string;
  indexFile: string;
  logFile: string;
}> => {
  const dir = await mkdtemp(join(tmpdir(), "matter-waits-replay-disconnect-"));
  const paths = {
    cursorFile: join(dir, "matter-waits.json"),
    indexFile: join(dir, "matter-index.json"),
    logFile: join(dir, "matter-log.jsonl"),
  };
  seedWatchMatter(paths.logFile, {
    at: "2026-11-28T10:00:00.000Z",
    chat: "chat-other",
    id: "matter_00000000c230",
  });
  return paths;
};

it("a conversation whose end moved wakes its matter again, citing the same turn", () => {
  const waiting = openWatchesOf([
    matter("matter_00000000c240", [{ after: SINCE, channels: ["voice"] }]),
  ]);
  const ref = "job-1:0@2026-11-28T10:05:00.000Z";
  const look = (until: string, seen: Record<string, string>) => {
    const event = {
      matchable: {
        at: "2026-11-28T10:05:00.000Z",
        channel: "voice",
        isNamedOnly: true,
        until,
      },
      source: { at: until, channel: "voice", eventId: `${ref}..${until}`, ref },
    };
    const now = new Date("2026-11-28T11:00:00.000Z");
    const matched = matchesOf(
      waiting,
      [event],
      new Set(),
      new Set(Object.keys(seen))
    );
    return recordWaitMatches(matched, waiting, seen, now).wakes;
  };
  const seen: Record<string, string> = {};
  const first = look("2026-11-28T10:10:00.000Z", seen);
  expect(first.map((w) => w.source?.sourceRef)).toEqual([ref]);
  expect(look("2026-11-28T10:10:00.000Z", seen)).toEqual([]);
  const grown = look("2026-11-28T10:30:00.000Z", seen);
  expect(grown.map((w) => w.source?.sourceRef)).toEqual([ref]);
  // Its own id: the agent service queues an id once.
  expect(grown[0]?.eventId).not.toBe(first[0]?.eventId);
});

describe("matter-waits replay recovery", () => {
  it("recovers intervening reply after a disconnected source reconnects", async () => {
    const paths = await setupReplayRecoveryDirs();
    const state = { isDisconnected: false };
    const source = makeReplaySource(state);
    await lookForMatterWaits(new Date("2026-11-28T10:11:00.000Z"), {
      ...paths,
      channels: [],
      sources: [source],
    });
    seedWatchMatter(paths.logFile, {
      at: "2026-11-28T10:00:00.000Z",
      chat: "chat-intervening",
      effectiveAt: "2026-11-28T10:00:00.000Z",
      id: "matter_00000000c231",
      watchAt: "2026-11-28T10:10:00.000Z",
    });
    state.isDisconnected = true;
    const whileDown = await lookForMatterWaits(
      new Date("2026-11-28T10:12:00.000Z"),
      { ...paths, channels: [], sources: [source] }
    );
    state.isDisconnected = false;
    const recovered = await lookForMatterWaits(
      new Date("2026-11-28T10:13:00.000Z"),
      { ...paths, channels: [], sources: [source] }
    );
    expect([
      whileDown.wakes,
      recovered.wakes[0]?.matter,
      recovered.wakes[0]?.source?.sourceRef,
    ]).toStrictEqual([[], "matter_00000000c231", "msg:whatsapp|m_intervening"]);
  });
});

test("scheduled Matter watch advances watch.until on expiry while emitting matter.woke and keeping wake active", async () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-waits-sched-"));
  const logFile = join(dir, "matter-log.jsonl");
  const indexFile = join(dir, "matter-index.sqlite");
  const cursorFile = join(dir, "matter-waits.json");
  const id = "matter_00000000c240";
  const firstUntil = "2026-11-28T09:00:00.000Z";
  const schedule = {
    at: "2026-11-28T09:00",
    every: { n: 1, unit: "day" as const },
  };
  appendMatterEvent(
    {
      at: SINCE,
      by: "owner",
      goal: "Daily status check",
      kind: "opened",
      matterId: id,
      origin: "ask",
      people: [],
      primary: { at: SINCE, ref: "msg:whatsapp|s0" },
      projects: [],
    },
    { file: logFile }
  );
  appendMatterEvent(
    {
      at: SINCE,
      by: "code",
      kind: "watch",
      matterId: id,
      watch: {
        ends: false,
        expects: "Daily status check",
        schedule,
        triggers: [],
        until: firstUntil,
      },
    },
    { file: logFile }
  );

  // Older watch without `schedule` still parses cleanly
  const legacyParsed = MatterWatch.safeParse({
    ends: false,
    expects: "Legacy watch",
    triggers: [],
    until: firstUntil,
  });
  expect(legacyParsed.success).toBe(true);

  const fireAt = new Date("2026-11-28T09:01:00.000Z");
  const first = await lookForMatterWaits(fireAt, {
    channels: [],
    cursorFile,
    indexFile,
    logFile,
    sources: [],
  });
  expect(first.wakes).toHaveLength(1);
  expect(first.wakes[0]).toMatchObject({
    matter: id,
    until: firstUntil,
    why: "until",
  });

  // MatterWatch.until advanced to the next scheduled occurrence while preserving `schedule`
  const afterFire = readOpenMatters(NO_DELETIONS, logFile, indexFile).find(
    (m) => m.id === id
  );
  expect(afterFire?.watch?.schedule).toEqual(schedule);
  expect(afterFire?.watch?.until).toBeDefined();
  expect(Date.parse(afterFire?.watch?.until ?? "")).toBeGreaterThan(
    fireAt.getTime()
  );

  // Next tick keeps the emitted `until` wake in `readMatterWakes` even though watch.until advanced
  const second = await lookForMatterWaits(
    new Date("2026-11-28T09:02:00.000Z"),
    {
      channels: [],
      cursorFile,
      indexFile,
      logFile,
      sources: [],
    }
  );
  expect(second.wakes).toHaveLength(0);
  expect(
    readMatterWakes(cursorFile, new Date("2026-11-28T09:02:00.000Z"))
  ).toEqual(first.wakes);
});

test("scheduled Matter watch preserves explicit scheduleZone across owner zone changes and DST transitions", async () => {
  using _z = spyOn(zoneStore, "zoneNow").mockReturnValue("Europe/Paris");
  const dir = mkdtempSync(join(tmpdir(), "matter-waits-zone-"));
  const logFile = join(dir, "matter-log.jsonl");
  const indexFile = join(dir, "matter-index.sqlite");
  const cursorFile = join(dir, "matter-waits.json");

  // 1) Explicit Asia/Bangkok stays at 09:00+07:00 (02:00Z) even while owner is in Europe/Paris.
  const bkkId = "matter_00000000c241";
  const bkkFirst = "2026-11-28T02:00:00.000Z";
  const bkkSchedule = {
    at: "2026-11-28T09:00",
    every: { n: 1, unit: "day" as const },
  };
  appendMatterEvent(
    {
      at: "2026-11-27T02:00:00.000Z",
      by: "owner",
      goal: "Bangkok morning check",
      kind: "opened",
      matterId: bkkId,
      origin: "ask",
      people: [],
      primary: { at: "2026-11-27T02:00:00.000Z", ref: "msg:whatsapp|bkk0" },
      projects: [],
    },
    { file: logFile }
  );
  appendMatterEvent(
    {
      at: "2026-11-27T02:00:00.000Z",
      by: "code",
      kind: "watch",
      matterId: bkkId,
      watch: {
        ends: false,
        expects: "Bangkok morning check",
        schedule: bkkSchedule,
        scheduleZone: "Asia/Bangkok",
        triggers: [],
        until: bkkFirst,
      },
    },
    { file: logFile }
  );
  await lookForMatterWaits(new Date("2026-11-28T02:01:00.000Z"), {
    channels: [],
    cursorFile,
    indexFile,
    logFile,
    sources: [],
  });
  const bkkAfter = readOpenMatters(NO_DELETIONS, logFile, indexFile).find(
    (m) => m.id === bkkId
  );
  expect(bkkAfter?.watch?.scheduleZone).toBe("Asia/Bangkok");
  expect(bkkAfter?.watch?.until).toBe("2026-11-29T02:00:00Z");

  // 2) DST spring-forward in Europe/Paris: 2026-03-28 09:00 CET (08:00Z) -> 2026-03-29 09:00 CEST (07:00Z).
  const dstId = "matter_00000000c242";
  const dstFirst = "2026-03-28T08:00:00.000Z";
  const dstSchedule = {
    at: "2026-03-28T09:00",
    every: { n: 1, unit: "day" as const },
  };
  appendMatterEvent(
    {
      at: "2026-03-27T08:00:00.000Z",
      by: "owner",
      goal: "Paris DST check",
      kind: "opened",
      matterId: dstId,
      origin: "ask",
      people: [],
      primary: { at: "2026-03-27T08:00:00.000Z", ref: "msg:whatsapp|dst0" },
      projects: [],
    },
    { file: logFile }
  );
  appendMatterEvent(
    {
      at: "2026-03-27T08:00:00.000Z",
      by: "code",
      kind: "watch",
      matterId: dstId,
      watch: {
        ends: false,
        expects: "Paris DST check",
        schedule: dstSchedule,
        scheduleZone: "Europe/Paris",
        triggers: [],
        until: dstFirst,
      },
    },
    { file: logFile }
  );
  await lookForMatterWaits(new Date("2026-03-28T08:01:00.000Z"), {
    channels: [],
    cursorFile,
    indexFile,
    logFile,
    sources: [],
  });
  const dstAfter = readOpenMatters(NO_DELETIONS, logFile, indexFile).find(
    (m) => m.id === dstId
  );
  expect(dstAfter?.watch?.scheduleZone).toBe("Europe/Paris");
  expect(dstAfter?.watch?.until).toBe("2026-03-29T07:00:00Z");
});

test("refused schedule advancement retries on next tick without duplicating wakes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-waits-retry-"));
  const logFile = join(dir, "matter-log.jsonl");
  const indexFile = join(dir, "matter-index.sqlite");
  const cursorFile = join(dir, "matter-waits.json");
  const id = "matter_00000000c243";
  const firstUntil = "2026-11-28T09:00:00.000Z";
  const schedule = {
    at: "2026-11-28T09:00",
    every: { n: 1, unit: "day" as const },
  };
  appendMatterEvent(
    {
      at: SINCE,
      by: "owner",
      goal: "Retry check",
      kind: "opened",
      matterId: id,
      origin: "ask",
      people: [],
      primary: { at: SINCE, ref: "msg:whatsapp|r0" },
      projects: [],
    },
    { file: logFile }
  );
  appendMatterEvent(
    {
      at: SINCE,
      by: "code",
      kind: "watch",
      matterId: id,
      watch: {
        ends: false,
        expects: "Retry check",
        schedule,
        scheduleZone: "UTC",
        triggers: [],
        until: firstUntil,
      },
    },
    { file: logFile }
  );

  // First tick: transient `busy` refusal leaves watch.until unchanged while emitting the wake once.
  const orig = matterDirect.appendMatterEvent;
  let calls = 0;
  const spy = spyOn(matterDirect, "appendMatterEvent").mockImplementation(
    (input, opts) => {
      calls += 1;
      if (calls === 1) {
        return { refused: "busy" };
      }
      return orig(input, opts);
    }
  );
  try {
    const first = await lookForMatterWaits(
      new Date("2026-11-28T09:01:00.000Z"),
      {
        channels: [],
        cursorFile,
        indexFile,
        logFile,
        sources: [],
      }
    );
    expect(first.wakes).toHaveLength(1);
    const afterRefused = readOpenMatters(NO_DELETIONS, logFile, indexFile).find(
      (m) => m.id === id
    );
    expect(afterRefused?.watch?.until).toBe(firstUntil);

    // Second tick: retries appendMatterEvent, advances watch.until, and does not duplicate wakes.
    const second = await lookForMatterWaits(
      new Date("2026-11-28T09:02:00.000Z"),
      {
        channels: [],
        cursorFile,
        indexFile,
        logFile,
        sources: [],
      }
    );
    expect(calls).toBe(2);
    expect(second.wakes).toHaveLength(0);
    const afterRetry = readOpenMatters(NO_DELETIONS, logFile, indexFile).find(
      (m) => m.id === id
    );
    expect(afterRetry?.watch?.until).toBe("2026-11-29T09:00:00Z");
    expect(afterRetry?.watch?.firedUntil).toBe(firstUntil);
    expect(
      readMatterWakes(cursorFile, new Date("2026-11-28T09:02:00.000Z"))
    ).toEqual(first.wakes);
  } finally {
    spy.mockRestore();
  }
});
