import { beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY, HOUR, MIN } from "../../core/clock";
import { answerSubmittedRequest } from "../needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import { OWNER_REQUESTS } from "./submitted-request-events";
import {
  lapsedBetween,
  settledAtOf,
  settledBetween,
} from "./submitted-request-windows";
import { agentQuestionsNow, withSupersededOf } from "./submitted-requests";

const NOW = new Date("2026-11-18T09:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const ask = (over = {}) => ({
  context: "Kit's quote came in at 400 euros.",
  deadline: later(2 * DAY).toISOString(),
  links: ["https://example.com/session/1"],
  onSilence: "wait",
  options: [
    { id: "yes", label: "Book Kit" },
    { id: "wait", label: "Wait" },
  ],
  question: "Book Kit to fix the boiler?",
  title: "Fix the boiler",
  ...over,
});
const cardAt = (id: string, at: Date) =>
  agentQuestionsNow(at).find((d) => d.id === id);
const idsOf = (list: SubmittedRequestForOwner[]) => list.map((d) => d.id);

beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));

// Regression card-past-deadline (7 Dec 2026): two cards he opened showed only "Out of date" once their deadline passed,
// with nothing he could do. Past its deadline a card stays open for him (its asker alone takes its silence, then hears his
// later answer), until a newer card that reached him takes its place on its matter, step or chat.
test("card-past-deadline: past its deadline a card stays his; a poll after his late answer hears the lapse, then the answer", async () => {
  const { id } = await submitOwnerRequest("planner", ask(), NOW);
  expect(cardAt(id, later(3 * DAY))?.state).toBe("open");
  await answerSubmittedRequest(id, ["yes"], undefined, { now: later(3 * DAY) });
  // One poll from before the deadline, after his answer: both events, the lapse at the deadline first.
  const all = agentQuestionsNow(later(4 * DAY));
  expect(idsOf(lapsedBetween(all, NOW, later(4 * DAY)))).toEqual([id]);
  expect(idsOf(settledBetween(all, NOW, later(4 * DAY)))).toEqual([id]);
  // Answered before its deadline: no lapse.
  const early = await submitOwnerRequest(
    "planner",
    ask({ deadline: later(6 * DAY).toISOString() }),
    later(4 * DAY)
  );
  await answerSubmittedRequest(early.id, ["yes"], undefined, {
    now: later(5 * DAY),
  });
  expect(
    idsOf(
      lapsedBetween(
        agentQuestionsNow(later(9 * DAY)),
        later(4 * DAY),
        later(9 * DAY)
      )
    )
  ).toEqual([]);
});

const asked = (
  id: string,
  over: Partial<SubmittedRequestForOwner> = {}
): SubmittedRequestForOwner => ({
  agent: "agt_0a0a",
  asker: "agent_service",
  at: NOW.toISOString(),
  context: "",
  deadline: NOW.toISOString(),
  id,
  kind: "asked",
  links: [],
  onSilence: null,
  options: [],
  question: "Q?",
  recommended: "yes",
  schemaVersion: 3,
  state: "open",
  title: "T",
  ...over,
});
const supersededByOf = (list: SubmittedRequestForOwner[]) =>
  withSupersededOf(list, later(DAY)).map((d) => d.supersededBy ?? null);

test("card-past-deadline: only its asker's newer card on its matter, step or chat that reached him takes its place", () => {
  const sentBack = {
    at: NOW.toISOString(),
    id: "dec_000000000002",
    kind: "delivered",
    schemaVersion: 3,
    verdict: "send_back",
  } as SubmittedRequestForOwner["delivered"];
  // No subject on either, or the same project: two separate asks.
  expect(supersededByOf([asked("a"), asked("b")])).toEqual([null, null]);
  expect(
    supersededByOf([
      asked("a", { subject: "project:home" }),
      asked("b", { subject: "project:home" }),
    ])
  ).toEqual([null, null]);
  // Another asker on the same matter asks something else; a card waiting its turn in a chat reached him not yet.
  expect(
    supersededByOf([
      asked("a", { matter: "matter_aaaaaaaaaaaa" }),
      asked("b", { agent: "agt_0b0b", matter: "matter_aaaaaaaaaaaa" }),
      asked("c", { matter: "matter_aaaaaaaaaaaa", state: "waiting" }),
      asked("d", { matter: "matter_aaaaaaaaaaaa", state: "withdrawn" }),
    ])
  ).toEqual([null, null, null, null]);
  // Its asker on the same matter: the newer one takes its place, whatever its state since; one sent back never does.
  expect(
    supersededByOf([
      asked("a", { matter: "matter_aaaaaaaaaaaa" }),
      asked("b", { matter: "matter_aaaaaaaaaaaa", state: "answered" }),
    ])
  ).toEqual(["b", null]);
  expect(
    supersededByOf([
      asked("a", { matter: "matter_aaaaaaaaaaaa" }),
      asked("b", {
        ask: "an ask",
        delivered: sentBack,
        matter: "matter_aaaaaaaaaaaa",
      }),
    ])
  ).toEqual([null, null]);
});

// Review of #3704: with several cards open on one matter (the owner's decision of 19 Dec 2026), a card asked before
// another's deadline is a separate ask, never its replacement: his late answer to the first still counts.
test("card-past-deadline: only a card asked after its deadline takes its place, not one asked beside it", () => {
  const matter = "matter_aaaaaaaaaaaa";
  const due = later(HOUR).toISOString();
  expect(
    supersededByOf([
      asked("a", { deadline: due, matter }),
      asked("b", { at: later(MIN).toISOString(), matter }),
    ])
  ).toEqual([null, null]);
  expect(
    supersededByOf([
      asked("a", { deadline: due, matter }),
      asked("b", { at: later(2 * HOUR).toISOString(), matter }),
    ])
  ).toEqual(["b", null]);
});

const draftCard = (agent: string, at: Date, over = {}, chat = "120363@g.us") =>
  submitOwnerRequest(
    "agent_service",
    {
      agent,
      ...over,
      ask: "Reply to the group",
      context: "A made-up reason to ask.",
      deadline: new Date(at.getTime() + 2 * DAY).toISOString(),
      draft: {
        channel: "whatsapp",
        styleDigest: "none",
        text: "See you at seven",
        to: "Climbing group",
      },
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "skip", label: "Skip" },
      ],
      question: "Send this to the group?",
      title: "Reply to the group",
    },
    at,
    () =>
      Promise.resolve({
        channel: "whatsapp",
        chat,
        styleDigest: "none",
        text: "See you at seven",
        to: "Climbing group",
      })
  );

test("card-past-deadline: a draft its holder keeps waiting stays waiting past the holder's deadline", async () => {
  const held = await draftCard("agt_0a0a", NOW);
  const waiting = await draftCard("agt_0b0b", NOW);
  await submitOwnerRequest(
    "agent_service",
    { agent: "agt_0a0a", keep: waiting.id, why: "mine answers first" },
    later(MIN)
  );
  expect(cardAt(held.id, later(3 * DAY))?.state).toBe("open");
  expect(cardAt(waiting.id, later(3 * DAY))?.state).toBe("waiting");
});

test("card-past-deadline: its asker's new draft into its chat is asked once its deadline passed, and takes its place once it reaches him", async () => {
  const old = await draftCard("agt_0a0a", NOW);
  await expect(draftCard("agt_0a0a", later(DAY))).rejects.toThrow(
    `${old.id} already asks a draft`
  );
  const newer = await draftCard("agt_0a0a", later(3 * DAY));
  // Not past the gate yet: the old one is still his, and nothing was withdrawn.
  expect(cardAt(old.id, later(3 * DAY))?.state).toBe("open");
  const reached = later(3 * DAY + 15 * MIN);
  expect(cardAt(old.id, reached)).toMatchObject({
    state: "lapsed",
    supersededBy: newer.id,
  });
  expect(cardAt(old.id, reached)?.withdrawn).toBeUndefined();
});

const withStepMatter = async (run: () => Promise<void>) => {
  const book = spyOn(
    await import("../matters/matters"),
    "readMatterBook"
  ).mockResolvedValue([
    {
      areas: [],
      hasOwnOpenStep: false,
      id: "matter_aaaaaaaaaaaa",
      important: false,
      lifecycle: "open",
      name: "Matter",
      openSteps: [],
      owedTo: [],
      projects: [],
      status: "moving",
      steps: [
        {
          at: NOW.toISOString(),
          day: "2026-11-18",
          kind: "to_do",
          quote: "",
          ref: "obs_000000000001",
          text: "",
        },
      ],
      waitingOn: [],
      with: [],
    },
  ]);
  const refs = spyOn(
    await import("../lookups/find-refs"),
    "readRequestRefsProblem"
  ).mockResolvedValue(undefined);
  try {
    await run();
  } finally {
    book.mockRestore();
    refs.mockRestore();
  }
};
const onStep = { subject: "obs_000000000001" };
const stepCard = (agent: string, at: Date) =>
  submitOwnerRequest(
    "agent_service",
    {
      ...ask(onStep),
      agent,
      deadline: new Date(at.getTime() + 2 * DAY).toISOString(),
    },
    at
  );

test("card-past-deadline: a draft its holder kept is asked once a newer card of the holder's asker takes the holder's place", () =>
  withStepMatter(async () => {
    const held = await draftCard("agt_0a0a", NOW, onStep);
    const waiting = await draftCard("agt_0b0b", NOW);
    await submitOwnerRequest(
      "agent_service",
      { agent: "agt_0a0a", keep: waiting.id, why: "mine answers first" },
      later(MIN)
    );
    const { id: newer } = await stepCard("agt_0a0a", later(3 * DAY));
    const at = later(3 * DAY + 15 * MIN);
    expect(cardAt(held.id, at)).toMatchObject({
      state: "lapsed",
      supersededBy: newer,
    });
    expect(cardAt(waiting.id, at)?.state).toBe("open");
  }));

test("card-past-deadline: a kept draft released after its own asker's newer card reached him is replaced, never answerable", () =>
  withStepMatter(async () => {
    await draftCard("agt_0a0a", NOW, onStep);
    const waiting = await draftCard("agt_0b0b", NOW, onStep);
    await submitOwnerRequest(
      "agent_service",
      { agent: "agt_0a0a", keep: waiting.id, why: "mine answers first" },
      later(MIN)
    );
    const { id: itsNewer } = await stepCard("agt_0b0b", later(3 * DAY));
    await stepCard("agt_0a0a", later(3 * DAY + MIN));
    const at = later(3 * DAY + 15 * MIN);
    expect(cardAt(waiting.id, at)).toMatchObject({
      state: "lapsed",
      supersededBy: itsNewer,
    });
    await expect(
      answerSubmittedRequest(waiting.id, ["skip"], undefined, { now: at })
    ).rejects.toThrow(`replaced by ${itsNewer}`);
  }));

test("card-past-deadline: a redraft of a card past its deadline withdraws nothing before it reaches him", async () => {
  const old = await draftCard("agt_0a0a", NOW);
  const redraft = await draftCard("agt_0a0a", later(3 * DAY), {
    changed: ["edit:words"],
  });
  expect(cardAt(old.id, later(3 * DAY))?.state).toBe("open");
  expect(cardAt(old.id, later(3 * DAY + 15 * MIN))).toMatchObject({
    state: "lapsed",
    supersededBy: redraft.id,
  });
});

test("card-past-deadline: its holder merges no waiting draft into a card past its deadline: it asks a new one", async () => {
  const held = await draftCard("agt_0a0a", NOW);
  const waiting = await draftCard("agt_0b0b", NOW);
  await submitOwnerRequest(
    "agent_service",
    { agent: "agt_0a0a", keep: waiting.id, why: "mine answers first" },
    later(MIN)
  );
  await expect(
    draftCard("agt_0a0a", later(3 * DAY), { merges: waiting.id })
  ).rejects.toThrow(`${held.id} is past its deadline`);
  // Nor as a redraft in another chat of its asker's.
  await draftCard("agt_0a0a", later(2 * DAY), {}, "120999@g.us");
  await expect(
    draftCard(
      "agt_0a0a",
      later(3 * DAY),
      { changed: ["edit:words"], merges: waiting.id },
      "120999@g.us"
    )
  ).rejects.toThrow(`${held.id} is past its deadline`);
  expect(cardAt(waiting.id, later(3 * DAY))?.state).toBe("waiting");
  expect(cardAt(held.id, later(3 * DAY))?.state).toBe("open");
});

test("card-past-deadline: a release in one chat that replaces a card holding another chat releases that chat too", () =>
  withStepMatter(async () => {
    const chat2 = "120999@g.us";
    const holder = await draftCard("agt_0a0a", NOW, onStep);
    const kept = await draftCard("agt_0c0c", NOW);
    await submitOwnerRequest(
      "agent_service",
      { agent: "agt_0a0a", keep: kept.id, why: "mine answers first" },
      later(MIN)
    );
    await draftCard("agt_0b0b", NOW, onStep, chat2);
    // Asked once the holder's deadline passed: it takes the holder's place (`withSupersededOf`).
    const holdersNewer = await draftCard(
      "agt_0a0a",
      later(2 * DAY + MIN),
      onStep,
      chat2
    );
    await submitOwnerRequest(
      "agent_service",
      { agent: "agt_0b0b", keep: holdersNewer.id, why: "mine answers first" },
      later(2 * DAY + 2 * MIN)
    );
    await stepCard("agt_0b0b", later(3 * DAY));
    const at = later(3 * DAY + 15 * MIN);
    expect(cardAt(holdersNewer.id, at)?.state).toBe("open");
    expect(cardAt(holder.id, at)).toMatchObject({
      state: "lapsed",
      supersededBy: holdersNewer.id,
    });
    expect(cardAt(kept.id, at)?.state).toBe("open");
  }));

// Stored instants compare as instants, never as strings (one-way.md): an offset's text sorts apart from its instant.
test("card-past-deadline: a `not sent:` written with an offset before the deadline leaves the lapse at the deadline", () => {
  const deadline = "2026-11-18T02:00:00.000Z";
  const card = asked("dec_000000000001", {
    deadline,
    notSent: {
      at: "2026-11-18T08:00:00+07:00",
      error: "not sent: failed",
      id: "dec_000000000001",
      kind: "send-failed",
      schemaVersion: 3,
    },
    options: [],
    state: "lapsed",
  });
  expect(settledAtOf(card)).toBe(deadline);
});
