import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

import { DAY } from "../../core/clock";
import { sha256Of } from "../../core/hash";
import { OWNER_ASKER } from "../../core/life-names";
import { ASK_FILES_DIR, askFilePathOf } from "../../memory/asks/review-files";
import type { StoredReviewFile } from "../../memory/asks/review-files";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import * as draftSend from "../../memory/owner-requests/draft-send";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { storedCardVersionNow } from "../../test-data/card-version";
import * as openRequests from "../open-requests/open-requests";
import { sendCardOnHisAsk } from "./send-on-his-ask";

// Made-up people, chats and ids throughout. Send on his ask (the owner's ruling of 21 Dec 2026): the main session's
// card is answered at once through the one answer door, unless code says it waits for his Send.

const KIT = "person:kit_moreau";
const draft = { channel: "whatsapp", text: "On my way, 10 minutes", to: "Kit" };
/** The chat as Life resolves it when the card is asked: a stored draft's `to` is the chat's name, never a person ref. */
const readChat = () =>
  Promise.resolve({
    ...draft,
    chat: "155@s.whatsapp.net",
    to: "Kit Moreau (WA) (155@s.whatsapp.net)",
  });
const ownerCard = (replacesMessage?: string) =>
  submitOwnerRequest(
    OWNER_ASKER,
    {
      context: "He asked to tell Kit he is on his way.",
      deadline: new Date(Date.now() + DAY).toISOString(),
      draft: { ...draft, replacesMessage },
      onSilence: "wait",
      options: [
        { id: "send", label: "Send", outgoing: true as const },
        { id: "wait", label: "Don't send" },
      ],
      question: "Send this to Kit?",
      title: "Tell Kit",
    },
    undefined,
    async () => ({ ...(await readChat()), replacesMessage }),
    { silent: true }
  );
/** People who know the chat's handle as Kit, settled unless `isGuess`; `resolve` sees the handle the chat holds. */
const peopleOf =
  (who: string | null = KIT, isGuess = false) =>
  () =>
    Promise.resolve({ isGuess: () => isGuess, resolve: () => who });
const call = {
  reader: { clientId: "test", kind: "app" as const },
  report: () => undefined,
};

// Nothing leaves in a test: the one draft send records each call instead.
const sends = spyOn(draftSend, "sendDraft");
// The open requests as his app reads it, as the other answer tests read it: the open card with its stored version.
const readOpen = openRequests.readOpenRequestForOwner;
const open = spyOn(openRequests, "readOpenRequestForOwner").mockImplementation(
  async (ref) => ({
    ...(await readOpen(ref)),
    cardVersion: storedCardVersionNow(ref),
  })
);
beforeEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
  sends.mockClear();
  sends.mockImplementation(() => Promise.resolve(["$ev1"]));
});
afterAll(() => {
  open.mockRestore();
  sends.mockRestore();
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
});

const instruct = (effect: "ask-before-send" | "send-on-ask", about: string) =>
  appendOwnerInstruction({
    about,
    effect,
    said: `${effect} for ${about}`,
    scope: about,
    text: `${effect} for ${about}`,
  });

test("no instruction, a settled 1:1 recipient: answered at once via `ask`, sent once, silent (never pushed)", async () => {
  const asked = await ownerCard();
  expect(readAll().get(asked.id)?.delivered?.silent).toBe(true);
  const r = await sendCardOnHisAsk(asked, call, peopleOf());
  expect(r.answered).toBe(true);
  expect(sends).toHaveBeenCalledTimes(1);
  expect(readAll().get(asked.id)?.answer).toMatchObject({
    options: ["send"],
    via: "ask",
  });
});

test("send-now-is-checked: a send on his ask checks that no one wrote since, his phone's call too", async () => {
  await sendCardOnHisAsk(
    await ownerCard(),
    { ...call, isHisPhone: true },
    peopleOf()
  );
  expect(sends.mock.calls[0]?.[2]).toMatchObject({ isChatChecked: true });
});

test("his Always ask before sending on the person, read through the resolved chat: nothing sent, the card stays open", async () => {
  instruct("ask-before-send", KIT);
  const asked = await ownerCard();
  const r = await sendCardOnHisAsk(asked, call, peopleOf());
  expect(r).toEqual({
    answered: false,
    why: "he asked to approve each message here himself (Always ask before sending).",
  });
  expect(sends).not.toHaveBeenCalled();
  expect(readAll().get(asked.id)?.answer).toBeUndefined();
});

test("even an explicit send leaves an edit open for phone approval", async () => {
  const asked = await ownerCard("mine");
  expect((await sendCardOnHisAsk(asked, call, peopleOf())).answered).toBe(
    false
  );
  expect(sends).not.toHaveBeenCalled();
  expect(readAll().get(asked.id)?.answer).toBeUndefined();
});

test("Always ask on everything, then Send when I ask on the person: the narrower line wins, sent", async () => {
  instruct("ask-before-send", "all");
  instruct("send-on-ask", KIT);
  const asked = await ownerCard();
  expect((await sendCardOnHisAsk(asked, call, peopleOf())).answered).toBe(true);
  expect(sends).toHaveBeenCalledTimes(1);
});

test("Always ask on everything alone: held", async () => {
  instruct("ask-before-send", "all");
  const asked = await ownerCard();
  expect((await sendCardOnHisAsk(asked, call, peopleOf())).answered).toBe(
    false
  );
  expect(sends).not.toHaveBeenCalled();
});

test("a recipient Life only guesses, or can't tell: held for his confirmation", async () => {
  const guessed = await ownerCard();
  const asGuess = await sendCardOnHisAsk(guessed, call, peopleOf(KIT, true));
  expect(asGuess.answered).toBe(false);
  expect("why" in asGuess && asGuess.why).toContain("only guesses");
  rmSync(OWNER_REQUESTS, { force: true });
  const unknown = await ownerCard();
  const asUnknown = await sendCardOnHisAsk(unknown, call, peopleOf(null));
  expect(asUnknown.answered).toBe(false);
  expect("why" in asUnknown && asUnknown.why).toContain("can't tell");
  expect(sends).not.toHaveBeenCalled();
});

test("a proof-bound draft stays open for inspection on sendNow and refuses via ask", async () => {
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEvgAAAABJRU5ErkJggg==",
    "base64"
  );
  mkdirSync(ASK_FILES_DIR, { recursive: true });
  const tempPath = `${ASK_FILES_DIR}/tmp-send-now-proof.png`;
  writeFileSync(tempPath, bytes);
  const sha256 = await sha256Of(tempPath);
  rmSync(tempPath, { force: true });
  const id = `file_${sha256}`;
  const path = askFilePathOf(id);
  writeFileSync(path, bytes);
  const proof: StoredReviewFile = {
    id,
    mime: "image/png",
    name: "proof.png",
    sha256,
    size: bytes.length,
  };
  try {
    const asked = await submitOwnerRequest(
      OWNER_ASKER,
      {
        context: "He asked to send the approved proof confirmation.",
        deadline: new Date(Date.now() + DAY).toISOString(),
        draft,
        onSilence: null,
        options: [
          { id: "send", label: "Send", outgoing: true as const },
          { icon: "drop", id: "wait", label: "Don't send" },
        ],
        question: "Send this to Kit?",
        reviewFiles: [{ file: proof.id, name: proof.name }],
        title: "Tell Kit",
      },
      undefined,
      readChat,
      { resolveReviewFiles: () => Promise.resolve([proof]), silent: true }
    );
    const res = await sendCardOnHisAsk(asked, call, peopleOf());
    expect(res.answered).toBe(false);
    expect("why" in res && res.why).toContain("review files");
    expect(sends).not.toHaveBeenCalled();
    expect(readAll().get(asked.id)?.answer).toBeUndefined();
    await expect(
      answerSubmittedRequest(asked.id, ["send"], undefined, { via: "ask" })
    ).rejects.toThrow("review files");
  } finally {
    rmSync(path, { force: true });
  }
});

test("a session's `bun life` answer still never sends", async () => {
  const asked = await ownerCard();
  await expect(
    answerSubmittedRequest(asked.id, ["send"], undefined, { via: "session" })
  ).rejects.toThrow("a draft is sent only on his own answer");
  expect(sends).not.toHaveBeenCalled();
});
