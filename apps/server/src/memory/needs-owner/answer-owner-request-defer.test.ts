import { afterEach, beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { clock, DAY } from "../../core/clock";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import { readCorrections } from "../corrections/corrections";
import { recordCorrection } from "../corrections/record-corrections";
import { recordMatterControl } from "../matters/matter-controls";
import {
  deliveriesFileOf,
  readMatterDeliveries,
  shouldInterrupt,
} from "../matters/matter-delivery";
import { readMatterLog } from "../matters/matter-events";
import { readMatterById } from "../matters/matter-index-reads";
import { appendMatterEvent } from "../matters/matter-writer";
import { laterUntilOf } from "../owner-requests/defer-owner-request";
import { laterOf } from "../owner-requests/later-time";
import { CORRECTIONS, MATTER_LOG } from "../store/memory-paths";
import { answerRequestForOwner, liftLaterOf } from "./answer-owner-request";
import type { OpenRequestForOwner } from "./owner-request-model";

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
const moveOf = (
  id: string,
  due?: string,
  askAgainAt?: string
): OpenRequestForOwner => ({
  about: [],
  ...(askAgainAt === undefined ? {} : { askAgainAt }),
  asker: "life",
  at: null,
  cardVersion: "0000000000000000",
  clips: [],
  confirm: [],
  context: null,
  deadline: typeof due === "string" && due !== "" ? due : null,
  draft: null,
  goal: null,
  group: "your move",
  isWaitingOnOwner: true,
  kind: "your move",
  lifeLinks: [],
  likelyPeople: [],
  links: [],
  matter: { id, name: "Data agreement" },
  notSent: null,
  onMatters: [],
  onSilence: null,
  options: [{ id: "not-yet", label: "Not yet", takes: null }],
  pushId: `push:${id}`,
  question: "Data agreement?",
  ref: `move:${id}/obs_000000000091`,
  ridesOn: { matterIds: [id], matters: 1, observations: 0, pages: 0 },
  said: null,
  since: null,
  subject: "obs_000000000091",
  title: "Data agreement",
});

test("Later with no time of its own defers the matter (no lapse brings it back) and holds the card to its private recheck; with a deadline or askAgainAt it snoozes", async () => {
  seedMatterEvents([matter("matter_000000000091")]);
  seedMatterEvents([matter("matter_000000000092")]);
  await answerRequestForOwner(
    moveOf("matter_000000000091"),
    { options: ["later"] },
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
    { options: ["later"] },
    "session"
  );
  const snoozed = readMatterById("matter_000000000092");
  expect(snoozed?.deferredAt).toBeUndefined();
  expect(snoozed?.snoozedUntil).toBeDefined();
  expect(laterUntilOf("move:matter_000000000092/obs_000000000091")).toBe(
    snoozed?.snoozedUntil ?? undefined
  );
  // His own time wins over Life's pick; past, after a known deadline, or beside another answer is refused.
  const his = new Date(clock().getTime() + 3_600_000).toISOString();
  seedMatterEvents([matter("matter_000000000093")]);
  const mine = moveOf("matter_000000000093", deadline);
  await answerRequestForOwner(
    mine,
    { options: ["later"], until: his },
    "session"
  );
  expect(readMatterById("matter_000000000093")?.snoozedUntil).toBe(his);
  expect(laterUntilOf(mine.ref)).toBe(his);
  expect(said()).toEqual([]);
  const past = new Date(clock().getTime() - 1).toISOString();
  await expect(
    answerRequestForOwner(mine, { options: ["later"], until: past }, "session")
  ).rejects.toThrow("not in the future");
  const afterDeadline = new Date(Date.parse(deadline) + 60_000).toISOString();
  await expect(
    answerRequestForOwner(
      mine,
      { options: ["later"], until: afterDeadline },
      "session"
    )
  ).rejects.toThrow("before the deadline");
  await expect(
    answerRequestForOwner(
      mine,
      { cardVersion: "0000000000000000", options: ["done"], until: his },
      "session"
    )
  ).rejects.toThrow("`until` goes with"); // His Undo lifts it at once: back to him now, the matter too.
  await liftLaterOf(mine.ref);
  expect(laterUntilOf(mine.ref)).toBeUndefined();
  expect(readMatterById("matter_000000000093")?.snoozedUntil).toBeUndefined();
  expect(await liftLaterOf(mine.ref)).toBeUndefined();
  // A request's Later holds its matter too: its Undo lifts the matter its `deferred` line named, not its ref.
  seedMatterEvents([matter("matter_000000000094")]);
  const ownerRequest: OpenRequestForOwner = {
    ...moveOf("matter_000000000094"),
    group: "agent question",
    kind: "agent question",
    ref: "dec_000000000094",
  };
  await answerRequestForOwner(
    ownerRequest,
    { options: ["later"], until: his },
    "session"
  );
  expect(readMatterById("matter_000000000094")?.snoozedUntil).toBe(his);
  expect(said().at(-1)).toMatchObject({ matter: "matter_000000000094" });
  await liftLaterOf(ownerRequest.ref);
  expect(readMatterById("matter_000000000094")?.snoozedUntil).toBeUndefined();
});

test("Not yet keeps the step and matter open with due date intact, persists return time per answer, and refuses times after a known deadline", async () => {
  const deadline = new Date(clock().getTime() + 6 * 3_600_000).toISOString();
  const chosen = new Date(clock().getTime() + 4 * 3_600_000).toISOString();
  seedMatterEvents([{ ...matter("matter_0000000000a1"), deadline }]);
  const card = moveOf("matter_0000000000a1", deadline, chosen);
  await answerRequestForOwner(
    card,
    { cardVersion: card.cardVersion, options: ["not-yet"] },
    "session"
  );
  const after = readMatterById("matter_0000000000a1");
  // Matter is NOT deferred and NOT snoozed, and its deadline is untouched.
  expect(after?.lifecycle).toBe("open");
  expect(after?.deferredAt).toBeUndefined();
  expect(after?.snoozedUntil).toBeUndefined();
  expect(after?.deadline).toBe(deadline);
  // Persisted `step-not-yet` carries the exact chosen return time (`chosen`), not a fixed time.
  expect(said().at(-1)).toMatchObject({
    kind: "step-not-yet",
    matter: "matter_0000000000a1",
    ref: card.ref,
    step: "obs_000000000091",
    until: chosen,
  });
  expect(laterUntilOf(card.ref)).toBe(chosen);
  // Undo lifts `step-not-yet` without touching matter controls.
  await liftLaterOf(card.ref);
  expect(laterUntilOf(card.ref)).toBeUndefined();
  // Explicit `until` at or after deadline is refused with zero new writes.
  await expect(
    answerRequestForOwner(
      card,
      { cardVersion: card.cardVersion, options: ["not-yet"], until: deadline },
      "session"
    )
  ).rejects.toThrow("before the deadline");
});

test("later-undo-folded-matter: Undo of a Later on a matter folded since lifts the matter it went into", async () => {
  seedMatterEvents([
    matter("matter_000000000095"),
    matter("matter_000000000096"),
  ]);
  const his = new Date(clock().getTime() + 3_600_000).toISOString();
  const ownerRequest: OpenRequestForOwner = {
    ...moveOf("matter_000000000095"),
    group: "agent question",
    kind: "agent question",
    ref: "dec_000000000095",
  };
  await answerRequestForOwner(
    ownerRequest,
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
  await liftLaterOf(ownerRequest.ref);
  expect(readMatterById("matter_000000000096")?.snoozedUntil).toBeUndefined();
});

test("later-undo-restores-recheck: after Undo of a Later, the matter is neither deferred nor snoozed, and does not interrupt", async () => {
  seedMatterEvents([matter("matter_000000000097")]);
  const move = moveOf("matter_000000000097");
  await answerRequestForOwner(move, { options: ["later"] }, "session");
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

test("undated Later expires once nextLook or recheck passes, and preserves his note on defer and snooze controls", async () => {
  seedMatterEvents([
    matter("matter_000000000098"),
    matter("matter_000000000099"),
  ]);
  const moveDefer = moveOf("matter_000000000098");
  await answerRequestForOwner(
    moveDefer,
    { note: "After the trip", options: ["later"] },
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
    { note: "Wait for invoice", options: ["later"] },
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

test("Life's time for Later: persisted askAgainAt wins, never after a known future deadline even when less than 30 minutes away; a later instruction's time of day wins", () => {
  const now = new Date("2026-11-20T10:00:00.000Z");
  const tomorrow = Date.parse(
    laterOf({ deadline: null, matter: null }, now, undefined)
  );
  expect(tomorrow).toBeGreaterThan(now.getTime() + 12 * 3_600_000);
  const deadline = "2026-11-20T18:00:00.000Z";
  expect(laterOf({ deadline, matter: null }, now, undefined)).toBe(
    "2026-11-20T15:00:00.000Z"
  );
  // Persisted `askAgainAt` before the deadline is honored verbatim instead of the fixed 3h rule.
  expect(
    laterOf(
      { askAgainAt: "2026-11-20T16:00:00.000Z", deadline, matter: null },
      now,
      undefined
    )
  ).toBe("2026-11-20T16:00:00.000Z");
  // Persisted `askAgainAt` after a known deadline is ignored and clamped strictly before the deadline.
  expect(
    Date.parse(
      laterOf(
        { askAgainAt: "2026-11-20T19:00:00.000Z", deadline, matter: null },
        now,
        undefined
      )
    )
  ).toBeLessThan(Date.parse(deadline));
  expect(
    laterOf(
      { deadline: "2026-11-20T11:00:00.000Z", matter: null },
      now,
      undefined
    )
  ).toBe("2026-11-20T10:30:00.000Z");
  // Near deadline (< 30 min away): strictly before deadline, never after it.
  const nearDeadline = "2026-11-20T10:20:00.000Z";
  const nearReturn = laterOf(
    { deadline: nearDeadline, matter: null },
    now,
    undefined
  );
  expect(Date.parse(nearReturn)).toBeGreaterThan(now.getTime());
  expect(Date.parse(nearReturn)).toBeLessThan(Date.parse(nearDeadline));
  // Regression (owner-requests audit #8): the time and home are the line's structured fields, whatever language its
  // words are in; a time already past today is tomorrow's.
  const evening = Date.parse(
    laterOf({ deadline: null, matter: null }, now, { times: ["18:00"] })
  );
  expect(evening).toBeGreaterThan(now.getTime());
  expect(evening - now.getTime()).toBeLessThan(DAY);
  const early = Date.parse(
    laterOf({ deadline: null, matter: null }, now, { times: ["00:30"] })
  );
  expect(early - now.getTime()).toBeLessThan(DAY);
  expect(early).toBeGreaterThan(evening);
  expect(laterOf({ deadline: null, matter: null }, now, { home: true })).toBe(
    "2026-11-21T10:00:00.000Z"
  );
});

test("case voice-later-undone-after-a-new-guess: Undo lifts a voice card's Later put on before Life guessed someone else", async () => {
  const later = new Date(clock().getTime() + 7 * DAY).toISOString();
  await recordCorrection({
    kind: "deferred",
    ref: "voice:g1~aaaa1111~person:ann",
    until: later,
  });
  const now = "voice:g1~aaaa1111~person:bob";
  expect(laterUntilOf(now)).toBe(later);
  await liftLaterOf(now);
  expect(laterUntilOf(now)).toBeUndefined();
});
