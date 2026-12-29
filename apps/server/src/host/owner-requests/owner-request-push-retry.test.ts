import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { clock, DAY } from "../../core/clock";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import * as checks from "../../memory/needs-owner/owner-request-model";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { CORRECTIONS, MATTER_LOG } from "../../memory/store/memory-paths";
import * as voiceServerPush from "../../phone-push/voice-server-push";
import {
  pushLevelOf,
  pushNewRequestsForOwner,
  SEEN,
} from "./owner-request-push";

const later = (days: number) => new Date(clock().getTime() + days * DAY);

const card = (n: number): checks.OpenRequestForOwner => ({
  about: [],
  asker: "agent_service",
  at: null,
  cardVersion: "0000000000000000",
  clips: [],
  confirm: [],
  context: null,
  deadline: later(2).toISOString(),
  draft: null,
  goal: null,
  group: "agent question",
  kind: "agent question",
  lifeLinks: [],
  likelyPeople: [],
  links: [],
  matter: null,
  notSent: null,
  onMatters: [],
  onSilence: null,
  isWaitingOnOwner: false,
  options: [],
  pushId: n.toString(16).padStart(16, "0"),
  question: "Pay Kit's invoice?",
  ref: `dec_${n}`,
  ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
  said: null,
  since: null,
  subject: null,
  title: "It is due.",
});

let open: checks.OpenRequestForOwner[] = [];
let look: ReturnType<typeof spyOn<typeof checks, "readRequestsForOwner">>;
let push: ReturnType<typeof spyOn<typeof voiceServerPush, "notifyPhone">>;

const clean = () => {
  rmSync(SEEN, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(CORRECTIONS, { force: true });
};

beforeEach(() => {
  clean();
  open = [];
  look = spyOn(checks, "readRequestsForOwner").mockImplementation(() =>
    Promise.resolve(open)
  );
  push = spyOn(voiceServerPush, "notifyPhone").mockResolvedValue(true);
});

afterEach(() => {
  look.mockRestore();
  push.mockRestore();
  clean();
});

test("pushLevelOf: a deadline within his hours beats a quiet chat, a quiet chat beats his interrupt", () => {
  const now = clock();
  const soon = { deadline: new Date(now.getTime() + 3_600_000).toISOString() };
  const interrupt = {
    at: now.toISOString(),
    effect: { about: "matter:visa", kind: "interrupt" },
  } as const;
  expect(pushLevelOf({ ...soon, notify: "quiet" }, [], now)).toBe(
    "time-sensitive"
  );
  expect(
    pushLevelOf({ deadline: null, notify: "quiet" }, [interrupt], now)
  ).toBe("passive");
  expect(pushLevelOf({ deadline: null, notify: "on" }, [interrupt], now)).toBe(
    "time-sensitive"
  );
});

const ONE_MIN_MS = 60_000;
const TWO_MIN_MS = 120_000;
const THREE_MIN_MS = 180_000;
const FOUR_MIN_MS = 240_000;
const THIRD_CARD = 3;

describe("card removal bounded retry", (): void => {
  test("failed card removals retry idempotently on the next whole look, drop if reopened, and expire after a day", async (): Promise<void> => {
    const start: Date = new Date("2026-12-17T08:00:00.000Z");
    open = [card(1), card(2), card(THIRD_CARD)];
    await pushNewRequestsForOwner(start);
    push.mockClear();

    // Cards 2 and 3 leave, but the removal push fails.
    push.mockResolvedValueOnce(false);
    open = [card(1)];
    await pushNewRequestsForOwner(new Date(start.getTime() + ONE_MIN_MS));
    expect(push.mock.calls.map(([p]) => p)).toStrictEqual([
      {
        kind: "requestsForOwner.removed",
        removed: [card(2).pushId, card(THIRD_CARD).pushId],
      },
    ]);

    // Card 2 reopens before retry; card 3 stays gone. Retry is deduplicated and removes only card 3, then stops.
    push.mockClear();
    push.mockResolvedValueOnce(true);
    open = [card(1), card(2)];
    await pushNewRequestsForOwner(new Date(start.getTime() + TWO_MIN_MS));
    expect(push.mock.calls.map(([p]) => p)).toStrictEqual([
      { kind: "requestsForOwner.removed", removed: [card(THIRD_CARD).pushId] },
    ]);

    push.mockClear();
    await pushNewRequestsForOwner(new Date(start.getTime() + THREE_MIN_MS));
    expect(push).not.toHaveBeenCalled();

    // Card 1 leaves and its removal fails; past 24 hours it expires instead of retrying forever.
    push.mockResolvedValue(false);
    open = [card(2)];
    const removedAt: Date = new Date(start.getTime() + FOUR_MIN_MS);
    await pushNewRequestsForOwner(removedAt);
    expect(push).toHaveBeenCalledTimes(1);

    push.mockClear();
    push.mockResolvedValue(true);
    await pushNewRequestsForOwner(new Date(removedAt.getTime() + DAY));
    expect(push).not.toHaveBeenCalled();
  });
});

describe("new request notification retry", (): void => {
  test("a new request whose push fails retries until it leaves or the request closes, without spurious removals or resurrecting settled removals", async (): Promise<void> => {
    const start: Date = new Date("2026-12-17T08:00:00.000Z");
    open = [card(1), card(2)];
    await pushNewRequestsForOwner(start);
    push.mockClear();

    // Card 2 leaves (removal fails), and card 3 arrives (new push fails).
    push.mockResolvedValue(false);
    open = [card(1), card(THIRD_CARD)];
    await pushNewRequestsForOwner(new Date(start.getTime() + ONE_MIN_MS));
    expect(push.mock.calls.map(([p]) => p)).toStrictEqual([
      { kind: "requestsForOwner.removed", removed: [card(2).pushId] },
      {
        kind: "requestForOwner.new",
        level: "active",
        pushId: card(THIRD_CARD).pushId,
      },
    ]);

    // Next tick: both removal of card 2 and new push of card 3 succeed.
    push.mockClear();
    push.mockResolvedValue(true);
    await pushNewRequestsForOwner(new Date(start.getTime() + TWO_MIN_MS));
    expect(push.mock.calls.map(([p]) => p)).toStrictEqual([
      { kind: "requestsForOwner.removed", removed: [card(2).pushId] },
      {
        kind: "requestForOwner.new",
        level: "active",
        pushId: card(THIRD_CARD).pushId,
      },
    ]);

    // Third tick: neither card 2 removal nor card 3 new push repeats.
    push.mockClear();
    await pushNewRequestsForOwner(new Date(start.getTime() + THREE_MIN_MS));
    expect(push).not.toHaveBeenCalled();

    // Card 4 arrives and its push fails; then card 4 closes before the next tick.
    // It must not be pushed again and must not emit a spurious removal push.
    push.mockClear();
    push.mockResolvedValue(false);
    open = [card(1), card(THIRD_CARD), card(4)];
    await pushNewRequestsForOwner(new Date(start.getTime() + FOUR_MIN_MS));
    expect(push.mock.calls.map(([p]) => p)).toStrictEqual([
      { kind: "requestForOwner.new", level: "active", pushId: card(4).pushId },
    ]);

    push.mockClear();
    push.mockResolvedValue(true);
    open = [card(1), card(THIRD_CARD)];
    await pushNewRequestsForOwner(new Date(start.getTime() + 5 * ONE_MIN_MS));
    expect(push).not.toHaveBeenCalled();
  });
});
