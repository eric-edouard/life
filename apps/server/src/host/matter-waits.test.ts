import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordAttentionControl } from "../memory/attention-controls";
import {
  appendAttentionMatter,
  readAttentionMatters,
} from "../memory/attention-store";
import { NO_DELETIONS } from "../memory/deletions";
import type { AttentionMatter } from "../records/attention";
import {
  matchesOf,
  recordWaitMatches,
  seenKeyOf,
  waitingOf,
} from "./matter-waits";

// The code that runs matters' waits (plan step 3): made-up chats and amounts.

const SINCE = "2026-11-28T10:00:00.000Z";

const matter = (
  id: string,
  events: NonNullable<AttentionMatter["wait"]>["events"],
  ends = false
) =>
  ({
    id,
    state: "open",
    wait: { ends, events, expects: "a fact", since: SINCE },
  }) as unknown as AttentionMatter;

const message = (chat: string, at: string, id = `${chat}-${at}`) => ({
  matchable: { channel: "whatsapp", chat, fromMe: false, text: "on my way" },
  source: { at, channel: "whatsapp", sourceRef: `msg:whatsapp|${id}` },
});

const payment = (eur: number, id: string) => ({
  matchable: {
    channel: "payments",
    isNamedOnly: true,
    quantities: { eur_out: eur },
  },
  source: { at: "2026-11-29T08:00:00.000Z", sourceRef: `payments:${id}` },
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

test("a matter's wait matches the first event from its chat at or after its since, never an earlier one or another chat", () => {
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

test("a matter wait omitting `from_me` stays incoming-only so his own follow-up never closes it", () => {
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
      state: "done",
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

test("a payment booked without an instant matches a wait begun the same day, by day; never one begun after it", () => {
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

test("a wait that does not end its matter never matches the same payment twice, yet still hears an earlier one booked late", () => {
  const waiting = waitingOf([matter("matter_000000000008", DEPOSIT)]);
  const late = {
    ...payment(250, "p0"),
    source: { at: "2026-11-28T11:00:00.000Z", sourceRef: "payments:p0" },
  };
  const first = matchesOf(waiting, [payment(250, "p1")]);
  expect(first.get("matter_000000000008")?.sourceRef).toBe("payments:p1");
  const seen = new Set([seenKeyOf("matter_000000000008", "payments:p1")]);
  // The next beat reads the payments again, now with one imported late.
  expect(matchesOf(waiting, [payment(250, "p1")], new Set(), seen).size).toBe(
    0
  );
  expect(
    matchesOf(waiting, [payment(250, "p1"), late], new Set(), seen).get(
      "matter_000000000008"
    )?.sourceRef
  ).toBe("payments:p0");
});

test("a match on a matter he moved since it was read is dropped and stays unseen; else it ends the matter and is seen", () => {
  const waited: AttentionMatter = {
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
    nextCheck: null,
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
      ends: true,
      events: [{ chat: "chat-locksmith", from_me: false }],
      expects: "a fact",
      since: SINCE,
    },
  };
  const now = new Date("2026-11-28T13:00:00.000Z");
  const run = (isMoved: boolean) => {
    const file = join(mkdtempSync(join(tmpdir(), "matter-waits-")), "a.jsonl");
    appendAttentionMatter(waited, file);
    if (isMoved) {
      recordAttentionControl(waited.id, { kind: "dismiss" }, { file, now });
    }
    const waiting = waitingOf([waited]);
    const matched = matchesOf(waiting, [
      message("chat-locksmith", "2026-11-28T12:00:00.000Z", "r1"),
    ]);
    const seen: Record<string, string> = {};
    const isStale = recordWaitMatches(matched, waiting, seen, now, file);
    const [live] = readAttentionMatters(NO_DELETIONS, undefined, file);
    return { isStale, seen: Object.keys(seen), state: live?.state };
  };
  expect(run(true)).toEqual({ isStale: true, seen: [], state: "dismissed" });
  const fresh = run(false);
  expect(fresh.isStale).toBe(false);
  expect(fresh.seen).toEqual([seenKeyOf(waited.id, "msg:whatsapp|r1")]);
  expect(fresh.state).not.toBe("open");
});
