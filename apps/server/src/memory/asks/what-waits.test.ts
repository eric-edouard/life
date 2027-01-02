import { expect, test } from "bun:test";

import { clock } from "../../core/clock";
import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import { requestsOnMatterOf } from "../needs-owner/owner-request-model";
import {
  HOW_ASKED,
  requestOrderOf,
  isListedRequest,
  isWaitingOnOwner,
  waitingCountOf,
} from "./what-waits";

// The one rule behind the badge and every count (the owner, 23 Dec 2026): a decision an agent asked, or broken setup.
test("what waits on him now: an agent's question and broken setup; never his own step, a question of Life's, or what only works with less", () => {
  const of = (group: RequestForOwnerGroup, ref = "r") => ({ group, ref });
  const waiting = [
    of("agent question", "dec_000000000001"),
    of("fix", "fix:broken/ai"),
    of("fix", "fix:signed-out/line"),
    of("fix", "fix:phone-push/2026-12-20T00:00:00.000Z"),
  ];
  const rest = [
    of("fix", "fix:not-linked/instagram"),
    of("fix", "fix:budget/2026-12"),
    of("fix", "fix:messages-automation/off"),
    of("your move", "move:m1/obs_1"),
    of("ending"),
    of("name"),
    of("contacts card"),
    of("voice"),
    of("same person"),
    of("guessed person"),
    of("at organization"),
  ];
  expect(waiting.every(isWaitingOnOwner)).toBe(true);
  expect(rest.some(isWaitingOnOwner)).toBe(false);
  expect(waitingCountOf([...rest, ...waiting])).toBe(4);
  // What he put off with Later is not counted until it comes back, as on his phone.
  const putOff = (c: { ref: string }) =>
    c.ref === "dec_000000000001" ? "2026-12-24T09:00:00.000Z" : undefined;
  expect(waitingCountOf([...rest, ...waiting], putOff)).toBe(3);
});

const ask = (
  ref: string,
  group: RequestForOwnerGroup,
  more: {
    day?: string;
    deadline?: string;
    importance?: "high";
    important?: boolean;
    matter?: string;
    matterIds?: string[];
    matters?: number;
    observations?: number;
  } = {}
) => ({
  day: more.day ?? "2026-11-01",
  deadline: more.deadline ?? null,
  group,
  ...(more.importance !== undefined ? { importance: more.importance } : {}),
  matter:
    typeof more.matter === "string" && more.matter !== ""
      ? {
          id: more.matter,
          ...(more.important === true ? { important: true as const } : {}),
          name: more.matter,
        }
      : null,
  ref,
  ridesOn: {
    matterIds: more.matterIds ?? [],
    matters: more.matters ?? 0,
    observations: more.observations ?? 0,
    pages: 0,
  },
  subject: null,
});

test("the order: his agents' asks first, then deadlines soonest, then important, then the longest waiting; a matter's asks together", () => {
  const order = requestOrderOf(
    [
      ask("ending", "ending", { day: "2026-11-01" }),
      ask("same", "same person", { day: "2026-11-04" }),
      ask("request-new", "agent question", { day: "2026-11-03" }),
      ask("due-late", "agent question", { deadline: "2026-11-09" }),
      ask("due-soon", "voice", { deadline: "2026-11-07" }),
      Object.assign(ask("high", "agent question", { day: "2026-11-05" }), {
        importance: "high",
      }),
      ask("marked", "guessed person", {
        day: "2026-11-05",
        important: true,
        matter: "m1",
      }),
      // Of m1, asked long ago, but not important: it moves up behind m1's first ask.
      ask("name-on-m1", "name", { day: "2026-11-02", matter: "m1" }),
    ],
    new Date("2026-11-01")
  ).map((c: { ref: string }) => c.ref);
  expect(order).toEqual([
    "due-late",
    "high",
    "request-new",
    "due-soon",
    "marked",
    "name-on-m1",
    "ending",
    "same",
  ]);
});

// The notary card (8 Dec 2026): asked minutes ago, due in 3 days, it sat 31st of 33, behind agents' asks whose deadlines
// passed weeks before. A passed deadline no longer ranks a card first.
test("a card with its deadline ahead comes before agents' asks whose deadlines passed", () => {
  const order = requestOrderOf(
    [
      ask("passed-nov-21", "agent question", {
        day: "2026-11-20",
        deadline: "2026-11-21T06:00:00.000Z",
      }),
      ask("passed-nov-25", "agent question", {
        day: "2026-11-24",
        deadline: "2026-11-25T06:00:00.000Z",
      }),
      ask("notary", "agent question", {
        day: "2026-12-08",
        deadline: "2026-12-11T11:00:00.000Z",
      }),
      ask("no-deadline", "agent question", { day: "2026-12-01" }),
    ],
    new Date("2026-12-08T14:30:00.000Z")
  ).map((c: { ref: string }) => c.ref);
  expect(order).toEqual([
    "notary",
    "passed-nov-21",
    "passed-nov-25",
    "no-deadline",
  ]);
});

// #2124: ranked moves compared by rank and every other pair by deadline was no consistent sort (A<B, B<C, C<A). One key
// per card: his ranked moves first, then the rest by deadline, whatever order they come in.
test("the order is a consistent sort: ranked your move cards first, then a name check by its deadline", () => {
  const move = (ref: string, matterRank: number, deadline: string) =>
    Object.assign(ask(ref, "your move", { deadline }), { matterRank });
  const moveA = move("move-a", 1, "2026-11-20");
  const moveB = move("move-b", 2, "2026-11-05");
  const nameC = ask("name-c", "name", { deadline: "2026-11-10" });
  const list = [moveA, moveB, nameC];
  for (const turn of [list, list.toReversed(), [nameC, moveA, moveB]]) {
    expect(requestOrderOf(turn, clock()).map((c) => c.ref)).toEqual([
      "move-a",
      "move-b",
      "name-c",
    ]);
  }
});

// "What's waiting on me?" is the whole list (the owner, 23 Dec 2026): whether a step is done is in it. Only a card his
// Later or its matter's gate hides is left out, and stays on its matter's page.
test("can't be forgotten: an ending check is listed; a hidden your move card is on its matter's page only", () => {
  const list = [
    ask("ending", "ending", { matter: "m1" }),
    ask("move", "your move", { matter: "m1" }),
    Object.assign(ask("hidden", "your move", { matter: "m1" }), {
      [HOW_ASKED]: { isMoveHidden: true },
    }),
  ];
  expect(
    list.filter(isListedRequest).map((c: { ref: string }) => c.ref)
  ).toEqual(["ending", "move"]);
  expect(requestsOnMatterOf(list, "m1").map((c) => c.ref)).toEqual([
    "ending",
    "move",
    "hidden",
  ]);
});
