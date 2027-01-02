import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
  test,
} from "bun:test";
import { appendFileSync, rmSync } from "node:fs";

import { z } from "zod";

import * as clocks from "../../../core/clock";
import { OWNER_ASKER } from "../../../core/life-names";
import { mayHaveGone } from "../../../core/refused";
import type { MessageDraft } from "../../../memory/asks/draft";
import { cursorAt } from "../../../memory/asks/draft";
import { editDraftByHand } from "../../../memory/needs-owner/hand-edit";
import { submitOwnerRequest } from "../../../memory/needs-owner/submit-owner-request";
import { readSubmittedRequestVersion } from "../../../memory/needs-owner/submitted-request-version-reads";
import * as draftAsk from "../../../memory/owner-requests/draft-ask";
import * as draftSend from "../../../memory/owner-requests/draft-send";
import { STALE_OWNER_REQUEST } from "../../../memory/owner-requests/owner-request-version";
import {
  TYPED_ANSWER_REFUSAL,
  TYPED_ONLY_REFUSAL,
  typedRequestOf,
} from "../../../memory/owner-requests/request-submission";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
} from "../../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../../memory/owner-requests/submitted-requests";
import * as messageById from "../../../memory/units/message-by-id";
import type { SourceEvent } from "../../../records/source";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import { runCommander } from "../../commands/cli-output";
import { buildMemoryCommand } from "../../commands/memory-command";
import { CONNECTOR_TOOLS } from "../mcp";
import { saysOf } from "../mcp-tool";

// His typed card (chats-tab spec §5.1): asked and answered from his phone's Life app alone, silently, preempting an
// agent's draft only at his Send. Made-up people and chats.

const { DAY, HOUR } = clocks;
const CHAT = "166@s.whatsapp.net";
const CARD_VERSION_HEX = /^[0-9a-f]{16}$/;
const typedDraft = {
  channel: "whatsapp",
  text: "On my way",
  to: CHAT,
};
/** Life's reading of the chat, made up: Mai's one WhatsApp chat. */
const readChat = ({ files: _, ...d }: MessageDraft) =>
  Promise.resolve({ ...d, chat: CHAT, to: "Mai Tran" });

/** The newest message his phone's page showed when he started typing. */
const SEEN = "msg:whatsapp|whatsapp:166/1";
const SEEN_AT = new Date(clocks.clock().getTime() - 60_000).toISOString();
const PHONE = { agent: undefined, phone: true };
const MAC = { agent: undefined, macApp: true };
const PLAIN = { agent: undefined };
const AGENT = {};
/** One tool call as a token with `over`'s claims (the harness's default: a paired agent's). */
const call = async (
  name: string,
  args: object,
  over: Record<string, unknown>,
  meta: Record<string, unknown> = {}
) =>
  (
    await rpc(await token(over), "tools/call", {
      _meta: meta,
      arguments: args,
      name,
    })
  ).json.result as { content: { text: string }[]; isError: boolean };
const askTyped = (over: Record<string, unknown>, extra: object = {}) =>
  call(
    "submit_request_for_owner",
    { typed: { draft: typedDraft, seenUpTo: SEEN }, ...extra },
    over
  );

let resolved: ReturnType<typeof spyOn>;
let sends: ReturnType<typeof spyOn>;
let seen: ReturnType<typeof spyOn>;
beforeEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  resolved = spyOn(draftAsk, "resolveDraft").mockImplementation(readChat);
  sends = spyOn(draftSend, "sendDraft").mockResolvedValue(["$ev1"]);
  // The messages his page showed, as WhatsApp's archive keeps them: `166/…` in Mai's chat, `177/…` in another one.
  seen = spyOn(messageById, "findMessageIn").mockImplementation((_, id) => ({
    event: {
      at: SEEN_AT,
      chat: id.startsWith("whatsapp:166/") ? CHAT : "177@s.whatsapp.net",
      id,
    } as SourceEvent,
    found: true,
    kind: "message",
  }));
});
afterEach(() => {
  resolved.mockRestore();
  sends.mockRestore();
  seen.mockRestore();
  rmSync(OWNER_REQUESTS, { force: true });
});

test("typed-card-only-from-his-app: asked only by his phone's token, never by an agent, another app on his token or a forged origin (the agent tool server: `shared-writes.test.ts`)", async () => {
  for (const over of [AGENT, PLAIN]) {
    const r = await askTyped(over);
    expect(r).toMatchObject({ isError: true });
    expect(r.content[0]?.text).toBe(TYPED_ONLY_REFUSAL);
  }
  // `origin` is Life's stamp alone; `typed` comes alone.
  const forged = await call(
    "submit_request_for_owner",
    {
      ...typedRequestOf({ draft: typedDraft, name: "Mai Tran" }, new Date()),
      origin: "typed",
    },
    PLAIN
  );
  expect(forged).toMatchObject({ isError: true });
  expect(await askTyped(PHONE, { title: "To Mai" })).toMatchObject({
    isError: true,
  });
  const withWhy = await askTyped(PHONE, { why: "Mai asked twice" });
  expect(withWhy.content[0]?.text).toBe("Not asked: `typed` comes alone.");
  expect(readAll().size).toBe(0);
  // His phone's token asks it, with one `now` however the clock ticks between reads.
  let at = clocks.clock().getTime();
  using _ticks = spyOn(clocks, "clock").mockImplementation(() => {
    at += 1000;
    return new Date(at);
  });
  const asked = await askTyped(PHONE);
  expect(asked.isError, asked.content[0]?.text).toBe(false);
  expectWire("submit_request_for_owner_typed", asked.content[0]?.text, true);
  const { ref } = JSON.parse(asked.content[0]?.text ?? "{}");
  expect(readAll().get(ref)).toMatchObject({
    asker: OWNER_ASKER,
    delivered: { silent: true },
    onSilence: "drop",
    options: [
      { id: "send", outgoing: true },
      { icon: "drop", id: "drop", label: "Don't send" },
    ],
    origin: "typed",
    // The chat as he knows it, never the phone's chat key.
    question: "Send this to Mai Tran?",
    title: "To Mai Tran",
  });
  expect(resolved).toHaveBeenCalledTimes(1);
  // "Someone wrote since" counts from the message his page showed, as Life dates it.
  expect(readAll().get(ref)?.seenUpTo).toEqual({
    at: SEEN_AT,
    id: "whatsapp:166/1",
    sameSecond: [],
  });
});

test("typed-send-after-thread-moved: his phone's `sameSecond` refs are stored as the ids `read` gives, so one shown in the page's second never blocks; a ref that is no message of the draft's chat is refused", async () => {
  const asked = await askTyped(PHONE, {
    typed: {
      draft: typedDraft,
      sameSecond: ["msg:whatsapp|whatsapp:166/2"],
      seenUpTo: SEEN,
    },
  });
  expect(asked.isError, asked.content[0]?.text).toBe(false);
  const { ref } = JSON.parse(asked.content[0]?.text ?? "{}");
  expect(readAll().get(ref)?.seenUpTo?.sameSecond).toEqual(["whatsapp:166/2"]);
  const wrong = await askTyped(PHONE, {
    typed: { draft: typedDraft, sameSecond: ["obs_1"], seenUpTo: SEEN },
  });
  expect(wrong).toMatchObject({ isError: true });
  expect(wrong.content[0]?.text).toContain("`sameSecond`");
  // A newer message of another chat would move the cursor past what Mai wrote: refused, as `seenUpTo` or `sameSecond`.
  const Other = "msg:whatsapp|whatsapp:177/9";
  for (const typed of [
    { draft: typedDraft, seenUpTo: Other },
    { draft: typedDraft, sameSecond: [Other], seenUpTo: SEEN },
    { draft: typedDraft, seenUpTo: "msg:imessage|whatsapp:166/1" },
  ]) {
    const r = await askTyped(PHONE, { typed });
    expect(r).toMatchObject({ isError: true });
    expect(r.content[0]?.text).toContain("Mai Tran");
  }
});

test("typed-card-only-from-his-app: a new message or a reaction goes without `seenUpTo`", async () => {
  const bare = await call(
    "submit_request_for_owner",
    { typed: { draft: typedDraft } },
    PHONE
  );
  expect(bare.isError, bare.content[0]?.text).toBe(false);
  const reaction = await call(
    "submit_request_for_owner",
    {
      typed: {
        draft: {
          channel: "whatsapp",
          onMessage: "whatsapp:166/1",
          reaction: "👍",
          styleDigest: "none",
          to: CHAT,
        },
      },
    },
    PHONE
  );
  expect(reaction.isError, reaction.content[0]?.text).toBe(false);
});

test("typed-card-only-from-his-app: his open typed card is answered from his phone alone, never another app on his token or the command line", async () => {
  const { cardVersion, ref } = JSON.parse(
    (await askTyped(PHONE)).content[0]?.text ?? "{}"
  );
  for (const args of [
    { cardVersion, options: ["send"], ref },
    {
      cardVersion,
      edit: { bubbles: [{ i: 0, text: "On my way, 5 min" }] },
      ref,
    },
    { cardVersion, options: ["drop"], ref },
  ]) {
    const r = await call("answer_request_for_owner", args, PLAIN);
    expect(r.content[0]?.text).toBe(TYPED_ANSWER_REFUSAL);
  }
  using errors = spyOn(console, "error").mockImplementation(() => undefined);
  expect(
    await runCommander(buildMemoryCommand, [
      "answer-request-for-owner",
      ref,
      "send",
      "--version",
      cardVersion,
    ])
  ).toBe(1);
  expect(errors).toHaveBeenCalledWith(TYPED_ANSWER_REFUSAL);
  expect(sends).not.toHaveBeenCalled();
  expect(
    agentQuestionsNow(new Date(), { includeOwnerComposedMessages: true }).find(
      (d) => d.id === ref
    )?.state
  ).toBe("open");
  const sent = await call(
    "answer_request_for_owner",
    { cardVersion, options: ["send"], ref },
    PHONE
  );
  expect(sent.isError).toBe(false);
  expect(sends).toHaveBeenCalledTimes(1);
});

test.each([PHONE, MAC])(
  "%j: typed-preempts-at-answer: his typed card asked leaves an agent's open draft in the chat open; his Send withdraws it with today's reason",
  async (app) => {
    const agentCard = await submitOwnerRequest("planner", {
      context: "A made-up reason to ask.",
      deadline: new Date(clocks.clock().getTime() + DAY).toISOString(),
      draft: {
        channel: "whatsapp",
        styleDigest: "none",
        text: "Running late",
        to: "Mai",
      },
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Tell Mai you are late?",
      title: "Answer Mai",
    });
    const { cardVersion, ref } = JSON.parse(
      (await askTyped(app)).content[0]?.text ?? "{}"
    );
    const of = (id: string) =>
      agentQuestionsNow(new Date(), {
        includeOwnerComposedMessages: true,
      }).find((d) => d.id === id);
    // Asked, it contests and waits on nothing, and withdraws nothing.
    expect(of(ref)?.state).toBe("open");
    expect(of(ref)?.contests).toBeUndefined();
    expect(of(agentCard.id)?.state).toBe("open");
    await call(
      "answer_request_for_owner",
      { cardVersion, options: ["send"], ref },
      app
    );
    expect(sends).toHaveBeenCalledTimes(1);
    expect(of(agentCard.id)).toMatchObject({
      state: "withdrawn",
      withdrawn: {
        replacedBy: ref,
        why: "he sent a newer draft into its chat instead",
      },
    });
  }
);
for (const asker of ["planner", OWNER_ASKER]) {
  test(`typed-preempts-at-answer: a card of ${asker}'s asked while his typed card's send runs in the chat waits on it, never throws`, async () => {
    const now = new Date();
    const typed = await submitOwnerRequest(
      OWNER_ASKER,
      typedRequestOf({ draft: typedDraft, name: "Mai Tran" }, now),
      now,
      readChat,
      { seenUpTo: cursorAt(now), typed: true }
    );
    // His Send, its send still running: answered, no `sent` line yet.
    appendFileSync(
      OWNER_REQUESTS,
      `${JSON.stringify({ at: now.toISOString(), id: typed.id, kind: "answered", options: ["send"], schemaVersion: OWNER_REQUESTS_VERSION, via: "connector" })}\n`
    );
    const card = await submitOwnerRequest(
      asker,
      {
        context: "A made-up reason to ask.",
        deadline: new Date(now.getTime() + DAY).toISOString(),
        draft: {
          channel: "whatsapp",
          styleDigest: "none",
          text: "Running late",
          to: CHAT,
        },
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "wait", label: "Wait" },
        ],
        question: "Tell Mai you are late?",
        title: "Answer Mai",
      },
      now,
      readChat
    );
    expect(agentQuestionsNow(now).find((d) => d.id === card.id)).toMatchObject({
      contests: typed.id,
      state: "waiting",
    });
  });
}

test("his typed card never takes the place of the main session's card past its deadline, nor lapses for one", async () => {
  const base = clocks.clock();
  const past = new Date(base.getTime() + 2 * HOUR);
  const main = await submitOwnerRequest(
    OWNER_ASKER,
    {
      context: "A made-up reason to ask.",
      deadline: new Date(base.getTime() + HOUR).toISOString(),
      draft: {
        channel: "whatsapp",
        styleDigest: "none",
        text: "Running late",
        to: "Mai",
      },
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Tell Mai you are late?",
      title: "Answer Mai",
    },
    base
  );
  const now = new Date(base.getTime() + 90 * 60_000);
  const typed = await submitOwnerRequest(
    OWNER_ASKER,
    typedRequestOf({ draft: typedDraft, name: "Mai Tran" }, now),
    now,
    readChat,
    { seenUpTo: cursorAt(now), typed: true }
  );
  const all = agentQuestionsNow(past, { includeOwnerComposedMessages: true });
  expect(all.find((d) => d.id === main.id)?.supersededBy).toBeUndefined();
  expect(all.find((d) => d.id === typed.id)?.state).toBe("open");
});

const bubblesDraft = {
  bubbles: ["Hi Mai", "On my way", "5 min"],
  channel: "whatsapp",
  styleDigest: "none",
  to: CHAT,
};

test("hand-edit-one-call: his phone's `edit: {bubbles}` changing several bubbles is one call, answered with the same ref, still open", async () => {
  const { cardVersion, ref } = JSON.parse(
    (
      await call(
        "submit_request_for_owner",
        { typed: { draft: bubblesDraft, seenUpTo: SEEN } },
        PHONE
      )
    ).content[0]?.text ?? "{}"
  );
  const edited = await call(
    "answer_request_for_owner",
    {
      cardVersion,
      edit: {
        bubbles: [
          { i: 0, text: "Hi Mai!" },
          { i: 2, text: "10 min" },
        ],
      },
      ref,
    },
    PHONE
  );
  expect(edited.isError, edited.content[0]?.text).toBe(false);
  const answer = JSON.parse(edited.content[0]?.text ?? "{}");
  expect(answer).toMatchObject({
    changed: { state: "open" },
    kind: "edited",
    ref,
  });
  expect(readAll().get(answer.ref)?.draft?.bubbles).toEqual([
    "Hi Mai!",
    "On my way",
    "10 min",
  ]);
  expectWire("answer_request_for_owner_edited", answer, true);
});

test("bubbles-card-shown-whole: an agent's card with bubbles is asked, every bubble kept and no `text`", async () => {
  const card = await submitOwnerRequest("planner", {
    context: "A made-up reason to ask.",
    deadline: new Date(clocks.clock().getTime() + DAY).toISOString(),
    draft: { ...bubblesDraft, translations: ["Hi Mai", "On my way", "5 min"] },
    options: [
      { id: "send", label: "Send it", outgoing: true },
      { id: "wait", label: "Wait" },
    ],
    question: "Tell Mai you are on your way?",
    title: "Answer Mai",
  });
  const asked = agentQuestionsNow(new Date()).find((d) => d.id === card.id);
  expect(asked?.state).toBe("open");
  expect(asked?.draft?.bubbles).toEqual(bubblesDraft.bubbles);
  expect(asked?.draft?.text).toBeUndefined();
});

test("revise-from-phone-wire: his phone's `revise` on an agent's draft card is answered `revising`, the card still open", async () => {
  const card = await submitOwnerRequest("planner", {
    context: "A made-up reason to ask.",
    deadline: new Date(clocks.clock().getTime() + DAY).toISOString(),
    draft: bubblesDraft,
    options: [
      { id: "send", label: "Send it", outgoing: true },
      { id: "wait", label: "Wait" },
    ],
    question: "Tell Mai you are on your way?",
    title: "Answer Mai",
  });
  const asked = agentQuestionsNow(new Date()).find((d) => d.id === card.id);
  if (!asked) {
    throw new Error(`expected open card ${card.id}`);
  }
  const revised = await call(
    "answer_request_for_owner",
    {
      cardVersion: await readSubmittedRequestVersion(asked),
      ref: card.id,
      revise: "Shorter",
    },
    PHONE
  );
  expect(revised.isError, revised.content[0]?.text).toBe(false);
  const answer = JSON.parse(revised.content[0]?.text ?? "{}");
  expect(answer).toMatchObject({ kind: "revising", ref: card.id });
  expect(readAll().get(card.id)?.revision?.words).toBe("Shorter");
  expect(
    agentQuestionsNow(new Date()).find((d) => d.id === card.id)?.state
  ).toBe("open");
  expectWire("answer_request_for_owner_revising", answer, true);
});

test("revise-names-the-card-version: his change on a card edited since he saw it is refused `card_moved`; the version he saw is asked; none named is refused", async () => {
  const card = await submitOwnerRequest("planner", {
    context: "A made-up reason to ask.",
    deadline: new Date(clocks.clock().getTime() + DAY).toISOString(),
    draft: bubblesDraft,
    options: [
      { id: "send", label: "Send it", outgoing: true },
      { id: "wait", label: "Wait" },
    ],
    question: "Tell Mai you are on your way?",
    title: "Answer Mai",
  });
  const asked = agentQuestionsNow(new Date()).find((d) => d.id === card.id);
  if (!asked) {
    throw new Error(`expected open card ${card.id}`);
  }
  const versionBefore = await readSubmittedRequestVersion(asked);
  // His hand edit elsewhere keeps the ref and moves its version.
  const edited = await call(
    "answer_request_for_owner",
    {
      cardVersion: versionBefore,
      edit: { bubbles: [{ i: 0, text: "Hi Mai!" }] },
      ref: card.id,
    },
    PHONE
  );
  expect(edited.isError, edited.content[0]?.text).toBe(false);
  const { cardVersion: now } = JSON.parse(edited.content[0]?.text ?? "{}");
  expect(now).not.toBe(versionBefore);
  const stale = await call(
    "answer_request_for_owner",
    { cardVersion: versionBefore, ref: card.id, revise: "Shorter" },
    PHONE
  );
  expect(stale.isError).toBe(true);
  expect(stale.content[0]?.text).toBe(STALE_OWNER_REQUEST);
  expect(readAll().get(card.id)?.revision).toBeUndefined();
  const current = await call(
    "answer_request_for_owner",
    { cardVersion: now, ref: card.id, revise: "Shorter" },
    PHONE
  );
  expect(current.isError, current.content[0]?.text).toBe(false);
  expect(readAll().get(card.id)?.revision?.words).toBe("Shorter");
  const unnamed = await call(
    "answer_request_for_owner",
    { ref: card.id, revise: "Warmer" },
    PHONE
  );
  expect(unnamed.isError).toBe(true);
  expect(unnamed.content[0]?.text).toBe(STALE_OWNER_REQUEST);
  expect(readAll().get(card.id)?.revision?.words).toBe("Shorter");
});

test("edit-as-is-answers-returned-ref: `edit` takes only `{bubbles}`; a string edit is refused", async () => {
  const { cardVersion, ref } = JSON.parse(
    (await askTyped(PHONE)).content[0]?.text ?? "{}"
  );
  const plain = await call(
    "answer_request_for_owner",
    { cardVersion, edit: "On my way!", ref },
    PHONE
  );
  expect(plain.isError).toBe(true);
  const edited = await call(
    "answer_request_for_owner",
    { cardVersion, edit: { bubbles: [{ i: 0, text: "On my way!" }] }, ref },
    PHONE
  );
  expect(edited.isError, edited.content[0]?.text).toBe(false);
  const answer = JSON.parse(edited.content[0]?.text ?? "{}");
  expect(answer.kind).toBe("edited");
  expect(readAll().get(answer.ref)?.draft?.text).toBe("On my way!");
});

test("multi-bubble-remainder-never-resends: a bubble run stopped after 1 of 3 answers `stopped` with the remainder card's ref", async () => {
  const { cardVersion, ref } = JSON.parse(
    (
      await call(
        "submit_request_for_owner",
        { typed: { draft: bubblesDraft, seenUpTo: SEEN } },
        PHONE
      )
    ).content[0]?.text ?? "{}"
  );
  sends.mockRejectedValue(
    Object.assign(
      mayHaveGone(
        "1 of its 3 parts were sent, the next was not sent (someone wrote in Mai Tran since this draft was written)"
      ),
      {
        sentIds: ["$ev1"],
        stopped: { of: 3, sent: 1, why: "Mai Tran wrote since" },
      }
    )
  );
  const r = await call(
    "answer_request_for_owner",
    { cardVersion, options: ["send"], ref },
    PHONE
  );
  expect(r.isError, r.content[0]?.text).toBe(false);
  const answer = JSON.parse(r.content[0]?.text ?? "{}");
  const remainder = [...readAll().values()].find((d) => d.remainderOf === ref);
  expect(answer.stopped).toEqual({
    of: 3,
    remainder: remainder?.id,
    remainderCardVersion: expect.stringMatching(CARD_VERSION_HEX),
    sent: 1,
    why: "Mai Tran wrote since",
  });
  expect(remainder?.draft?.bubbles).toEqual(["On my way", "5 min"]);
  expectWire("answer_request_for_owner_stopped", answer, true);
});

test("in-chat-send: only his phone's `life/fromChat` sends Life's draft unchecked; without it, and from another app on his token that claims it, the send is checked; his own edit of it goes unchecked from his phone alone", async () => {
  using sent = spyOn(draftSend, "sendDraft").mockResolvedValue(["$ev1"]);
  const checkedOf = async (
    over: Record<string, unknown>,
    fromChat?: true,
    isEdited = false
  ) => {
    rmSync(OWNER_REQUESTS, { force: true });
    sent.mockClear();
    const { id } = await submitOwnerRequest(
      "planner",
      {
        context: "A made-up reason to ask.",
        deadline: new Date(Date.now() + DAY).toISOString(),
        draft: { ...typedDraft, styleDigest: "none" },
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "wait", label: "Wait" },
        ],
        question: "Tell Mai you are close?",
        title: "Answer Mai",
      },
      undefined,
      readChat
    );
    if (isEdited) {
      await editDraftByHand(id, { bubbles: [{ i: 0, text: "Nearly there" }] });
    }
    const card = readAll().get(id);
    if (!card) {
      throw new Error("no card");
    }
    const r = await call(
      "answer_request_for_owner",
      {
        cardVersion: await readSubmittedRequestVersion(card),
        options: ["send"],
        ref: id,
      },
      over,
      fromChat === undefined ? {} : { "life/fromChat": fromChat }
    );
    expect(r.isError, r.content[0]?.text).toBe(false);
    return sent.mock.calls[0]?.[2]?.isChatChecked;
  };
  expect(await checkedOf(PHONE, true)).toBe(false);
  expect(await checkedOf(PHONE)).toBe(true);
  expect(await checkedOf(PLAIN, true)).toBe(true);
  expect(await checkedOf(PHONE, undefined, true)).toBe(false);
  expect(await checkedOf(PLAIN, true, true)).toBe(true);
});

/** Tool `name`'s short line and its tool page. */
const saysOfTool = (name: string): readonly [string, string | undefined] => {
  const t = CONNECTOR_TOOLS.find((tool) => tool.name === name);
  return t === undefined ? ["", undefined] : saysOf(t.says);
};

describe("connector-answer-says-names-card-version", () => {
  it("names `cardVersion` in answer_request_for_owner's line and both tools' pages", () => {
    const [answerLine, answerPage] = saysOfTool("answer_request_for_owner");
    const [, pendingPage] = saysOfTool("read_pending_owner_requests");
    expect(
      [answerLine, answerPage, pendingPage].map((t) =>
        t?.includes("`cardVersion`")
      )
    ).toStrictEqual([true, true, true]);
  });

  it("refuses an acting answer without it, and sends with it", async () => {
    const { cardVersion, ref } = JSON.parse(
      (await askTyped(PHONE)).content[0]?.text ?? "{}"
    );
    const without = await call(
      "answer_request_for_owner",
      { options: ["send"], ref },
      PHONE
    );
    expect(without.content[0]?.text).toBe(STALE_OWNER_REQUEST);
    expect(sends).not.toHaveBeenCalled();
    const sent = await call(
      "answer_request_for_owner",
      { cardVersion, options: ["send"], ref },
      PHONE
    );
    expect(sent.isError).toBe(false);
  });
});

test.each([PHONE, MAC])(
  "%j: only a paired owner app approving the exact edit may send it, once, without displacing another draft",
  async (app) => {
    const propose = (draft: MessageDraft) =>
      submitOwnerRequest("planner", {
        context: "A made-up reason to ask.",
        deadline: new Date(clocks.clock().getTime() + DAY).toISOString(),
        draft,
        options: [
          { id: "send", label: "Approve edit", outgoing: true },
          { id: "wait", label: "Wait" },
        ],
        question: "Correct the time?",
        title: "Correct the time",
      });
    const other = await propose({ ...typedDraft, styleDigest: "none" });
    const card = await propose({
      ...typedDraft,
      text: "At seven",
      replacesMessage: "mine",
      styleDigest: "none",
    });
    const asked = agentQuestionsNow(new Date()).find((d) => d.id === card.id);
    if (!asked) throw new Error("Missing proposal");
    const args = {
      ref: card.id,
      cardVersion: await readSubmittedRequestVersion(asked),
      options: ["send"],
    };
    const approve = { ...args, approvedEdit: "mine" };
    for (const [payload, claims] of [
      [approve, PLAIN],
      [args, app],
      [{ ...args, approvedEdit: "other" }, app],
    ] as const) {
      const result = await call("answer_request_for_owner", payload, claims);
      expect(result.content[0]?.text).toContain("approve this edit");
    }
    expect(sends).not.toHaveBeenCalled();
    const result = await call("answer_request_for_owner", approve, app);
    expect(result.isError, result.content[0]?.text).toBe(false);
    await call("answer_request_for_owner", approve, app);
    expect(sends).toHaveBeenCalledTimes(1);
    expect(
      agentQuestionsNow(new Date()).find((d) => d.id === other.id)?.state
    ).toBe("open");
  }
);
test("paired-agent-withdraw-refuses-owner-steered: a paired external agent cannot withdraw a card he hand-edited", async () => {
  const asked = await call(
    "submit_request_for_owner",
    {
      ask: "Send this message to Mai",
      context: "A made-up reason to ask.",
      deadline: new Date(clocks.clock().getTime() + DAY).toISOString(),
      draft: { ...typedDraft, styleDigest: "none" },
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      push: "none",
      question: "Send this?",
      recommended: "send",
      title: "Send draft",
    },
    AGENT
  );
  expect(asked.isError, asked.content[0]?.text).toBe(false);
  const parsed: unknown = JSON.parse(asked.content[0]?.text ?? "{}");
  const id =
    typeof parsed === "object" &&
    parsed !== null &&
    "id" in parsed &&
    typeof parsed.id === "string"
      ? parsed.id
      : undefined;
  if (id === undefined) throw new Error("Missing paired agent card id");
  const current = agentQuestionsNow(new Date()).find((d) => d.id === id);
  if (!current) throw new Error("Missing paired agent card");
  const edited = await call(
    "answer_request_for_owner",
    {
      cardVersion: await readSubmittedRequestVersion(current),
      edit: { bubbles: [{ i: 0, text: "Owner edited text" }] },
      ref: id,
    },
    PHONE
  );
  expect(edited.isError, edited.content[0]?.text).toBe(false);
  const withdrawn = await call(
    "submit_request_for_owner",
    { why: "no longer needed", withdraw: id },
    AGENT
  );
  expect(withdrawn.isError).toBe(true);
  expect(withdrawn.content[0]?.text).toContain(
    "own edits or a pending change request"
  );
  expect(agentQuestionsNow(new Date()).find((d) => d.id === id)?.state).toBe(
    "open"
  );
});

test("connector-caller-own-open-cards: an outside connector client stamps callerClient and sees only its own open cards when it next asks", async () => {
  const clientA = { agent: undefined, client_id: "coding-client-a" };
  const clientB = { agent: undefined, client_id: "coding-client-b" };
  const deadline = new Date(clocks.clock().getTime() + DAY).toISOString();
  const baseCard = (title: string) => ({
    ask: `Decide ${title}`,
    context: "A made-up choice for testing.",
    deadline,
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
    push: "none",
    question: `Proceed with ${title}?`,
    recommended: "yes",
    title,
  });

  const SubmitReply = z.object({
    id: z.string(),
    ownOpenCards: z
      .array(
        z.object({
          age: z.string(),
          id: z.string(),
          pastDeadline: z.boolean(),
          title: z.string(),
        })
      )
      .optional(),
  });
  const parseResult = (res: { content: { text: string }[] }) =>
    SubmitReply.parse(JSON.parse(res.content[0]?.text ?? "{}"));

  const firstA = await call(
    "submit_request_for_owner",
    baseCard("Alpha"),
    clientA
  );
  expect(firstA.isError, firstA.content[0]?.text).toBe(false);
  const parsedFirstA = parseResult(firstA);
  expect(parsedFirstA.ownOpenCards).toBeUndefined();

  const firstB = await call(
    "submit_request_for_owner",
    baseCard("Beta"),
    clientB
  );
  expect(firstB.isError, firstB.content[0]?.text).toBe(false);
  const parsedFirstB = parseResult(firstB);
  // Client B does not see Client A's card.
  expect(parsedFirstB.ownOpenCards).toBeUndefined();

  const secondA = await call(
    "submit_request_for_owner",
    baseCard("Gamma"),
    clientA
  );
  expect(secondA.isError, secondA.content[0]?.text).toBe(false);
  const parsedSecondA = parseResult(secondA);
  expect(parsedSecondA.ownOpenCards).toHaveLength(1);
  expect(parsedSecondA.ownOpenCards?.[0]).toMatchObject({
    id: parsedFirstA.id,
    pastDeadline: false,
    title: "Alpha",
  });
  expect(typeof parsedSecondA.ownOpenCards?.[0]?.age).toBe("string");
  expect(
    agentQuestionsNow(new Date()).find((d) => d.id === parsedFirstA.id)
      ?.callerClient
  ).toBe("coding-client-a");

  // D5: submit_request_for_owner help mentions read_life_status before asking to try a fix/release on a device.
  const submitDef = CONNECTOR_TOOLS.find(
    (t) => t.name === "submit_request_for_owner"
  );
  const [, submitPage] = saysOf(submitDef?.says ?? "");
  expect(submitPage).toContain("read_life_status");
});
