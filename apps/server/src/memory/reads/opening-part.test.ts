import { expect, test } from "bun:test";
import { clock } from "../../core/clock";
import { requestsOnMatterOf } from "../owner-requests/owner-request-model";
import {
  askOfStep,
  HOW_ASKED,
  inboxOrderOf,
  isInboxRequestForOwner,
  nowCountOf,
  openingPartOf,
} from "./opening-part";

const check = (group: string, subject: string | null = null) =>
  ({ deadline: null, group, subject }) as never;

// His opening screen in three parts (his words of 4 Dec 2026): what waits on him now, Life's questions, done or still on (6 Dec 2026).
test("the opening screen's parts: a fix, an agent question, a name and a contacts card now; an ending and a step not due done; a voice, a guess and an offer are questions; a card being fixed on none", () => {
  const list = [
    check("fix"),
    { ...(check("fix") as object), beingFixed: { ask: "a1" } } as never,
    check("agent question"),
    check("voice"),
    check("name"),
    check("contacts card"),
    check("your move"),
    check("same person"),
    check("guessed person"),
    check("voice", "person:gran"),
    check("new matter"),
    check("ending"),
  ];
  expect(list.map(openingPartOf)).toEqual([
    "now",
    null,
    "now",
    "questions",
    "now",
    "now",
    "done",
    "questions",
    "questions",
    "questions",
    "questions",
    "done",
  ]);
  expect(nowCountOf(list)).toBe(4);
});

// The badge counts a your move card only when `askOfStep` says it blocks; the cut changes the count, never which cards
// exist or where they stand.
test("a your move card blocks only when `askOfStep` says so (`isBlocking`); a blocking one in its place, the rest without the badge", () => {
  const list = [
    ask("guess", "guessed person"),
    ask("move-undated", "your move"),
    Object.assign(
      ask("move-later", "your move", { deadline: "2026-11-30T16:59:59.999Z" }),
      { [HOW_ASKED]: { isBlocking: false, isMoveHidden: false } }
    ),
    Object.assign(
      ask("move-soon", "your move", { deadline: "2026-11-23T16:59:59.999Z" }),
      { [HOW_ASKED]: { isBlocking: true, isMoveHidden: false } }
    ),
  ];
  expect(list.map((c) => openingPartOf(c))).toEqual([
    "questions",
    "done",
    "done",
    "now",
  ]);
  expect(nowCountOf(list)).toBe(1);
  expect(
    inboxOrderOf(list, new Date("2026-11-01")).map(
      (c: { ref: string }) => c.ref
    )
  ).toEqual(["move-soon", "move-later", "guess", "move-undated"]);
});

// Card sort (his words of 28 Nov 2026): his step blocks only when due within 3 days.
const TODAY = "2026-11-28";

test("card sort: a step due within 3 days or overdue blocks; a later one or none does not; none is hidden here", () => {
  expect(askOfStep("2026-11-01", TODAY)).toEqual({
    isBlocking: true,
    isMoveHidden: false,
  });
  expect(askOfStep("2026-12-01", TODAY).isBlocking).toBe(true);
  expect(askOfStep("2026-12-02", TODAY).isBlocking).toBe(false);
  expect(askOfStep(undefined, TODAY)).toEqual({
    isBlocking: false,
    isMoveHidden: false,
  });
});

const ask = (
  ref: string,
  group: string,
  more: {
    day?: string;
    deadline?: string;
    important?: boolean;
    matter?: string;
    matterIds?: string[];
    matters?: number;
    observations?: number;
  } = {}
) =>
  ({
    day: more.day ?? "2026-11-01",
    deadline: more.deadline ?? null,
    group,
    matter: more.matter ? { id: more.matter, important: more.important } : null,
    ref,
    ridesOn: {
      matterIds: more.matterIds ?? [],
      matters: more.matters ?? 0,
      observations: more.observations ?? 0,
      pages: 0,
    },
    subject: null,
  }) as never;

test("the order: his agents' asks first, then deadlines soonest, then important, then the longest waiting; a matter's asks together", () => {
  const order = inboxOrderOf(
    [
      ask("ending", "ending", { day: "2026-11-01" }),
      ask("offer", "new matter", { day: "2026-11-04" }),
      ask("decision-new", "agent question", { day: "2026-11-03" }),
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
    "decision-new",
    "due-soon",
    "marked",
    "name-on-m1",
    "ending",
    "offer",
  ]);
});

// The notary card (8 Dec 2026): asked minutes ago, due in 3 days, it sat 31st of 33, behind agents' asks whose deadlines
// passed weeks before. A passed deadline no longer ranks a card first.
test("a card with its deadline ahead comes before agents' asks whose deadlines passed", () => {
  const order = inboxOrderOf(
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
  const list = [
    move("move-a", 1, "2026-11-20"),
    move("move-b", 2, "2026-11-05"),
    ask("name-c", "name", { deadline: "2026-11-10" }),
  ];
  for (const turn of [list, list.toReversed(), [list[2], list[0], list[1]]]) {
    expect(
      inboxOrderOf(turn as never[], clock()).map((c: { ref: string }) => c.ref)
    ).toEqual(["move-a", "move-b", "name-c"]);
  }
});

// Review of #782: matter grouping pulled a card the caretaker is fixing back ahead of an actionable one.
test("a card the caretaker is fixing comes after every actionable card of its tier, its matter's included", () => {
  const order = inboxOrderOf(
    [
      Object.assign(ask("fixing-on-m1", "name", { matter: "m1" }), {
        beingFixed: {},
      }),
      ask("guess-on-m2", "guessed person", { matter: "m2" }),
      ask("guess-on-m1", "guessed person", { matter: "m1", observations: 3 }),
    ],
    clock()
  ).map((c: { ref: string }) => c.ref);
  expect(order).toEqual(["guess-on-m1", "guess-on-m2", "fixing-on-m1"]);
});

// The cognitive-load rule of 22 Nov 2026: "is this done?" leaves his inbox, never Life. The link stays Life's evidence (the
// step reads probably done until his word), and the check stays on its matter's page.
test("can't be forgotten: an ending check and a hidden your move card are not in his inbox, and still on their matter's page", () => {
  const list = [
    ask("ending", "ending", { matter: "m1" }),
    ask("move", "your move", { matter: "m1" }),
    Object.assign(ask("hidden", "your move", { matter: "m1" }), {
      [HOW_ASKED]: { isBlocking: false, isMoveHidden: true },
    }),
  ];
  expect(
    list.filter(isInboxRequestForOwner).map((c: { ref: string }) => c.ref)
  ).toEqual(["move"]);
  expect(
    requestsOnMatterOf<{ matter: never; ref: string; ridesOn: never }>(
      list,
      "m1"
    ).map((c) => c.ref)
  ).toEqual(["ending", "move", "hidden"]);
});
