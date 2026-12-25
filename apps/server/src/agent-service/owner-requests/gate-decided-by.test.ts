import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, DAY, HOUR, iso } from "../../core/clock";
import { log } from "../../core/log";
import { readPreferences, setSettings } from "../../core/settings";
import { readYesterdayNotifications } from "../../host/owner-requests/yesterday-notifications";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import type { CodeEffect } from "../../memory/matters/instructions";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import type { GateFacts } from "../../memory/owner-requests/gate-verdict";
import {
  effectsOf,
  gateVerdictOf,
} from "../../memory/owner-requests/gate-verdict";
import { recordDelivered } from "../../memory/owner-requests/owner-request-delivery";
import { readDeliveredLinesSince } from "../../memory/owner-requests/owner-request-store";
import {
  Delivered,
  OWNER_REQUESTS,
} from "../../memory/owner-requests/submitted-request-events";
import { CARD_FOLD } from "../../memory/owner-requests/submitted-request-state";
import * as requests from "../../memory/owner-requests/submitted-requests";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { time } from "../../memory/time/zone-store";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { checkPendingOwnerRequests } from "./gate";

const now = new Date("2026-11-25T12:00:00.000Z");
const line = (
  n: number,
  kind: CodeEffect["kind"],
  about = "all",
  times?: string[]
): Parameters<typeof effectsOf>[0][number] => ({
  at: `2026-11-2${n}T09:00:00.000Z`,
  effect: { about, kind, ...(times ? { times } : {}) },
  id: `ins_00000000000${n}`,
  said: "made up",
  schemaVersion: 2,
  scope: about,
  text: "made up",
});

afterEach(() => {
  setSystemTime();
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
});

/** Whom a card asked now names under his `list`, by the gate's one rule. */
const decidedBy = (
  list: Parameters<typeof effectsOf>[0],
  more: Partial<GateFacts> = {}
) => {
  const { decidedBy: ids, rules } = gateVerdictOf({
    deadline: iso(now.getTime() + 48 * HOUR),
    now,
    push: "good_moment",
    ...effectsOf(list, now),
    ...more,
  });
  return [rules.at(-1), ids];
};

test("only the lines behind the rule the gate went by are named, and none when the moment or the deadline decided", () => {
  const quiet = line(1, "quiet");
  const always = line(2, "interrupt", "matter:boat");
  expect(decidedBy([quiet])).toEqual(["quiet", [quiet.id]]);
  // The narrower later line decides over the broader one.
  expect(decidedBy([quiet, always])).toEqual(["interrupt", [always.id]]);
  expect(decidedBy([])).toEqual(["good moment", undefined]);
  const batch = line(3, "batch", "all", ["18:00"]);
  expect(decidedBy([batch], { badUntil: now.getTime() + 40 * HOUR })).toEqual([
    "bad moment",
    undefined,
  ]);
  expect(decidedBy([batch], { deadline: iso(now.getTime() + HOUR) })).toEqual([
    "deadline near",
    undefined,
  ]);
});

test("`direct` lets Life judge when to notify while explicit `interrupt` and `quiet` still decide; of two batches, the one it waits for", () => {
  const direct = line(2, "direct", "person:kit");
  // Free moment: normal good_moment judgment, not an `interrupt` decision.
  expect(decidedBy([direct])).toEqual(["good moment", undefined]);
  // Original low-urgency `good_moment` during a bad moment waits instead of interrupting.
  expect(
    gateVerdictOf({
      badUntil: now.getTime() + 2 * HOUR,
      deadline: iso(now.getTime() + 48 * HOUR),
      now,
      push: "good_moment",
      ...effectsOf([direct], now),
    })
  ).toEqual({
    rules: ["bad moment"],
    until: iso(now.getTime() + 2 * HOUR),
    verdict: "hold",
  });
  // Silent control (`push: "none"`) stays silent even under `direct`.
  expect(
    gateVerdictOf({
      deadline: iso(now.getTime() + 48 * HOUR),
      now,
      push: "none",
      ...effectsOf([direct], now),
    })
  ).toEqual({
    rules: ["no push"],
    silent: true,
    verdict: "deliver",
  });
  // Genuinely urgent control (`push: "now"` whose deadline precedes the bad moment's end) delivers as urgent.
  expect(
    gateVerdictOf({
      badUntil: now.getTime() + 6 * HOUR,
      deadline: iso(now.getTime() + 5 * HOUR),
      now,
      push: "now",
      ...effectsOf([direct], now),
    })
  ).toEqual({
    rules: ["urgent"],
    verdict: "deliver",
  });
  // Explicit `interrupt` still delivers immediately in a bad moment and names that explicit line alone.
  const interrupt = line(3, "interrupt", "person:kit");
  expect(
    gateVerdictOf({
      badUntil: now.getTime() + 2 * HOUR,
      deadline: iso(now.getTime() + 48 * HOUR),
      now,
      push: "good_moment",
      ...effectsOf([direct, interrupt], now),
    })
  ).toEqual({
    decidedBy: [interrupt.id],
    rules: ["interrupt"],
    verdict: "deliver",
  });
  // Earlier `quiet` on `all` is not overridden by a later narrower `direct`.
  const quiet = line(1, "quiet", "all");
  expect(decidedBy([quiet, direct])).toEqual(["quiet", [quiet.id]]);

  const early = line(4, "batch", "all", ["14:00"]);
  const late = line(5, "batch", "matter:boat", ["13:00"]);
  const both = [early, late];
  const last = both.toSorted(
    (a, b) =>
      (effectsOf([b], now).batchAt ?? 0) - (effectsOf([a], now).batchAt ?? 0)
  )[0];
  expect(decidedBy(both)).toEqual(["batch", [last?.id ?? ""]]);
});

test("a batch counts from the ask, not from now: the line whose moment holds the card is the one named", () => {
  const askedAt = new Date(now.getTime() - 3 * HOUR);
  const moment = (hours: number) => time(iso(now.getTime() + hours * HOUR));
  // Since the ask the first line's next moment came and went: from now it would be tomorrow's, the later of the two.
  const passed = line(1, "batch", "all", [moment(-1)]);
  const waited = line(2, "batch", "matter:boat", [moment(2)]);
  expect(
    decidedBy([passed, waited], effectsOf([passed, waited], askedAt))
  ).toEqual(["batch", [waited.id]]);
});

test("a sensitive subject is named, whatever else he said", () => {
  const sensitive = line(1, "sensitive");
  expect(decidedBy([sensitive, line(2, "interrupt")])).toEqual([
    "sensitive: no push",
    [sensitive.id],
  ]);
});

const store = () => ({
  db: openAgentServiceStore(
    join(mkdtempSync(join(tmpdir(), "life-deciding-")), "d.sqlite")
  ),
  runtimes: {},
});
const ask = (title: string, dueIn = 48 * HOUR, push = "good_moment") =>
  submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_0123456789ab",
      ask: "Pick a day",
      context: "A made-up reason to ask.",
      deadline: iso(clock().getTime() + dueIn),
      options: [
        { id: "tue", label: "Tuesday" },
        { id: "wed", label: "Wednesday" },
      ],
      push,
      question: "Which day suits you?",
      recommended: "tue",
      title,
    },
    undefined,
    undefined,
    // As every agent's card is: the gate reads it, where a paired app's is delivered as it is asked.
    { assignment: "asg_0123456789ab" }
  );
const stayQuiet = () =>
  appendOwnerInstruction({
    effect: "quiet",
    said: "made up",
    scope: "all",
    text: "Stay quiet",
  });

test("a quiet that replaces another is the one its hold names from then on, one line for it and none while nothing changes", async () => {
  setSystemTime(now);
  const agentService = store();
  const first = stayQuiet();
  const card = await ask("Book the plumber");
  const held = () =>
    readDeliveredLinesSince(now, CARD_FOLD).map(
      (l) => Delivered.parse(JSON.parse(l)).decidedBy
    );
  await checkPendingOwnerRequests(agentService);
  setSystemTime(new Date(now.getTime() + HOUR));
  const second = stayQuiet();
  await checkPendingOwnerRequests(agentService);
  await checkPendingOwnerRequests(agentService);
  // Another agent service reads every hold again: the same one writes nothing.
  await checkPendingOwnerRequests(store());
  expect(held()).toEqual([[first.id], [second.id]]);
  expect(readSubmittedRequestById(card.id)?.delivered?.decidedBy).toEqual([
    second.id,
  ]);
});

test("yesterday's read loads only the cards with something to show: not those delivered before it, nor long lapsed", async () => {
  setSystemTime(now);
  const [delivered, lapsed, waiting] = [
    await ask("Book the plumber"),
    await ask("Book the painter"),
    await ask("Book the mover", 30 * DAY),
  ];
  recordDelivered(delivered.id, { rules: ["urgent"], verdict: "deliver" });
  for (const { id } of [lapsed, waiting]) {
    recordDelivered(id, {
      rules: ["bad moment"],
      until: iso(now.getTime() + HOUR),
      verdict: "hold",
    });
  }
  setSystemTime(new Date(now.getTime() + 10 * DAY));
  const load = spyOn(requests, "readSubmittedRequestsByIds");
  try {
    const { notifications } = await readYesterdayNotifications();
    expect(notifications.map((n) => [n.id, n.result])).toEqual([
      [waiting.id, "held"],
    ]);
    expect(load.mock.calls.map(([ids]) => ids)).toEqual([[waiting.id]]);
  } finally {
    load.mockRestore();
  }
});

test("a card his instruction held is in yesterday's read with that instruction, until he deletes the card", async () => {
  setSystemTime(now);
  const agentService = store();
  const quiet = stayQuiet();
  const kept = await ask("Book the plumber", 90 * DAY);
  const deleted = await ask("Book the painter");
  await checkPendingOwnerRequests(agentService);
  expect(readSubmittedRequestById(kept.id)?.delivered).toMatchObject({
    decidedBy: [quiet.id],
    rules: ["quiet"],
    verdict: "hold",
  });
  log("requestForOwner.push_accepted", { ref: deleted.id });
  await recordCorrection({
    kind: "deleted",
    refs: [deleted.id],
    said: "made up",
    withSources: false,
  });
  setSystemTime(new Date(now.getTime() + DAY));
  const { day, notifications } = await readYesterdayNotifications();
  expect(day).toBe("2026-11-25");
  const held = { result: "held" } as const;
  expect(notifications[0]?.atLevels).toEqual({
    asked: held,
    high: held,
    medium: held,
  });
  expect(notifications).toMatchObject([
    { heldBy: [quiet.id], id: kept.id, title: "Book the plumber" },
  ]);

  // Held for weeks with nothing written since: still there, whatever the hold's length, and gone once withdrawn.
  recordDelivered(kept.id, {
    decidedBy: [quiet.id],
    rules: ["quiet"],
    until: iso(now.getTime() + 60 * DAY),
    verdict: "hold",
  });
  setSystemTime(new Date(now.getTime() + 30 * DAY));
  expect((await readYesterdayNotifications()).notifications).toMatchObject([
    { heldBy: [quiet.id], id: kept.id, result: "held" },
  ]);
  await submitOwnerRequest("agent_service", {
    agent: "agt_0123456789ab",
    why: "made up",
    withdraw: kept.id,
  });
  setSystemTime(new Date(now.getTime() + 33 * DAY));
  expect((await readYesterdayNotifications()).notifications).toEqual([]);
});

test("yesterday's read says what each level would have done, and the level he had says what happened", async () => {
  const before = readPreferences().minInterruptImpact;
  try {
    for (const [i, level] of (["asked", "high", "medium"] as const).entries()) {
      // Its own day each, early in it: a bad moment would have ended the same day.
      const asked = new Date(`2026-12-0${i + 1}T01:00:00.000Z`);
      rmSync(OWNER_REQUESTS, { force: true });
      setSystemTime(asked);
      setSettings({ preferences: { minInterruptImpact: level } });
      for (const push of ["now", "good_moment", "none"] as const) {
        await ask(`Book for ${push}`, 72 * HOUR, push);
      }
      await checkPendingOwnerRequests(store());
      for (const d of requests.agentQuestionsNow()) {
        if (d.delivered?.verdict === "deliver" && !d.delivered.silent) {
          log("requestForOwner.push_accepted", { ref: d.id });
        }
      }
      setSystemTime(new Date(asked.getTime() + DAY));
      const { notifications } = await readYesterdayNotifications();
      expect(notifications).toHaveLength(3);
      for (const n of notifications) {
        expect(n.atLevels?.[level], n.title).toEqual({ result: n.result });
      }
      const of = (push: string) =>
        notifications.find((n) => n.title.endsWith(push))?.atLevels;
      // No card here answers an ask of his, as the gate itself stored: surely quiet.
      for (const push of ["now", "good_moment", "none"]) {
        expect(of(push)?.asked).toEqual({ result: "silent" });
      }
      expect(of("now")?.high.result).toBe("pushed");
      expect([
        of("good_moment")?.high.result,
        of("good_moment")?.medium.result,
      ]).toEqual(["held", "pushed"]);
      expect(of("none")?.medium).toEqual({ result: "silent" });
    }
  } finally {
    setSettings({ preferences: { minInterruptImpact: before } });
  }
});
