import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";
import { DAY, MIN } from "../../core/clock";
import {
  DECISION_ANSWERED,
  DECISION_REVISION_ASKED,
  DECISION_WITHDRAWN,
  ownerRequestCursorOf,
  pollOwnerRequests,
} from "../../events/events";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import { askRevision } from "../../memory/owner-requests/owner-request-revision";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { DECISIONS } from "../../memory/owner-requests/submitted-request-events";
import { REVISION_WAIT } from "../../memory/owner-requests/submitted-request-state";
import { submittedRequestOf } from "../../memory/owner-requests/submitted-request-summary";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";

// Regression case (4 Dec 2026, made-up names): a paired agent's card held a French draft to a supplier; he asked for
// it in Thai. His words went to Ask Life, a second card appeared elsewhere in his list and the French one stayed up.
// Now his "Change something…" goes to the card's own asker and its revision takes the card's place at once.

const START = new Date("2026-12-04T09:55:00Z");
const AGENT = "outcome-agent";
const draft = {
  channel: "whatsapp",
  styleDigest: "none",
  text: "Bonjour Niran, ...",
  to: "Niran",
};
const read = () =>
  Promise.resolve({ ...draft, chat: "166@s.whatsapp.net", to: "Niran Stone" });
const card = (asker: string, more: object = {}) =>
  submitOwnerRequest(
    asker,
    {
      ask: "Send the deposit message",
      context: "The supplier quoted a deposit without VAT.",
      deadline: new Date(START.getTime() + DAY).toISOString(),
      draft,
      onSilence: null,
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "no", label: "No" },
      ],
      question: "Send this to Niran?",
      recommended: "send",
      title: "Stone deposit: settle on the quote",
      ...more,
    } as never,
    undefined,
    read
  );
const at = (minutes: number) => new Date(START.getTime() + minutes * MIN);

beforeEach(() => {
  rmSync(DECISIONS, { force: true });
  setSystemTime(START);
});
afterEach(() => {
  rmSync(DECISIONS, { force: true });
  setSystemTime();
});

test("his change goes to the card's own asker, and its revision takes the card's place at once", async () => {
  const cursor = ownerRequestCursorOf(START);
  const { id } = await card(AGENT);
  setSystemTime(at(1));
  const revisionWords = "In Thai, please: it's not my decision";
  askRevision(id, revisionWords);

  // The card stays, being redone: his Send waits for the new draft.
  const now = agentQuestionsNow().find((d) => d.id === id);
  expect(now?.state).toBe("open");
  expect(submittedRequestOf(now as never).revision).toMatchObject({
    state: "redoing",
    words: revisionWords,
  });
  expect(() => answerSubmittedRequest(id, ["send"])).toThrow(
    "change its draft"
  );

  // Its asker hears his words, and only its asker.
  setSystemTime(at(2));
  const revisions = (agent: string) =>
    pollOwnerRequests(DECISION_REVISION_ASKED, cursor, agent).events;
  const heard = revisions(AGENT);
  expect(heard.map((e) => e.data.revision?.words)).toEqual([revisionWords]);
  expect(revisions("another-agent")).toEqual([]);

  // Another asker can't revise it; its own asker does, in its place.
  await expect(
    card("another-agent", { changed: ["edit:words"], revises: id })
  ).rejects.toThrow("no open card of yours");
  const revised = (
    await card(AGENT, {
      changed: ["edit:words"],
      draft: { ...draft, text: "สวัสดีครับ ..." },
      revises: id,
    })
  ).id;
  const all = agentQuestionsNow();
  const old = all.find((d) => d.id === id);
  const next = all.find((d) => d.id === revised);
  expect(old?.withdrawn?.replacedBy).toBe(revised);
  expect(next?.state).toBe("open");
  // Same place in his list, his words shown with it, and no second card into the chat.
  expect(next?.at).toBe(old?.at);
  expect(submittedRequestOf(next as never).revised?.words).toBe(revisionWords);
  expect(all.filter((d) => d.state === "open")).toHaveLength(1);
  // Its own revision is no withdrawal its asker must hear.
  expect(
    pollOwnerRequests(DECISION_WITHDRAWN, cursor, AGENT).events.map(
      (e) => e.data.id
    )
  ).toEqual([]);
});

test("with no revision in 10 minutes the card shows not changed and his Send is back", async () => {
  const { id } = await card(AGENT);
  askRevision(id, "Shorter");
  setSystemTime(at(11));
  const d = agentQuestionsNow().find((x) => x.id === id);
  expect(submittedRequestOf(d as never).revision?.state).toBe("not_changed");
  // His Send is no longer refused for the revision (here it fails further on: no bridge in a test).
  const sent = await Promise.try(() =>
    answerSubmittedRequest(id, ["send"])
  ).then(
    () => "",
    (e: Error) => e.message
  );
  expect(sent).not.toContain("change its draft");
});

// Regression case (5 Dec 2026 review, made-up names): his answer landed after his "Change something…"; the late
// revision was refused as "no open card of yours", so its agent never told him his change wasn't made.
test("a revision that comes after he answered says he already answered it", async () => {
  const { id } = await card(AGENT);
  askRevision(id, "Warmer");
  setSystemTime(at(REVISION_WAIT / MIN + 1));
  await answerSubmittedRequest(id, ["no"]);
  await expect(
    card(AGENT, { changed: ["edit:words"], revises: id })
  ).rejects.toThrow(`he already answered ${id}`);
});

test("a card no agent asked can't be sent back to one", async () => {
  const own = (await card("owner")).id;
  expect(() => askRevision(own, "Warmer")).toThrow("no agent asked it");
});

test("an agent can't swap a card he never asked to change", async () => {
  const { id } = await card(AGENT);
  await expect(
    card(AGENT, { changed: ["edit:words"], revises: id })
  ).rejects.toThrow("no open card of yours he asked to change");
});

test("his change of a card that merged another agent's is heard by its own asker alone", async () => {
  const cursor = ownerRequestCursorOf(START);
  const held = await card(AGENT);
  const other = await card("another-agent");
  setSystemTime(at(1));
  const merged = await card(AGENT, { merges: other.id });
  expect(held.id).not.toBe(merged.id);
  askRevision(merged.id, "In Thai, please");
  setSystemTime(at(2));
  expect(
    pollOwnerRequests(DECISION_REVISION_ASKED, cursor, AGENT).events
  ).toHaveLength(1);
  expect(
    pollOwnerRequests(DECISION_REVISION_ASKED, cursor, "another-agent").events
  ).toEqual([]);
  // Its revision settles for both: the merged card's asker still hears his answer.
  const revised = await card(AGENT, {
    changed: ["edit:words"],
    revises: merged.id,
  });
  await answerSubmittedRequest(revised.id, ["no"]);
  setSystemTime(at(3));
  expect(
    pollOwnerRequests(DECISION_ANSWERED, cursor, "another-agent").events.map(
      (e) => e.data.id
    )
  ).toEqual([revised.id]);
});
