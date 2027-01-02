import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY, MIN } from "../../core/clock";
import {
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_DRAFT_EDITED,
  OWNER_REQUEST_REVISION_ASKED,
  OWNER_REQUEST_WITHDRAWN,
  ownerRequestCursorOf,
  pollOwnerRequests,
} from "../../events/events";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import {
  askRevision,
  stopRevision,
} from "../../memory/needs-owner/owner-request-revision";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { submittedRequestOf } from "../../memory/needs-owner/submitted-request-summary";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { REVISION_WAIT } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { readPendingOwnerRequests } from "./open-requests";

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
    },
    undefined,
    read
  );
const at = (minutes: number) => new Date(START.getTime() + minutes * MIN);

beforeEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  setSystemTime(START);
});
afterEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  setSystemTime();
});

test("his change goes to the card's own asker, and its revision takes the card's place at once", async () => {
  const cursor = ownerRequestCursorOf(START);
  const { id } = await card(AGENT);
  setSystemTime(at(1));
  const revisionWords = "In Thai, please: it's not my request";
  await askRevision(id, revisionWords);

  // The card stays, being redone: his Send waits for the new draft.
  const now = agentQuestionsNow().find((d) => d.id === id);
  expect(now?.state).toBe("open");
  if (now === undefined) {
    throw new Error("Expected open card");
  }
  expect(submittedRequestOf(now).revision).toMatchObject({
    state: "redoing",
    words: revisionWords,
  });
  expect(() => answerSubmittedRequest(id, ["send"])).toThrow(
    "change its draft"
  );

  // Its asker hears his words, and only its asker.
  setSystemTime(at(2));
  const revisions = (agent: string) =>
    pollOwnerRequests(OWNER_REQUEST_REVISION_ASKED, cursor, agent).events;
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
  if (next === undefined) {
    throw new Error("Expected revised card");
  }
  expect(submittedRequestOf(next).revised?.words).toBe(revisionWords);
  expect(all.filter((d) => d.state === "open")).toHaveLength(1);
  // Its own revision is no withdrawal its asker must hear.
  expect(
    pollOwnerRequests(OWNER_REQUEST_WITHDRAWN, cursor, AGENT).events.map(
      (e) => e.data.id
    )
  ).toEqual([]);
});

test("with no revision in 10 minutes the card shows not changed and his Send is back", async () => {
  const { id } = await card(AGENT);
  await askRevision(id, "Shorter");
  setSystemTime(at(11));
  const d = agentQuestionsNow().find((x) => x.id === id);
  if (d === undefined) {
    throw new Error("Expected open card");
  }
  expect(submittedRequestOf(d).revision?.state).toBe("not_changed");
  // His Send is no longer refused for the revision (here it fails further on: no bridge in a test).
  const sent = await Promise.try(() =>
    answerSubmittedRequest(id, ["send"])
  ).then(
    () => "",
    (e: unknown) => (e instanceof Error ? e.message : String(e))
  );
  expect(sent).not.toContain("change its draft");
});

test("stopped-revision: his Stop keeps the old words, gives his Send back at once and refuses the late change", async () => {
  const { id } = await card(AGENT);
  const versionOf = async () => {
    const res = await readPendingOwnerRequests(50, { his: true });
    return "requestsForOwner" in res
      ? res.requestsForOwner.find((c) => c.ref === id)?.cardVersion
      : undefined;
  };
  const before = await versionOf();
  expect(before).toBeDefined();
  await askRevision(id, "Shorter");
  const sendRefusal = async () => {
    try {
      await answerSubmittedRequest(id, ["send"]);
      return "";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  expect(await sendRefusal()).toContain("change its draft");
  setSystemTime(at(1));
  await stopRevision(id);
  const d = agentQuestionsNow().find((x) => x.id === id);
  expect(d?.state).toBe("open");
  expect(d?.revision).toBeUndefined();
  expect(await versionOf()).toBe(before);
  await expect(
    card(AGENT, { changed: ["edit:words"], revises: id })
  ).rejects.toThrow("no open card of yours he asked to change");
  // The Send goes on to the bridge, which a test has none of.
  expect(await sendRefusal()).not.toContain("change its draft");
  // A change he asks after it is a new one.
  await askRevision(id, "Warmer");
  expect(agentQuestionsNow().find((x) => x.id === id)?.revision?.words).toBe(
    "Warmer"
  );
});

test("cached-requests-revision-wait: the open requests read through its cache shows not changed once the 10 minutes pass, with no file changed", async () => {
  const { id } = await card(AGENT);
  await askRevision(id, "Shorter");
  const revisionOf = async () => {
    const res = await readPendingOwnerRequests(50, { his: true });
    const shown =
      "requestsForOwner" in res
        ? res.requestsForOwner.find((c) => c.ref === id)
        : undefined;
    return shown !== undefined &&
      "revision" in shown &&
      typeof shown.revision === "object" &&
      shown.revision !== null &&
      "state" in shown.revision &&
      typeof shown.revision.state === "string"
      ? shown.revision.state
      : undefined;
  };
  setSystemTime(at(1));
  expect(await revisionOf()).toBe("redoing");
  setSystemTime(at(11));
  expect(await revisionOf()).toBe("not_changed");
});

// Regression case (5 Dec 2026 review, made-up names): his answer landed after his "Change something…"; the late
// revision was refused as "no open card of yours", so its agent never told him his change wasn't made.
test("a revision that comes after he answered says he already answered it", async () => {
  const { id } = await card(AGENT);
  await askRevision(id, "Warmer");
  setSystemTime(at(REVISION_WAIT / MIN + 1));
  await answerSubmittedRequest(id, ["no"]);
  await expect(
    card(AGENT, { changed: ["edit:words"], revises: id })
  ).rejects.toThrow(`he already answered ${id}`);
});

test("a card no agent asked can't be sent back to one", async () => {
  const own = (await card("owner")).id;
  await expect(askRevision(own, "Warmer")).rejects.toThrow("no agent asked it");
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
  await askRevision(merged.id, "In Thai, please");
  setSystemTime(at(2));
  expect(
    pollOwnerRequests(OWNER_REQUEST_REVISION_ASKED, cursor, AGENT).events
  ).toHaveLength(1);
  expect(
    pollOwnerRequests(OWNER_REQUEST_REVISION_ASKED, cursor, "another-agent")
      .events
  ).toEqual([]);
  // Its revision settles for both: the merged card's asker still hears his answer.
  const revised = await card(AGENT, {
    changed: ["edit:words"],
    revises: merged.id,
  });
  await answerSubmittedRequest(revised.id, ["no"]);
  setSystemTime(at(3));
  expect(
    pollOwnerRequests(
      OWNER_REQUEST_ANSWERED,
      cursor,
      "another-agent"
    ).events.map((e) => e.data.id)
  ).toEqual([revised.id]);
});

test('hand-edit-after-change: his edit after his "Change something…" stands at once (his Send goes), the late `revises` is refused, and only its asker hears each edit', async () => {
  const cursor = ownerRequestCursorOf(START);
  const { id } = await card(AGENT);
  setSystemTime(at(1));
  await askRevision(id, "In Thai, please");
  setSystemTime(at(2));
  await editDraftByHand(id, { bubbles: [{ i: 0, text: "สวัสดีครับ" }] });
  setSystemTime(at(3));
  await editDraftByHand(id, { bubbles: [{ i: 0, text: "สวัสดีครับ Niran" }] });
  setSystemTime(at(4));
  const edits = (agent: string) =>
    pollOwnerRequests(OWNER_REQUEST_DRAFT_EDITED, cursor, agent).events;
  expect(edits(AGENT).map((e) => e.eventId)).toEqual([
    `${id}.draft_edited@${at(3).toISOString()}`,
  ]);
  expect(edits("another-agent")).toEqual([]);
  // His change is spent: the revision the agent was making is refused.
  await expect(
    card(AGENT, { changed: ["edit:words"], revises: id })
  ).rejects.toThrow();
  // His Send goes at once, with his words.
  const sent: string[] = [];
  await answerSubmittedRequest(id, ["send"], undefined, {
    deliver: (d: { text?: string }) => {
      sent.push(d.text ?? "");
      return Promise.resolve(["$ev"]);
    },
    via: "connector",
  });
  expect(sent).toEqual(["สวัสดีครับ Niran"]);
});

test("a paired app's own replacement of a plain card comes with no push: no gate reads its cards", async () => {
  const { id } = await card(AGENT, { draft: undefined });
  setSystemTime(at(1));
  const next = await card(AGENT, {
    changed: ["condition"],
    draft: undefined,
    revises: id,
  });
  expect(
    agentQuestionsNow().find((d) => d.id === next.id)?.delivered
  ).toMatchObject({ silent: true, verdict: "deliver" });
});
