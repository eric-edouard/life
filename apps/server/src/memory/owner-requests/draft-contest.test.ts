import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";

import { clock, DAY, MIN } from "../../core/clock";
import { logEvents, logFileOf } from "../../core/log";
import { answerSubmittedRequest } from "../needs-owner/answer-submitted-request";
import { editDraftByHand } from "../needs-owner/hand-edit";
import { askRevision } from "../needs-owner/owner-request-revision";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { withdrawAnswer } from "../owner-requests/owner-request-after-answer";
import {
  CONTEST_WAIT,
  contestOfMainSessionAsk,
  openCardsByChat,
} from "./draft-contest";
import { deliveredAtOf, recordDelivered } from "./owner-request-delivery";
import { OWNER_REQUESTS } from "./submitted-request-events";
import { settledBetween } from "./submitted-request-windows";
import { agentQuestionsNow } from "./submitted-requests";

// A draft's contest, made up: two agents each draft into Noa's group chat.

const NOW = new Date("2026-11-21T09:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const HOLDER = "agt_0a0a";
const ASKER = "agt_0b0b";
const readChat = () =>
  Promise.resolve({
    channel: "whatsapp",
    chat: "120363@g.us",
    styleDigest: "none",
    text: "See you at seven",
    to: "Climbing group",
  });
const card = (agent: string, over = {}) => ({
  agent,
  context: "A made-up reason to ask.",
  deadline: later(2 * DAY).toISOString(),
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
  ...over,
});
const ask = (agent: string, at = NOW, over = {}) =>
  submitOwnerRequest("agent_service", card(agent, over), at, readChat);
const of = (id: string, at = NOW) =>
  agentQuestionsNow(at).find((d) => d.id === id);

beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));
afterEach(() => rmSync(OWNER_REQUESTS, { force: true }));

test("a draft into a chat another agent's open card holds waits on it, out of the open requests, and says until when", async () => {
  const held = await ask(HOLDER);
  // The same agent's second draft into its own card's chat is refused.
  await expect(ask(HOLDER)).rejects.toThrow(`${held.id} already asks a draft`);
  const waiting = await ask(ASKER);
  expect(waiting.waits).toMatchObject({
    on: held.id,
    until: later(CONTEST_WAIT).toISOString(),
  });
  expect(of(waiting.id)).toMatchObject({ contests: held.id, state: "waiting" });
  // A third into a chat where one waits is refused.
  await expect(ask("agt_0c0c")).rejects.toThrow(
    `${waiting.id} already waits to ask`
  );
});

test("the holder yields: once its card is withdrawn, the waiting card is asked", async () => {
  const held = await ask(HOLDER);
  const waiting = await ask(ASKER);
  await submitOwnerRequest(
    "agent_service",
    { agent: HOLDER, why: "yours says it", withdraw: held.id },
    later(MIN)
  );
  expect(of(waiting.id, later(2 * MIN))).toMatchObject({ state: "open" });
  expect(of(waiting.id, later(2 * MIN))?.replaces).toBeUndefined();
});

test("the holder keeps: the waiting card waits past 10 minutes, until the held card settles (only its holder: the agent tool server checks)", async () => {
  const held = await ask(HOLDER);
  const waiting = await ask(ASKER);
  await submitOwnerRequest(
    "agent_service",
    { agent: HOLDER, keep: waiting.id, why: "mine answers first" },
    later(MIN)
  );
  expect(of(waiting.id, later(DAY))).toMatchObject({
    kept: { why: "mine answers first" },
    state: "waiting",
  });
  // Its own asker may still withdraw it.
  await submitOwnerRequest(
    "agent_service",
    { agent: ASKER, why: "fine", withdraw: waiting.id },
    later(2 * MIN)
  );
  expect(of(waiting.id, later(3 * MIN))?.state).toBe("withdrawn");
  expect(of(held.id, later(3 * MIN))?.state).toBe("open");
});

test("the holder merges: one card for both withdraws its own, and the waiting card is withdrawn for it, replaced by the merged card", async () => {
  const held = await ask(HOLDER);
  const waiting = await ask(ASKER);
  // Its one card per chat is the card it merges away.
  const merged = await ask(HOLDER, later(MIN), { merges: waiting.id });
  expect(merged.waits).toBeUndefined();
  const list = agentQuestionsNow(later(2 * MIN));
  expect(list.find((d) => d.id === held.id)?.state).toBe("withdrawn");
  expect(list.find((d) => d.id === merged.id)?.state).toBe("open");
  expect(list.find((d) => d.id === waiting.id)).toMatchObject({
    state: "withdrawn",
    withdrawn: { replacedBy: merged.id },
  });
  // Its asker hears it withdrawn (for it); the holder's own withdrawal is its own act.
  expect(settledBetween(list, NOW, later(2 * MIN)).map((d) => d.id)).toEqual([
    waiting.id,
  ]);
  // One `requestForOwner.withdrawn` line for each card the merge withdrew.
  const withdrawn = logEvents(
    logFileOf(clock().toISOString()),
    "requestForOwner.withdrawn"
  ).filter((l) => l.id === held.id || l.id === waiting.id);
  expect(withdrawn.map((l) => [l.id, l.by])).toEqual([
    [held.id, "merge"],
    [waiting.id, "merge"],
  ]);
  await expect(ask(ASKER, later(MIN), { merges: merged.id })).rejects.toThrow(
    "no request waiting on one of yours"
  );
});

test("silent 10 minutes, the waiting card is asked replacing the held one; while his Send goes, that one's Send is refused; once it went, it is withdrawn and its asker hears it", async () => {
  const held = await ask(HOLDER);
  const waiting = await ask(ASKER);
  expect(of(waiting.id, later(CONTEST_WAIT - 1))?.state).toBe("waiting");
  const at = later(CONTEST_WAIT);
  expect(of(waiting.id, at)).toMatchObject({
    replaces: held.id,
    state: "open",
  });
  // Both are open now: his Send on the newer one sends it alone.
  const sentWhile: string[] = [];
  await answerSubmittedRequest(waiting.id, ["send"], undefined, {
    deliver: async () => {
      sentWhile.push(
        String(of(held.id, at)?.state),
        await answerSubmittedRequest(held.id, ["send"], undefined, {
          deliver: () => Promise.resolve(["$also"]),
          now: at,
          via: "connector",
        }).then(
          () => "sent",
          (e: unknown) => (e instanceof Error ? e.message : String(e))
        )
      );
      return ["$sent"];
    },
    now: at,
    via: "connector",
  });
  // Withdrawn only once his message may have gone: a `not sent:` leaves it as it was.
  expect(sentWhile).toEqual([
    "open",
    expect.stringContaining(
      "a newer message he sent into its chat is still going"
    ),
  ]);
  const list = agentQuestionsNow(later(CONTEST_WAIT + MIN));
  expect(list.find((d) => d.id === held.id)?.withdrawn).toMatchObject({
    replacedBy: waiting.id,
  });
  expect(
    settledBetween(list, at, later(CONTEST_WAIT + MIN)).map((d) => d.id)
  ).toContain(held.id);
});

test("his Send of the held card withdraws the card waiting on it, replaced by it", async () => {
  const held = await ask(HOLDER);
  const waiting = await ask(ASKER);
  await answerSubmittedRequest(held.id, ["send"], undefined, {
    deliver: () => Promise.resolve(["$sent"]),
    now: later(MIN),
    via: "connector",
  });
  expect(of(waiting.id, later(2 * MIN))?.withdrawn?.replacedBy).toBe(held.id);
});

test("a card asked while his Send of the held card runs waits on it; a merged card stays withdrawn past its deadline", async () => {
  const held = await ask(HOLDER);
  let during: string | undefined;
  await answerSubmittedRequest(held.id, ["send"], undefined, {
    deliver: async () => {
      const w = await ask(ASKER, later(MIN));
      during = `${of(w.id, later(2 * MIN))?.state} on ${of(w.id, later(2 * MIN))?.contests}`;
      return ["$sent"];
    },
    now: later(MIN),
    via: "connector",
  });
  expect(during).toBe(`waiting on ${held.id}`);
  rmSync(OWNER_REQUESTS);
  const a = await ask(HOLDER);
  const w = await ask(ASKER);
  const m = await ask(HOLDER, later(MIN), { merges: w.id });
  expect(of(w.id, later(3 * DAY))).toMatchObject({
    state: "withdrawn",
    withdrawn: { replacedBy: m.id },
  });
  expect(of(a.id, later(2 * MIN))?.state).toBe("withdrawn");
});

test("three askers in turn: his Send withdraws every other open card into the chat", async () => {
  const a = await ask(HOLDER);
  const b = await ask(ASKER);
  // Past 10 minutes both are open; a third asker contests the newest.
  const c = await ask("agt_0c0c", later(CONTEST_WAIT));
  const at = later(2 * CONTEST_WAIT);
  expect(of(c.id, at)).toMatchObject({ replaces: b.id, state: "open" });
  await answerSubmittedRequest(c.id, ["send"], undefined, {
    deliver: () => Promise.resolve(["$sent"]),
    now: at,
    via: "connector",
  });
  const list = agentQuestionsNow(later(2 * CONTEST_WAIT + MIN));
  for (const id of [a.id, b.id]) {
    expect(list.find((d) => d.id === id)?.withdrawn?.replacedBy).toBe(c.id);
  }
  // One `requestForOwner.withdrawn` line for each card his Send withdrew.
  const logged = logEvents(
    logFileOf(clock().toISOString()),
    "requestForOwner.withdrawn"
  ).filter((l) => l.id === a.id || l.id === b.id);
  expect(logged.map((l) => [l.id, l.by]).sort()).toEqual(
    [
      [a.id, "send"],
      [b.id, "send"],
    ].sort()
  );
});

test("no merge happens while the held card's send runs", async () => {
  const held = await ask(HOLDER);
  let refused: unknown;
  await answerSubmittedRequest(held.id, ["send"], undefined, {
    deliver: async () => {
      const w = await ask(ASKER, later(MIN));
      refused = await ask(HOLDER, later(MIN), { merges: w.id }).catch(
        (e: unknown) => (e instanceof Error ? e.message : String(e))
      );
      return ["$sent"];
    },
    now: later(MIN),
    via: "connector",
  });
  expect(String(refused)).toContain("no request waiting on one of yours");
});

test("a redraft replaces only its own asker's card at once; never another's, so with another asker's card in the chat it is refused as any card", async () => {
  const held = await ask(HOLDER);
  const other = await ask(ASKER, later(MIN), { changed: ["edit:words"] });
  expect(of(held.id, later(2 * MIN))?.state).toBe("open");
  expect(of(other.id, later(2 * MIN))).toMatchObject({
    contests: held.id,
    state: "waiting",
  });
  await expect(
    ask(HOLDER, later(3 * MIN), { changed: ["edit:tap"] })
  ).rejects.toThrow(`${other.id} already waits to ask`);
  expect(of(held.id, later(4 * MIN))?.state).toBe("open");
  await submitOwnerRequest(
    "agent_service",
    { agent: ASKER, why: "made up", withdraw: other.id },
    later(5 * MIN)
  );
  const redraft = await ask(HOLDER, later(6 * MIN), {
    changed: ["edit:words"],
  });
  expect(of(held.id, later(7 * MIN))).toMatchObject({ state: "withdrawn" });
  expect(of(redraft.id, later(7 * MIN))?.state).toBe("open");
});

test("draft-contest-hand-edited: an agent's redraft never replaces a card he edited by hand; it is refused as any card into that chat", async () => {
  const held = await ask(HOLDER);
  await editDraftByHand(
    held.id,
    { bubbles: [{ i: 0, text: "See you at eight" }] },
    later(MIN)
  );
  await expect(
    ask(HOLDER, later(2 * MIN), { changed: ["edit:words"] })
  ).rejects.toThrow(`${held.id} already asks a draft`);
  expect(of(held.id, later(3 * MIN))).toMatchObject({ state: "open" });
  expect(of(held.id, later(3 * MIN))?.draft?.text).toBe("See you at eight");
});

test("a card waiting on one he asked to change waits on its revision: its holder keeps it and revises again, never with a merge", async () => {
  const held = await ask(HOLDER);
  const waiting = await ask(ASKER);
  const revise = async (id: string, at: Date, over = {}) => {
    await askRevision(id, "Warmer", at);
    return await ask(HOLDER, later(at.getTime() - NOW.getTime() + MIN), {
      changed: ["edit:words"],
      revises: id,
      ...over,
    });
  };
  const first = await revise(held.id, later(MIN));
  expect(of(waiting.id, later(3 * MIN))?.state).toBe("waiting");
  // A second revision: the waiting card follows the chain, it blocks nothing.
  const second = await revise(first.id, later(3 * MIN));
  expect(of(second.id, later(5 * MIN))?.state).toBe("open");
  await submitOwnerRequest(
    "agent_service",
    { agent: HOLDER, keep: waiting.id, why: "mine answers first" },
    later(5 * MIN)
  );
  expect(of(waiting.id, later(DAY))?.kept).toBeDefined();
  await expect(
    revise(second.id, later(6 * MIN), { merges: waiting.id })
  ).rejects.toThrow("a revision merges nothing");
});

test("thread-card-above-ask: the revision of a card that went ungated past its wait reaches his thread when it is written, not back when the old card was asked", async () => {
  const revisedAt = later(2 * 60 * MIN);
  try {
    setSystemTime(NOW);
    // An agent's card the gate never read: in the open requests past its wait, with no line of its own.
    const held = await ask(HOLDER, NOW, { ask: "Reply to the group" });
    setSystemTime(revisedAt);
    await askRevision(held.id, "Warmer", revisedAt);
    // Its draft read takes a minute: the line is written then, after the `now` it was asked with.
    const writtenAt = new Date(revisedAt.getTime() + MIN);
    setSystemTime(writtenAt);
    const revision = await ask(HOLDER, revisedAt, {
      ask: "Reply to the group",
      changed: ["edit:words"],
      revises: held.id,
    });
    const d = of(revision.id, writtenAt);
    expect(d?.at).toBe(NOW.toISOString());
    expect(d && deliveredAtOf(d, writtenAt)).toBe(writtenAt.toISOString());
  } finally {
    setSystemTime();
  }
});

test("the change he asked for on a card whose push is held comes with no push: he is looking at it", async () => {
  const held = await ask(HOLDER, NOW, { ask: "Reply to the group" });
  recordDelivered(
    held.id,
    {
      rules: ["good moment"],
      until: later(60 * MIN).toISOString(),
      verdict: "hold",
    },
    NOW
  );
  await askRevision(held.id, "Warmer", later(MIN));
  const { id } = await ask(HOLDER, later(2 * MIN), {
    ask: "Reply to the group",
    changed: ["edit:words"],
    revises: held.id,
  });
  expect(of(id, later(2 * MIN))?.delivered).toMatchObject({
    silent: true,
    verdict: "deliver",
  });
});

test("openCardsByChat keys each pending card with a chat draft by its channel and chat; settled cards and mail are left out", () => {
  const d = (id: string, state: string, chat?: string) =>
    ({
      draft: { channel: "whatsapp", chat, styleDigest: "none" },
      id,
      state,
    }) as never;
  const byChat = openCardsByChat([
    d("dec_a", "open", "33600000001@s.whatsapp.net"),
    d("dec_b", "waiting", "33600000001@s.whatsapp.net"),
    d("dec_c", "answered", "33600000002@s.whatsapp.net"),
    d("dec_d", "open"),
  ]);
  expect([...byChat].map(([k, list]) => [k, list.map((x) => x.id)])).toEqual([
    ["whatsapp 33600000001@s.whatsapp.net", ["dec_a", "dec_b"]],
  ]);
});

test("an agent's merge never withdraws a card he edited by hand: his words stay, and it may still keep it", async () => {
  const held = await ask(HOLDER);
  const waiting = await ask(ASKER);
  await editDraftByHand(
    held.id,
    { bubbles: [{ i: 0, text: "My own words" }] },
    later(MIN)
  );
  await expect(
    ask(HOLDER, later(2 * MIN), { merges: waiting.id })
  ).rejects.toThrow("keep");
  expect(of(held.id, later(3 * MIN))).toMatchObject({ state: "open" });
  expect(of(held.id, later(3 * MIN))?.draft?.text).toBe("My own words");
});

test("an agent's merge never withdraws a waiting card he edited by hand after undoing his skip on the held card", async () => {
  const held = await ask(HOLDER);
  const waiting = await ask(ASKER);
  await answerSubmittedRequest(held.id, ["skip"], undefined, {
    now: later(MIN),
  });
  expect(of(waiting.id, later(MIN))?.state).toBe("open");
  await editDraftByHand(
    waiting.id,
    { bubbles: [{ i: 0, text: "My edited waiting draft" }] },
    later(2 * MIN)
  );
  await withdrawAnswer(held.id, { now: later(3 * MIN) });
  expect(of(waiting.id, later(3 * MIN))?.state).toBe("waiting");
  await expect(
    ask(HOLDER, later(4 * MIN), { merges: waiting.id })
  ).rejects.toThrow("keep");
  expect(of(waiting.id, later(5 * MIN))?.state).toBe("waiting");
  expect(of(waiting.id, later(5 * MIN))?.draft?.text).toBe(
    "My edited waiting draft"
  );
});

test("the main session's merge refuses when either the held or waiting card is shaped by him", async () => {
  const askOwner = (at = NOW) =>
    submitOwnerRequest(
      "owner",
      card(HOLDER, { agent: undefined }),
      at,
      readChat
    );
  const held = await askOwner();
  const waiting = await ask(ASKER);
  const draft = {
    channel: "whatsapp",
    chat: "120363@g.us",
    styleDigest: "none",
    text: "Merged draft",
    to: "Climbing group",
  };
  await editDraftByHand(
    held.id,
    { bubbles: [{ i: 0, text: "My held words" }] },
    later(MIN)
  );
  expect(() =>
    contestOfMainSessionAsk(
      agentQuestionsNow(later(2 * MIN)),
      { merges: waiting.id },
      draft,
      () => false,
      later(2 * MIN)
    )
  ).toThrow("keep");

  rmSync(OWNER_REQUESTS, { force: true });
  const held2 = await askOwner();
  const waiting2 = await ask(ASKER);
  await submitOwnerRequest(
    "owner",
    { keep: waiting2.id, why: "mine answers first" },
    later(MIN / 2)
  );
  await answerSubmittedRequest(held2.id, ["skip"], undefined, {
    now: later(MIN),
  });
  await editDraftByHand(
    waiting2.id,
    { bubbles: [{ i: 0, text: "My waiting words" }] },
    later(2 * MIN)
  );
  await withdrawAnswer(held2.id, { now: later(3 * MIN) });
  expect(() =>
    contestOfMainSessionAsk(
      agentQuestionsNow(later(4 * MIN)),
      { merges: waiting2.id },
      draft,
      () => false,
      later(4 * MIN)
    )
  ).toThrow("keep");
});
