import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_DELETIONS } from "../memory/deletions";
import { recordMatterControl } from "../memory/matters/matter-controls";
import {
  appendMatterEvent,
  projectMatterLog,
} from "../memory/matters/matter-events";
import { appendMatter, readMatters } from "../memory/matters/matter-store";
import type { MatterNow } from "../records/matter-event";
import type { Matter } from "../records/matter-version";
import {
  expiredWatchesOf,
  lookForMatterWaits,
  matchesOf,
  readMatterWakes,
  recordWaitMatches,
  seenKeyOf,
  waitingOf,
} from "./matter-waits";

// The one watch loop (#2443, C2): made-up chats, messages, and amounts.

const SINCE = "2026-11-28T10:00:00.000Z";

const matter = (
  id: string,
  events: NonNullable<Matter["wait"]>["events"],
  ends = false,
  over: Partial<Matter> = {}
) =>
  ({
    id,
    state: "open",
    wait: { ends, events, expects: "a fact", since: SINCE },
    ...over,
  }) as unknown as Matter;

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
  const waiting = waitingOf([
    matter("matter_000000000001", [{ chat: "chat-locksmith", from_me: false }]),
  ]);
  const found = matchesOf(waiting, [
    message("chat-locksmith", "2026-11-28T09:00:00.000Z"),
    message("chat-other", "2026-11-28T11:00:00.000Z"),
    message("chat-locksmith", "2026-11-28T12:00:00.000Z", "r1"),
    message("chat-locksmith", "2026-11-28T13:00:00.000Z", "r2"),
  ]);
  expect(found.get("matter_000000000001")?.sourceRef).toBe("msg:whatsapp|r1");
});

test("a matter watch omitting `from_me` stays incoming-only so his own follow-up never closes it", () => {
  const waiting = waitingOf([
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
    ]).get("matter_000000000099")?.sourceRef
  ).toBe("msg:whatsapp|reply1");
});

test("silence matches nothing; a payment by its amount settles one matter only, and never one already claimed", () => {
  const waiting = waitingOf([
    matter("matter_000000000002", DEPOSIT, true),
    matter("matter_000000000003", DEPOSIT, true),
  ]);
  expect(matchesOf(waiting, []).size).toBe(0);
  const one = matchesOf(waiting, [payment(250, "p1"), payment(80, "p2")]);
  expect([...one.keys()]).toEqual(["matter_000000000002"]);
  const two = matchesOf(waiting, [payment(250, "p1"), payment(250, "p3")]);
  expect(two.get("matter_000000000003")?.sourceRef).toBe("payments:p3");
  const claimed = matchesOf(
    waiting,
    [payment(250, "p1")],
    new Set(["payments:p1"])
  );
  expect(claimed.size).toBe(0);
});

test("one message answers every matter waiting on its chat; a closed matter waits for nothing", () => {
  const waiting = waitingOf([
    matter("matter_000000000004", [{ chat: "chat-locksmith", from_me: false }]),
    matter("matter_000000000005", [{ chat: "chat-locksmith", from_me: false }]),
    {
      ...matter("matter_000000000006", [
        { chat: "chat-locksmith", from_me: false },
      ]),
      state: "done" as const,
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
  const waiting = waitingOf([matter("matter_000000000007", DEPOSIT, true)]);
  const dateOnly = (day: string) => ({
    ...payment(250, `d-${day}`),
    source: { at: `${day}T00:00:00.000Z`, sourceRef: `payments:d-${day}` },
    when: { day },
  });
  expect(matchesOf(waiting, [dateOnly("2026-11-27")]).size).toBe(0);
  expect(
    matchesOf(waiting, [dateOnly("2026-11-28")]).get("matter_000000000007")
      ?.sourceRef
  ).toBe("payments:d-2026-11-28");
});

test("a watch that does not end its matter never matches the same payment twice, yet still hears an earlier one booked late", () => {
  const waiting = waitingOf([matter("matter_000000000008", DEPOSIT)]);
  const late = {
    ...payment(250, "p0"),
    source: { at: "2026-11-28T11:00:00.000Z", sourceRef: "payments:p0" },
  };
  const first = matchesOf(waiting, [payment(250, "p1")]);
  expect(first.get("matter_000000000008")?.sourceRef).toBe("payments:p1");
  const seen = new Set([seenKeyOf("matter_000000000008", "payments:p1")]);
  expect(matchesOf(waiting, [payment(250, "p1")], new Set(), seen).size).toBe(
    0
  );
  expect(
    matchesOf(waiting, [payment(250, "p1"), late], new Set(), seen).get(
      "matter_000000000008"
    )?.sourceRef
  ).toBe("payments:p0");
});

test("a match on a matter he moved since it was read is dropped and stays unseen; else it makes the matter due, emits a facts-only wake, and is seen", () => {
  const waited: Matter = {
    areas: [],
    at: SINCE,
    deadline: null,
    delivery: "offer",
    evidence: "strong",
    feedback: null,
    goal: "Hear back from the locksmith",
    id: "matter_000000000010",
    impact: "medium",
    materialChange: "none",
    matterKey: "locksmith",
    nextLook: null,
    notifiedAt: null,
    notifiedDeadline: null,
    notifiedVersions: null,
    people: [],
    policyHash: "0000000000000000",
    projects: [],
    rev: 1,
    schemaVersion: 1,
    snoozedUntil: null,
    sources: [
      {
        at: SINCE,
        channel: "whatsapp",
        quote: "I'll send the locksmith",
        sourceRef: "msg:whatsapp|w0",
      },
    ],
    state: "open",
    steps: [{ kind: "waiting_on_someone", ref: "msg:whatsapp|w0" }],
    title: "Locksmith",
    unknowns: [],
    wait: {
      events: [{ chat: "chat-locksmith", from_me: false }],
      expects: "a fact",
      since: SINCE,
    },
  };
  const now = new Date("2026-11-28T13:00:00.000Z");
  const run = (isMoved: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), "matter-waits-"));
    const legacyFile = join(dir, "a.jsonl");
    const logFile = join(dir, "log.jsonl");
    appendMatter(waited, legacyFile);
    if (isMoved) {
      recordMatterControl(
        waited.id,
        { kind: "dismiss" },
        { file: legacyFile, now }
      );
    }
    const waiting = waitingOf([waited]);
    const matched = matchesOf(waiting, [
      message(
        "chat-locksmith",
        "2026-11-28T12:00:00.000Z",
        "r1",
        "secret words"
      ),
    ]);
    const seen: Record<string, string> = {};
    const res = recordWaitMatches(matched, waiting, seen, now, {
      legacyFile,
      logFile,
    });
    const [live] = readMatters(NO_DELETIONS, undefined, legacyFile);
    return {
      isStale: res.isStale,
      seen: Object.keys(seen),
      state: live?.state,
      wakes: res.wakes,
    };
  };
  expect(run(true)).toEqual({
    isStale: true,
    seen: [],
    state: "dismissed",
    wakes: [],
  });
  const fresh = run(false);
  expect(fresh.isStale).toBe(false);
  expect(fresh.seen).toEqual([seenKeyOf(waited.id, "msg:whatsapp|r1")]);
  expect(fresh.state).toBe("open");
  expect(fresh.wakes).toEqual([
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
  expect(JSON.stringify(fresh.wakes)).not.toContain("secret words");
});

// Regression case: one-watch-narrow-code-close
test("one-watch-narrow-code-close: narrow ends:true watch closes by code with raw ref in log and legacy store; broad filter only emits matter.woke", () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-waits-code-close-"));
  const logFile = join(dir, "matter-log.jsonl");
  const legacyFile = join(dir, "matter-versions.jsonl");
  const narrowId = "matter_00000000c201";
  const broadId = "matter_00000000c202";
  const now = new Date("2026-11-29T10:00:00.000Z");

  // Open narrow-watch matter in both log and legacy (shadow mode).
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
  appendMatter(
    {
      areas: [],
      at: SINCE,
      deadline: null,
      delivery: "offer",
      evidence: "strong",
      feedback: null,
      goal: "Deposit of 250 EUR is paid",
      id: narrowId,
      impact: "medium",
      materialChange: "none",
      matterKey: "deposit-250",
      nextLook: null,
      notifiedAt: null,
      notifiedDeadline: null,
      notifiedVersions: null,
      people: [],
      policyHash: "0000000000000000",
      projects: [],
      rev: 1,
      schemaVersion: 1,
      snoozedUntil: null,
      sources: [
        { at: SINCE, channel: "whatsapp", sourceRef: "msg:whatsapp|ask1" },
      ],
      state: "open",
      steps: [{ kind: "to_do", ref: "msg:whatsapp|ask1" }],
      title: "Deposit",
      unknowns: [],
      wait: {
        ends: true,
        events: DEPOSIT,
        expects: "250 EUR deposit booked",
        since: SINCE,
      },
    },
    legacyFile
  );

  // Broad legacy watch with ends:true (no text_matches!) must NOT close by code.
  const broadLegacy: Matter = {
    areas: [],
    at: SINCE,
    deadline: null,
    delivery: "offer",
    evidence: "strong",
    feedback: null,
    goal: "Hear from locksmith",
    id: broadId,
    impact: "medium",
    materialChange: "none",
    matterKey: "locksmith-broad",
    nextLook: null,
    notifiedAt: null,
    notifiedDeadline: null,
    notifiedVersions: null,
    people: [],
    policyHash: "0000000000000000",
    projects: [],
    rev: 1,
    schemaVersion: 1,
    snoozedUntil: null,
    sources: [
      { at: SINCE, channel: "whatsapp", sourceRef: "msg:whatsapp|ask2" },
    ],
    state: "open",
    steps: [{ kind: "waiting_on_someone", ref: "msg:whatsapp|ask2" }],
    title: "Locksmith broad",
    unknowns: [],
    wait: {
      ends: true,
      events: [{ chat: "chat-locksmith", from_me: false }],
      expects: "any reply",
      since: SINCE,
    },
  };
  appendMatter(broadLegacy, legacyFile);

  const logMatters = projectMatterLog(NO_DELETIONS, undefined, logFile).matters;
  const legacyMatters = readMatters(NO_DELETIONS, undefined, legacyFile);
  const waiting = waitingOf([...legacyMatters, ...logMatters]);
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
  const res = recordWaitMatches(matched, waiting, seen, now, {
    legacyFile,
    logFile,
  });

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
  const closedLegacy = readMatters(NO_DELETIONS, undefined, legacyFile).find(
    (m) => m.id === narrowId
  );
  expect(closedLegacy?.state).toBe("done");
  expect(closedLegacy?.closingRefs).toEqual(["payments:p-deposit"]);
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
  const waiting = waitingOf([heldLog, openLog]);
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
  const legacyFile = join(dir, "matter-versions.jsonl");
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
    legacyFile,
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
    legacyFile,
    logFile,
    sources: [],
  });
  expect(second.wakes).toEqual([]);
});
