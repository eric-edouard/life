import { afterEach, beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { clock, DAY } from "../../core/clock";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import { readCorrections } from "../corrections/corrections";
import { recordMatterControl } from "../matters/matter-controls";
import {
  deliveriesFileOf,
  readMatterDeliveries,
  shouldInterrupt,
} from "../matters/matter-delivery";
import { readMatterLog } from "../matters/matter-events";
import { readMatterById } from "../matters/matter-index-reads";
import { appendMatterEvent } from "../matters/matter-writer";
import { CORRECTIONS, MATTER_LOG } from "../store/memory-paths";
import { answerRequestForOwner, liftLaterOf } from "./answer-owner-request";
import { laterUntilOf } from "./defer-owner-request";
import { laterOf, laterTimeOf } from "./later-time";
import type { InboxRequestForOwner } from "./owner-request-model";

// His Not now on a matter's card (plan step 3): defer when it carries no time of its own, snooze when it does.

const clean = () => {
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(deliveriesFileOf(MATTER_LOG), { force: true });
};
beforeEach(clean);
afterEach(clean);

const said = () =>
  readCorrections().map(({ at: _at, schemaVersion: _v, ...c }) => c);

const matter = (id: string): MatterSeed => ({
  at: clock().toISOString(),
  goal: "The data agreement is signed",
  id,
  matterKey: id,
  primary: { at: clock().toISOString(), ref: "msg:gmail|a1" },
  title: "Data agreement",
});
const moveOf = (id: string, due?: string) =>
  ({
    group: "your move",
    kind: "your move",
    ref: `move:${id}/obs_000000000091`,
    ...(due ? { deadline: due } : {}),
    matter: { id, name: "Data agreement" },
    options: [{ id: "not-now" }],
  }) as unknown as InboxRequestForOwner;

test("Not now with no time of its own defers the matter (no lapse brings it back) and holds the card to its private recheck; with a deadline it snoozes", async () => {
  seedMatterEvents([matter("matter_000000000091")]);
  seedMatterEvents([matter("matter_000000000092")]);
  await answerRequestForOwner(
    moveOf("matter_000000000091"),
    { options: ["not-now"] },
    "session"
  );
  const deferred = readMatterById("matter_000000000091");
  expect(deferred?.deferredAt).toBeDefined();
  expect(deferred?.snoozedUntil).toBeUndefined();
  // Held in the matter log alone (no duplicate `deferred` correction for a matter's own card).
  expect(said()).toEqual([]);
  expect(
    laterUntilOf("move:matter_000000000091/obs_000000000091")
  ).toBeDefined();
  const deadline = new Date(clock().getTime() + 2 * DAY).toISOString();
  await answerRequestForOwner(
    moveOf("matter_000000000092", deadline),
    { options: ["not-now"] },
    "session"
  );
  const snoozed = readMatterById("matter_000000000092");
  expect(snoozed?.deferredAt).toBeUndefined();
  expect(snoozed?.snoozedUntil).toBeDefined();
  expect(laterUntilOf("move:matter_000000000092/obs_000000000091")).toBe(
    snoozed?.snoozedUntil ?? undefined
  );
  // His own time wins over Life's pick, past or beside another answer refused.
  const his = new Date(clock().getTime() + 3_600_000).toISOString();
  seedMatterEvents([matter("matter_000000000093")]);
  const mine = moveOf("matter_000000000093");
  await answerRequestForOwner(
    mine,
    { options: ["not-now"], until: his },
    "session"
  );
  expect(readMatterById("matter_000000000093")?.snoozedUntil).toBe(his);
  expect(laterUntilOf(mine.ref)).toBe(his);
  expect(said()).toEqual([]);
  const past = new Date(clock().getTime() - 1).toISOString();
  await expect(
    answerRequestForOwner(
      mine,
      { options: ["not-now"], until: past },
      "session"
    )
  ).rejects.toThrow("not in the future");
  await expect(
    answerRequestForOwner(mine, { options: ["done"], until: his }, "session")
  ).rejects.toThrow("`until` goes with"); // His Undo lifts it at once: back to him now, the matter too.
  await liftLaterOf(mine.ref);
  expect(laterUntilOf(mine.ref)).toBeUndefined();
  expect(readMatterById("matter_000000000093")?.snoozedUntil).toBeUndefined();
  expect(await liftLaterOf(mine.ref)).toBeUndefined();
  // A decision's Later holds its matter too: its Undo lifts the matter its `deferred` line named, not its ref.
  seedMatterEvents([matter("matter_000000000094")]);
  const decision = {
    ...moveOf("matter_000000000094"),
    group: "agent question",
    kind: "agent question",
    ref: "dec_000000000094",
  } as unknown as InboxRequestForOwner;
  await answerRequestForOwner(
    decision,
    { options: ["later"], until: his },
    "session"
  );
  expect(readMatterById("matter_000000000094")?.snoozedUntil).toBe(his);
  expect(said().at(-1)).toMatchObject({ matter: "matter_000000000094" });
  await liftLaterOf(decision.ref);
  expect(readMatterById("matter_000000000094")?.snoozedUntil).toBeUndefined();
});

test("later-undo-folded-matter: Undo of a Later on a matter folded since lifts the matter it went into", async () => {
  seedMatterEvents([
    matter("matter_000000000095"),
    matter("matter_000000000096"),
  ]);
  const his = new Date(clock().getTime() + 3_600_000).toISOString();
  const decision = {
    ...moveOf("matter_000000000095"),
    group: "agent question",
    kind: "agent question",
    ref: "dec_000000000095",
  } as unknown as InboxRequestForOwner;
  await answerRequestForOwner(
    decision,
    { options: ["later"], until: his },
    "session"
  );
  appendMatterEvent({
    at: clock().toISOString(),
    by: "code",
    into: "matter_000000000096",
    kind: "merged_into",
    matterId: "matter_000000000095",
  });
  recordMatterControl("matter_000000000096", { kind: "snooze", until: his });
  await liftLaterOf(decision.ref);
  expect(readMatterById("matter_000000000096")?.snoozedUntil).toBeUndefined();
});

test("later-undo-restores-recheck: after Undo of a Not now, the matter is neither deferred nor snoozed, and does not interrupt", async () => {
  seedMatterEvents([matter("matter_000000000097")]);
  const move = moveOf("matter_000000000097");
  await answerRequestForOwner(move, { options: ["not-now"] }, "session");
  expect(readMatterById("matter_000000000097")?.deferredAt).toBeDefined();
  await liftLaterOf(move.ref);
  const lifted = readMatterById("matter_000000000097");
  expect(lifted?.deferredAt).toBeUndefined();
  expect(lifted?.snoozedUntil).toBeUndefined();
  expect(
    lifted &&
      shouldInterrupt(
        { ...lifted, delivered: readMatterDeliveries()?.[lifted.id] },
        clock()
      )
  ).toBe(false);
});

test("undated Not now expires once nextLook or recheck passes, and preserves his note on defer and snooze controls", async () => {
  seedMatterEvents([
    matter("matter_000000000098"),
    matter("matter_000000000099"),
  ]);
  const moveDefer = moveOf("matter_000000000098");
  await answerRequestForOwner(
    moveDefer,
    { note: "After the trip", options: ["not-now"] },
    "session"
  );
  const until = laterUntilOf(moveDefer.ref);
  expect(until).toBeDefined();
  expect(Date.parse(until ?? "")).toBeGreaterThan(clock().getTime());
  expect(
    laterUntilOf(moveDefer.ref, new Date(Date.parse(until ?? "") + 1))
  ).toBeUndefined();

  const deadline = new Date(clock().getTime() + 2 * DAY).toISOString();
  const moveSnooze = moveOf("matter_000000000099", deadline);
  await answerRequestForOwner(
    moveSnooze,
    { note: "Wait for invoice", options: ["not-now"] },
    "session"
  );
  const controls = readMatterLog().filter((e) => e.kind === "control");
  expect(
    controls.find(
      (e) => e.matterId === "matter_000000000098" && e.action === "defer"
    )?.said
  ).toBe("After the trip");
  expect(
    controls.find(
      (e) => e.matterId === "matter_000000000099" && e.action === "snooze"
    )?.said
  ).toBe("Wait for invoice");
});

test("Life's time for Later: tomorrow 9:00, sooner before a deadline, never sooner than 30 minutes; a later instruction's time of day wins", () => {
  const now = new Date("2026-11-20T10:00:00.000Z");
  const tomorrow = Date.parse(
    laterOf({ deadline: null, matter: null }, now, undefined)
  );
  expect(tomorrow).toBeGreaterThan(now.getTime() + 12 * 3_600_000);
  const deadline = "2026-11-20T18:00:00.000Z";
  expect(laterOf({ deadline, matter: null }, now, undefined)).toBe(
    "2026-11-20T15:00:00.000Z"
  );
  expect(
    laterOf(
      { deadline: "2026-11-20T11:00:00.000Z", matter: null },
      now,
      undefined
    )
  ).toBe("2026-11-20T10:30:00.000Z");
  expect(laterTimeOf("this evening")).toBe("18:00");
  expect(laterTimeOf("at 7pm")).toBe("19:00");
  expect(laterTimeOf("after 21:30")).toBe("21:30");
  expect(laterTimeOf("whenever")).toBe(undefined);
  const evening = Date.parse(
    laterOf({ deadline: null, matter: null }, now, "this evening")
  );
  expect(evening).toBeGreaterThan(now.getTime());
  expect(evening - now.getTime()).toBeLessThan(DAY);
  expect(laterOf({ deadline: null, matter: null }, now, "when I'm home")).toBe(
    "2026-11-21T10:00:00.000Z"
  );
});
