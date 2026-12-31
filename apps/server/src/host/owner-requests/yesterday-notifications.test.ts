import { describe, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";

import type {
  Delivered,
  SubmittedRequestForOwner,
} from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS_VERSION } from "../../memory/owner-requests/submitted-request-events";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { OWNER_CHANGES, recordOwnerChange } from "../health/owner-changes";
import type { AtLevel, AtLevels } from "./yesterday-at-levels";
import type { YesterdayNotifications } from "./yesterday-notifications";
import { notificationOf, withLevels } from "./yesterday-notifications";

// Made-up cards on a made-up day, from their `delivered` lines alone.
const card = {
  deadline: "2026-12-31T09:00:00.000Z",
  id: "dec_000000000001",
  title: "Pick a time for the boat",
};
const DAY = {
  from: Date.parse("2026-12-21T00:00:00.000Z"),
  to: Date.parse("2026-12-22T00:00:00.000Z"),
};
const QUIET = "ins_000000000001";
const ALWAYS = "ins_000000000002";
const line = (
  at: string,
  over: Partial<Delivered> & Pick<Delivered, "verdict">
): Delivered => ({
  at,
  id: card.id,
  kind: "delivered",
  rules: ["good moment"],
  schemaVersion: 3,
  ...over,
});
const rowOf = (lines: Delivered[], pushedAt: string[] = []) =>
  notificationOf(card, lines, pushedAt.map(Date.parse), DAY);

describe("yesterday's notifications", () => {
  test("a delivery is pushed only when its push went out, silent otherwise", () => {
    const at = "2026-12-21T10:00:00.000Z";
    const delivered = [line(at, { verdict: "deliver" })];
    expect(rowOf(delivered, ["2026-12-21T10:00:02.000Z"])?.result).toBe(
      "pushed"
    );
    // A muted chat, or one he had already seen: the gate let it through and no push went.
    expect(rowOf(delivered)?.result).toBe("silent");
  });

  test("the instructions that held it and let it through are named, an older line names none", () => {
    const held = line("2026-12-21T09:00:00.000Z", {
      decidedBy: [QUIET],
      rules: ["quiet"],
      until: "2026-12-21T18:00:00.000Z",
      verdict: "hold",
    });
    expect(rowOf([held])).toMatchObject({ heldBy: [QUIET] });
    expect(
      rowOf([held, line("2026-12-21T18:00:05.000Z", { verdict: "deliver" })])
    ).toEqual({
      at: "2026-12-21T18:00:05.000Z",
      heldBy: [QUIET],
      heldUntil: "2026-12-21T18:00:00.000Z",
      id: card.id,
      result: "silent",
      title: card.title,
    });
    // An agent's own replacement: a hold over as it is written held nothing.
    const at = "2026-12-21T09:00:00.000Z";
    expect(
      rowOf([
        line(at, { rules: ["revision"], until: at, verdict: "hold" }),
        line("2026-12-21T09:00:05.000Z", { verdict: "deliver" }),
      ])
    ).not.toHaveProperty("heldUntil");
    expect(
      rowOf([
        line("2026-12-21T09:00:00.000Z", {
          decidedBy: [ALWAYS],
          rules: ["interrupt"],
          verdict: "deliver",
        }),
      ])?.letThroughBy
    ).toEqual([ALWAYS]);
    const { decidedBy: _, ...older } = held;
    expect(rowOf([older])).not.toHaveProperty("heldBy");
  });

  test("the phone's fixture: one let through, one he answered while held and one still held", () => {
    const hold = (until: string) =>
      line("2026-12-21T17:00:00.000Z", {
        decidedBy: [QUIET],
        rules: ["quiet"],
        until,
        verdict: "hold",
      });
    const pushed = line("2026-12-21T09:00:00.000Z", {
      decidedBy: [ALWAYS],
      rules: ["interrupt"],
      verdict: "deliver",
    });
    const everywhere = (result: AtLevel["result"]): AtLevels => ({
      asked: { result },
      high: { result },
      medium: { result },
    });
    const atLevels = [
      everywhere("pushed"),
      {
        asked: { isAbout: true, result: "silent" },
        high: { result: "silent" },
        medium: { result: "silent" },
      } satisfies AtLevels,
      undefined,
    ];
    const yesterday: YesterdayNotifications = {
      day: "2026-12-21",
      notifications: [
        rowOf([pushed], ["2026-12-21T09:00:01.000Z"]),
        notificationOf(
          { ...card, answer: { at: "2026-12-21T17:30:00.000Z" } },
          [hold("2026-12-21T18:00:00.000Z")],
          [],
          DAY
        ),
        rowOf([hold("2026-12-22T07:00:00.000Z")]),
      ].flatMap((n, k) =>
        n ? [{ ...n, ...(atLevels[k] && { atLevels: atLevels[k] }) }] : []
      ),
    };
    expect(yesterday.notifications.map((n) => n.result)).toEqual([
      "pushed",
      "silent",
      "held",
    ]);
    expectWire("read_settings_yesterday", yesterday);
  });

  test("only-what-i-ask: a card that only waited to be asked for is silent, never held until its deadline", () => {
    const waited = line("2026-12-21T09:00:00.000Z", {
      isHisAsk: false,
      rules: ["only what he asks"],
      until: card.deadline,
      verdict: "hold",
    });
    const row = { at: waited.at, id: card.id, title: card.title };
    expect(rowOf([waited])).toEqual({ ...row, result: "silent" });
    // Let through once he picked Life decides: no wait is named, only its push.
    const at = "2026-12-21T12:00:00.000Z";
    expect(rowOf([waited, line(at, { verdict: "deliver" })], [at])).toEqual({
      ...row,
      at,
      result: "pushed",
    });
  });

  test("held means a push may still come: its hold ended with nobody back at it, or not; silent once the deadline passed or he settled it", () => {
    const held = (until: string) => [
      line("2026-12-21T17:00:00.000Z", {
        rules: ["bad moment"],
        until,
        verdict: "hold",
      }),
      // What happened the day after is not yesterday's.
      line("2026-12-22T08:00:00.000Z", { verdict: "deliver" }),
    ];
    const ended = held("2026-12-21T18:00:00.000Z");
    expect(rowOf(held("2026-12-22T07:00:00.000Z"))?.result).toBe("held");
    expect(rowOf(ended)?.result).toBe("held");
    const over = (more: Partial<Parameters<typeof notificationOf>[0]>) =>
      notificationOf({ ...card, ...more }, ended, [], DAY)?.result;
    expect(over({ deadline: "2026-12-21T20:00:00.000Z" })).toBe("silent");
    expect(over({ deadline: "2026-12-20T20:00:00.000Z" })).toBeUndefined();
    expect(over({ answer: { at: "2026-12-21T17:30:00.000Z" } })).toBe("silent");
    // Settled the day after: at the day's end its push was still to come.
    expect(over({ answer: { at: "2026-12-22T09:00:00.000Z" } })).toBe("held");
  });

  test("a Face ID check he settled in place was never in the open requests", () => {
    const inline = [
      line("2026-12-21T17:00:00.000Z", {
        rules: ["face id inline"],
        until: "2026-12-21T17:05:00.000Z",
        verdict: "hold",
      }),
    ];
    const answer = { at: "2026-12-21T17:01:00.000Z" };
    expect(
      notificationOf({ ...card, answer }, inline, [], DAY)
    ).toBeUndefined();
    expect(rowOf(inline)?.result).toBe("held");
  });

  test("a message that went by itself never waited on him; one that did not is told", () => {
    const going = [
      line("2026-12-21T17:00:00.000Z", {
        rules: ["standing_send"],
        until: "2026-12-21T17:01:00.000Z",
        verdict: "hold",
      }),
    ];
    const answer = { at: "2026-12-21T17:00:10.000Z" };
    expect(notificationOf({ ...card, answer }, going, [], DAY)).toBeUndefined();
    expect(rowOf(going)?.result).toBe("held");
  });

  test("held the evening before and still waiting that morning counts; anything over before the day does not", () => {
    const evening = (until: string) =>
      line("2026-12-20T20:00:00.000Z", {
        decidedBy: [QUIET],
        rules: ["quiet"],
        until,
        verdict: "hold",
      });
    expect(
      rowOf([
        evening("2026-12-21T08:00:00.000Z"),
        line("2026-12-21T08:00:10.000Z", { verdict: "deliver" }),
      ])?.heldBy
    ).toEqual([QUIET]);
    expect(
      rowOf([line("2026-12-20T20:00:00.000Z", { verdict: "deliver" })])
    ).toBeUndefined();
  });

  test("a hold weeks long is held each day it lasts, until he settles the card", () => {
    const held = line("2026-12-02T09:00:00.000Z", {
      decidedBy: [QUIET],
      rules: ["quiet"],
      until: "2026-12-30T09:00:00.000Z",
      verdict: "hold",
    });
    expect(rowOf([held])).toMatchObject({ heldBy: [QUIET], result: "held" });
    const settledAt = (at: string) =>
      notificationOf({ ...card, withdrawn: { at } }, [held], [], DAY);
    expect(settledAt("2026-12-20T09:00:00.000Z")).toBeUndefined();
    expect(settledAt("2026-12-21T09:00:00.000Z")?.result).toBe("silent");
    // The payment watcher saw it paid: over too, though he never answered.
    const doneSeen = { at: "2026-12-21T12:00:00.000Z", state: "seen" };
    expect(notificationOf({ ...card, doneSeen }, [held], [], DAY)?.result).toBe(
      "silent"
    );
  });

  test("a card sent back, his typed card and his own edit are not notifications", () => {
    const at = "2026-12-21T10:00:00.000Z";
    expect(
      rowOf([line(at, { note: "Say where", verdict: "send_back" })])
    ).toBeUndefined();
    expect(
      rowOf([line(at, { rules: undefined, silent: true, verdict: "deliver" })])
    ).toBeUndefined();
    expect(
      rowOf([
        line(at, { rules: ["hand edit"], silent: true, verdict: "deliver" }),
      ])
    ).toBeUndefined();
  });

  // Case yesterday-levels-under-another-margin.
  test("a card asked before his deadline margin changed claims no level; one asked after does", () => {
    const levelsOf = (askedAt: string) => {
      const at = "2026-12-21T10:00:00.000Z";
      const own = [line(at, { rules: ["urgent"], verdict: "deliver" })];
      const row = notificationOf(card, own, [Date.parse(at)], DAY);
      if (!row) {
        throw new Error("no row");
      }
      const asked: SubmittedRequestForOwner = {
        ...card,
        asker: "agent_service",
        at: askedAt,
        context: "The boat",
        kind: "asked",
        links: [],
        onSilence: "wait",
        options: [{ id: "early", label: "Early" }],
        push: "now",
        question: "When?",
        schemaVersion: OWNER_REQUESTS_VERSION,
        state: "open",
      };
      return withLevels([{ card: asked, own, row }], DAY, {
        resolve: () => null,
      })[0]?.atLevels;
    };
    const before = "2026-12-21T07:00:00.000Z";
    try {
      expect(levelsOf(before)).toBeDefined();
      setSystemTime(new Date("2026-12-21T08:00:00.000Z"));
      recordOwnerChange({
        act: "setting",
        allowedBy: "tap",
        from: "tap",
        ref: "preferences.cardDeadlineMarginHours",
        what: "preferences.cardDeadlineMarginHours set to 3 (was 1)",
      });
      expect(levelsOf(before)).toBeUndefined();
      expect(levelsOf("2026-12-21T09:00:00.000Z")).toBeDefined();
    } finally {
      setSystemTime();
      rmSync(OWNER_CHANGES, { force: true });
    }
  });
});
