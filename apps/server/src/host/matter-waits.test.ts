import { expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_DELETIONS } from "../memory/deletions";
import {
  appendMatterEvent,
  projectMatterLog,
} from "../memory/matters/matter-events";
import type { MatterNow, MatterWatch } from "../records/matter-event";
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
) =>
  ({
    control: "life",
    id,
    lifecycle: "open",
    watch: { ends, expects: "a fact", since: SINCE, triggers },
    ...over,
  }) as unknown as MatterNow;

const message = (
  chat: string,
  at: string,
  id = `${chat}-${at}`,
  text = "on my way"
) => ({
  matchable: { channel: "whatsapp", chat, fromMe: false, text },
  source: { at, channel: "whatsapp", sourceRef: `msg:whatsapp|${id}` },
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
    sourceRef: `payments:${id}`,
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
  expect(found.get("matter_000000000001")?.[0]?.sourceRef).toBe(
    "msg:whatsapp|r1"
  );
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
      sourceRef: "msg:whatsapp|own1",
    },
  };
  expect(matchesOf(waiting, [own]).size).toBe(0);
  expect(
    matchesOf(waiting, [
      own,
      message("chat-locksmith", "2026-11-28T12:05:00.000Z", "reply1"),
    ]).get("matter_000000000099")?.[0]?.sourceRef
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
  expect(two.get("matter_000000000003")?.[0]?.sourceRef).toBe("payments:p3");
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
    source: { at: `${day}T00:00:00.000Z`, sourceRef: `payments:d-${day}` },
    when: { day },
  });
  expect(matchesOf(waiting, [dateOnly("2026-11-27")]).size).toBe(0);
  expect(
    matchesOf(waiting, [dateOnly("2026-11-28")]).get("matter_000000000007")?.[0]
      ?.sourceRef
  ).toBe("payments:d-2026-11-28");
});

test("a watch that does not end its matter never matches the same payment twice, yet still hears an earlier one booked late", () => {
  const waiting = openWatchesOf([matter("matter_000000000008", DEPOSIT)]);
  const late = {
    ...payment(250, "p0"),
    source: { at: "2026-11-28T11:00:00.000Z", sourceRef: "payments:p0" },
  };
  const first = matchesOf(waiting, [payment(250, "p1")]);
  expect(first.get("matter_000000000008")?.[0]?.sourceRef).toBe("payments:p1");
  const seen = new Set([seenKeyOf("matter_000000000008", "payments:p1")]);
  expect(matchesOf(waiting, [payment(250, "p1")], new Set(), seen).size).toBe(
    0
  );
  expect(
    matchesOf(waiting, [payment(250, "p1"), late], new Set(), seen).get(
      "matter_000000000008"
    )?.[0]?.sourceRef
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

  const logMatters = projectMatterLog(NO_DELETIONS, undefined, logFile).matters;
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

  const closedLog = projectMatterLog(
    NO_DELETIONS,
    undefined,
    logFile
  ).matters.find((m) => m.id === narrowId);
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
  const write = (e: Record<string, unknown>) =>
    expect(
      appendMatterEvent(
        { at: SINCE, matterId: id, ...e } as Parameters<
          typeof appendMatterEvent
        >[0],
        { file: logFile }
      ).refused
    ).toBeUndefined();
  write({
    by: "owner",
    goal: "Deposit of 250 EUR is paid",
    kind: "opened",
    origin: "ask",
    people: [],
    primary: { at: SINCE, ref: "msg:whatsapp|ask2" },
    projects: [],
  });
  write({ by: "owner", ending: "done", kind: "closed", refs: [] });
  write({ by: "owner", kind: "reopened", refs: [] });
  write({
    by: "code",
    kind: "watch",
    watch: { ends: true, expects: "250 EUR deposit booked", triggers: DEPOSIT },
  });
  const read = () =>
    projectMatterLog(NO_DELETIONS, undefined, logFile).matters[0];
  const waiting = openWatchesOf([read() as MatterNow]);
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
test("ownerHoldsSince / control:owner blocks non-ending watch matches and until-expiry wakes", () => {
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
  const indexFile = join(dir, "matter-index.sqlite");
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
