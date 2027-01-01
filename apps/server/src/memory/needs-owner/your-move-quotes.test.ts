import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";

import { inputs, line } from "../../test-data/owner-requests-test-inputs";
import { OWNER } from "../identity/read-truth";
import type { RequestInputs } from "./owner-request-context";
import { requestsForOwnerOf } from "./owner-request-model";

const OWN = {
  at: "2026-10-20T09:00:00.000Z",
  day: "2026-10-20",
  kind: "to_do" as const,
  quote: "I need to buy paint for the fence",
  ref: "obs_000000000081",
  text: "Buy paint for the garden fence",
};
const WAIT = {
  at: "2026-10-21T09:00:00.000Z",
  day: "2026-10-21",
  kind: "waiting_on_someone" as const,
  quote: "waiting for the neighbour to pick a colour",
  ref: "obs_000000000082",
  text: "The neighbour picks a colour",
};
const MATTER = {
  goal: {
    at: "2026-10-21T02:00:00Z",
    by: "life" as const,
    text: "The garden fence is painted",
  },
  id: "matter_000000000081",
  lifecycle: "open" as const,
  name: "Garden fence",
  newestOpenStep: WAIT,
  nextStep: {
    at: "2026-10-21T02:00:00Z",
    by: "life" as const,
    kind: "do" as const,
    text: "Buy the paint.",
  },
  openSteps: [OWN, WAIT],
  owedTo: [],
  projects: [] as string[],
  status: "dormant" as const,
  steps: [OWN, WAIT],
  waitingOn: [],
  with: [],
};
const base = inputs([], { matters: [MATTER] });
const moves = (over: Partial<RequestInputs> = {}) =>
  requestsForOwnerOf({ ...base, ...over }).filter(
    (c) => c.group === "your move"
  );

// Quotes omit the current year (`plain` in doubts.ts); pin the fixture year to 2026.
beforeEach(() => setSystemTime(new Date("2026-12-20T12:00:00.000Z")));
afterEach(() => setSystemTime());

test("your-move-quote-names-its-message (#2532): a step made from a message quotes its sender, channel and day, opening that message; a read line names its speaker too", () => {
  const Msg = "msg:whatsapp|wamid-kit-1";
  const step = {
    ...OWN,
    by: "unknown:Kit",
    channel: "whatsapp",
    day: "2026-12-07",
    quote: "can you send the deposit today?",
    ref: Msg,
  };
  const [card] = moves({
    matters: [{ ...MATTER, openSteps: [step], steps: [step] }],
  });
  expect(card?.context).toEndWith(
    "> can you send the deposit today?\n\n*[Kit, WhatsApp, 7 Dec](life:msg:whatsapp|wamid-kit-1)*"
  );
  expect(card?.lifeLinks).toMatchObject([{ kind: "message", ref: Msg }]);
  // His own message: "You"; no sender kept (a message that couldn't be opened): its channel and day alone.
  const [his] = moves({
    matters: [
      {
        ...MATTER,
        openSteps: [{ ...step, by: OWNER }],
        steps: [{ ...step, by: OWNER }],
      },
    ],
  });
  expect(his?.context).toContain("*[You, WhatsApp, 7 Dec](life:");
  const { by: _, ...unsent } = step;
  const [bare] = moves({
    matters: [{ ...MATTER, openSteps: [unsent], steps: [unsent] }],
  });
  expect(bare?.context).toContain("*[WhatsApp, 7 Dec](life:");
  // A step on a line Life read: who said it, where and when, opening its unit.
  const read = line({
    id: OWN.ref,
    quote: OWN.quote,
    speaker: "unknown:Kit",
    unit: "unit_000000000009",
  });
  const [onLine] = moves({
    lines: [read],
    where: new Map([
      [
        "unit_000000000009",
        { at: read.date, channel: "whatsapp", isHeard: false },
      ],
    ]),
  });
  expect(onLine?.context).toContain("*[Kit, WhatsApp, ");
  expect(onLine?.context).toContain("](life:unit_000000000009)*");
});
