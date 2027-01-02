import {
  afterEach,
  describe,
  expect,
  test as it,
  setSystemTime,
  spyOn,
} from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DAY } from "../../core/clock";
import { readJson } from "../../core/files";
import { pushIdOf } from "../../core/push-id";
import { SEEN_FOR } from "../../events/event-channels";
import type { ListenedSource } from "../../events/events";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import {
  ExactAlertSpec,
  INSTRUCTIONS,
  InstructionRequest,
  standingInstructionsFor,
} from "../../memory/matters/instructions";
import type { People } from "../../memory/people/read-people";
import { parseOwnerText } from "../../records/owner-text";
import { Person } from "../../records/people-file";
import type { SourceEvent } from "../../records/source";
import { runExactAlertsJob, WATCH_JOBS } from "../watcher/watch-jobs";
import type { ExactAlertPush } from "./exact-alerts";
import {
  pollExactAlerts,
  readExactAlertById,
  readExactAlerts,
} from "./exact-alerts";

const ALERT_ID_RE = /^alrt_[0-9a-f]{12}$/u;
const BURST_COUNT = 3;
const TOTAL_STORED_ALERTS = 4;

const testPeople = (): People => ({
  ambiguousCards: [],
  candidatesFor: () => [],
  canon: (ref: string) => ref,
  contacts: [],
  corrections: [],
  holdersOf: () => [],
  inferred: [],
  isGuess: () => false,
  isKnownToHim: (ref: string) => ref === "person:kestrel",
  isKnownWriter: () => false,
  isOrganization: () => false,
  nameOf: (ref: string) => (ref === "person:kestrel" ? "Kestrel" : ref),
  names: new Map([["person:kestrel", "Kestrel"]]),
  outsideDirectory: [],
  ownerOfCard: () => undefined,
  partyOf: (ref: string) => ({ kind: "person", name: ref, ref }),
  pictureChoicesOf: () => [],
  readingNow: () => null,
  refOf: (who: string) =>
    who === "kestrel@example.test" || who === "person:kestrel"
      ? "person:kestrel"
      : who,
  relationOf: () => null,
  resolve: (who: string) =>
    who === "kestrel@example.test" || who === "person:kestrel"
      ? "person:kestrel"
      : null,
  truth: {
    areas: [],
    chats: [],
    me: parseOwnerText(""),
    organizations: [],
    people: [Person.parse({ id: "kestrel", name: "Kestrel" })],
    projects: [],
  },
});

const fakeSource = (events: readonly SourceEvent[]): ListenedSource => ({
  incoming: (from) => ({
    end: events.length,
    rows:
      from === undefined
        ? []
        : events
            .slice(from)
            .map((e, i) => ({ at: e.at, id: e.id, row: from + i })),
  }),
  kind: "chat",
  label: "WhatsApp",
  name: "whatsapp",
  read: (since: Date, before?: Date) =>
    events.filter(
      (e) =>
        Date.parse(e.at) >= since.getTime() &&
        (before === undefined || Date.parse(e.at) < before.getTime())
    ),
  onMap: false,
  silentAfter: 3600,
});

const msg = (
  id: string,
  at: string,
  text: string,
  sender = "kestrel@example.test"
): SourceEvent => ({
  at,
  chat: "100@s.whatsapp.net",
  chatName: "Kestrel",
  fromMe: false,
  id,
  sender,
  source: "whatsapp",
  text,
});

const burstEvents = (): SourceEvent[] => [
  msg("m_before", "2026-12-10T09:59:00.000Z", "Old package notice"),
  msg("m_1", "2026-12-10T10:01:00.000Z", "Delivery arriving now"),
  msg("m_2", "2026-12-10T10:01:05.000Z", "Second package at lobby"),
  msg("m_3", "2026-12-10T10:01:10.000Z", "Third delivery signed"),
  msg("m_noise", "2026-12-10T10:01:12.000Z", "How is your day?"),
];

const appendSensitiveKestrel = (): void => {
  setSystemTime(new Date("2026-12-10T10:04:00.000Z"));
  appendOwnerInstruction({
    effect: "sensitive",
    said: "Keep Kestrel private",
    scope: "person:kestrel",
    text: "Keep Kestrel private",
  });
};

const revokeDeliveryRule = (ruleId: string): void => {
  setSystemTime(new Date("2026-12-10T10:07:00.000Z"));
  appendOwnerInstruction({
    replaces: ruleId,
    said: "Stop alerting me about Kestrel deliveries",
    scope: "person:kestrel",
    text: "Stopped delivery alerts",
    until: "now",
  });
};

const seedDeliveryRule = () => {
  setSystemTime(new Date("2026-12-10T10:00:00.000Z"));
  return appendOwnerInstruction({
    alert: {
      delivery: "push",
      filter: { person: "person:kestrel", text_matches: "delivery|package" },
    },
    effect: "alert",
    said: "Ping me whenever Kestrel mentions a delivery or package",
    scope: "person:kestrel",
    text: "Alert immediately when Kestrel mentions delivery or package",
  });
};

describe("exact local alerts & personal guide", () => {
  afterEach(async () => {
    await rm(INSTRUCTIONS, { force: true });
    setSystemTime();
  });

  it("refuses unsupported sources like gmail spam with clear disclosure", () => {
    expect(
      ExactAlertSpec.safeParse({
        filter: { channels: ["gmail_spam"], text_matches: "invoice" },
      }).success
    ).toBe(false);
    expect(
      InstructionRequest.safeParse({
        alert: { filter: { channels: ["whatsapp"], text_matches: "gate" } },
        said: "Alert me on gate codes",
        scope: "all",
        text: "Alert me on gate codes",
      }).success
    ).toBe(false);
    expect(
      InstructionRequest.safeParse({
        alert: { filter: { meaning: "the gate code changed" } },
        effect: "alert",
        said: "Alert me on gate codes",
        scope: "all",
        text: "Alert me on gate codes",
      }).error?.issues[0]?.path
    ).toEqual(["alert", "filter"]);
  });

  it("preserves 3-alert bursts with ID-only pushes and zero duplicates on replay", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-exact-alerts-"));
    const storePath = join(dir, "exact-alerts.json");
    try {
      const rule = seedDeliveryRule();
      const guide = standingInstructionsFor(
        { step: "main" },
        new Date("2026-12-10T10:01:00.000Z")
      );
      expect(guide.lines).toHaveLength(1);
      expect(guide.block).toContain("Alert me immediately");
      expect(guide.block).toContain(rule.id);

      const events = burstEvents();
      const pushes: ExactAlertPush[] = [];
      const first = await pollExactAlerts({
        now: new Date("2026-12-10T10:02:00.000Z"),
        people: testPeople(),
        push: (p) => {
          pushes.push(p);
        },
        sources: [fakeSource(events)],
        storePath,
      });

      expect(first.matched.map((a) => a.eventId)).toEqual([
        "m_1",
        "m_2",
        "m_3",
      ]);
      expect(pushes).toHaveLength(BURST_COUNT);
      for (const p of pushes) {
        expect(Object.keys(p).sort((a, b) => a.localeCompare(b))).toEqual([
          "alertId",
          "kind",
          "silent",
        ]);
        expect(p.alertId).toMatch(ALERT_ID_RE);
        expect(p.silent).toBe(false);
        expect(readExactAlertById(p.alertId, storePath)?.eventId).toBeDefined();
      }

      const replay = await pollExactAlerts({
        now: new Date("2026-12-10T10:03:00.000Z"),
        people: testPeople(),
        sources: [fakeSource(events)],
        storePath,
      });
      expect(replay.matched).toEqual([]);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("suppresses push on sensitive matches and stops matching after revocation", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-exact-alerts-sens-"));
    const storePath = join(dir, "exact-alerts.json");
    try {
      const rule = seedDeliveryRule();
      const events = burstEvents().slice(1, 1 + BURST_COUNT);
      const people = testPeople();
      await pollExactAlerts({
        now: new Date("2026-12-10T10:02:00.000Z"),
        people,
        sources: [fakeSource(events)],
        storePath,
      });

      appendSensitiveKestrel();
      events.push(
        msg("m_sens", "2026-12-10T10:05:00.000Z", "Private delivery code 9912")
      );
      const sensPushes: ExactAlertPush[] = [];
      const sensRes = await pollExactAlerts({
        now: new Date("2026-12-10T10:06:00.000Z"),
        people,
        push: (p) => {
          sensPushes.push(p);
        },
        sources: [fakeSource(events)],
        storePath,
      });
      expect(sensRes.matched).toHaveLength(1);
      expect(sensRes.matched[0]?.silent).toBe(true);
      expect(sensPushes).toEqual([]);
      expect(readExactAlerts(storePath)).toHaveLength(TOTAL_STORED_ALERTS);

      revokeDeliveryRule(rule.id);
      events.push(
        msg("m_after", "2026-12-10T10:08:00.000Z", "Fourth delivery arrived")
      );
      const afterRevoke = await pollExactAlerts({
        now: new Date("2026-12-10T10:09:00.000Z"),
        people,
        sources: [fakeSource(events)],
        storePath,
      });
      expect(afterRevoke.matched).toEqual([]);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("pushes an alert again at the next poll when the voice server did not take it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-exact-alerts-retry-"));
    const storePath = join(dir, "exact-alerts.json");
    try {
      seedDeliveryRule();
      const events = [
        msg("m_retry", "2026-12-10T10:01:00.000Z", "Delivery arriving now"),
      ];
      const tried: string[] = [];
      const poll = (
        at: string,
        isTaken: boolean
      ): ReturnType<typeof pollExactAlerts> =>
        pollExactAlerts({
          now: new Date(at),
          people: testPeople(),
          push: (p: ExactAlertPush): { delivered: boolean } => {
            tried.push(p.alertId);
            return { delivered: isTaken };
          },
          sources: [fakeSource(events)],
          storePath,
        });
      const first = await poll("2026-12-10T10:02:00.000Z", false);
      const alertId = first.matched[0]?.id ?? "";
      expect(tried).toStrictEqual([alertId]);
      // The cursor is past the message: only the store's unsent list can bring the push back.
      const second = await poll("2026-12-10T10:03:00.000Z", true);
      expect(second.matched).toStrictEqual([]);
      expect(tried).toStrictEqual([alertId, alertId]);
      await poll("2026-12-10T10:04:00.000Z", true);
      expect(tried).toStrictEqual([alertId, alertId]);
      expect(readExactAlerts(storePath)).toHaveLength(1);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("drops an unsent alert after a day: no longer news", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-exact-alerts-stale-"));
    const storePath = join(dir, "exact-alerts.json");
    try {
      seedDeliveryRule();
      const events = [
        msg("m_stale", "2026-12-10T10:01:00.000Z", "Delivery arriving now"),
      ];
      const tried: string[] = [];
      const poll = (at: string): ReturnType<typeof pollExactAlerts> =>
        pollExactAlerts({
          now: new Date(at),
          people: testPeople(),
          push: (p: ExactAlertPush): { delivered: boolean } => {
            tried.push(p.alertId);
            return { delivered: false };
          },
          sources: [fakeSource(events)],
          storePath,
        });
      await poll("2026-12-10T10:02:00.000Z");
      await poll("2026-12-11T10:02:00.000Z");
      expect(tried).toHaveLength(1);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("delivers ID-only phone pushes through the production watch-jobs entry point", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-exact-alerts-watch-"));
    const voiceServerPush = await import("../../phone-push/voice-server-push");
    const spy = spyOn(voiceServerPush, "notifyPhone").mockResolvedValue(true);
    try {
      expect(WATCH_JOBS.some((job) => job.name === "watch.exact-alerts")).toBe(
        true
      );
      seedDeliveryRule();
      const res = await runExactAlertsJob({
        now: new Date("2026-12-10T10:03:00.000Z"),
        people: testPeople(),
        sources: [
          fakeSource([
            msg(
              "m_watch_1",
              "2026-12-10T10:02:00.000Z",
              "Delivery at front lobby"
            ),
          ]),
        ],
        storePath: join(dir, "exact-alerts.json"),
      });
      const alertId = res.matched[0]?.id ?? "";
      expect(
        readExactAlertById(pushIdOf(alertId), join(dir, "exact-alerts.json"))
          ?.id
      ).toBe(alertId);
      expect(spy).toHaveBeenCalledWith({
        kind: "exactAlert.matched",
        level: "active",
        pushId: pushIdOf(alertId),
      });
    } finally {
      spy.mockRestore();
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("prunes store.seen entries older than SEEN_FOR on each poll while keeping recent ones", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-exact-alerts-prune-"));
    const storePath = join(dir, "exact-alerts.json");
    try {
      seedDeliveryRule();
      const pollAt = new Date("2026-12-10T10:05:00.000Z");
      const expiredAt = new Date(
        pollAt.getTime() - SEEN_FOR - DAY
      ).toISOString();
      const freshAt = new Date(pollAt.getTime() - DAY).toISOString();
      await writeFile(
        storePath,
        JSON.stringify({
          alerts: [],
          cursor: null,
          seen: {
            alrt_expired00001: expiredAt,
            alrt_fresh0000001: freshAt,
          },
          unsent: [],
        })
      );
      await pollExactAlerts({
        now: pollAt,
        people: testPeople(),
        sources: [fakeSource([])],
        storePath,
      });
      const stored = readJson<{ seen: Record<string, string> }>(storePath);
      expect(stored?.seen).toStrictEqual({
        alrt_fresh0000001: freshAt,
      });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
