import { afterEach, expect, test as it, setSystemTime, spyOn } from "bun:test";
import { rmSync } from "node:fs";

import { openTurn } from "../../agent-service-reads/agent-service-read";
import { toldOnMatterOf } from "../../agent-service-reads/thread-reads";
import { clock, DAY, MIN } from "../../core/clock";
import { setSettings } from "../../core/settings";
import type { Cursor } from "../../memory/asks/draft";
import { cursorAt } from "../../memory/asks/draft";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { withdrawDraftsAnsweredInChat } from "../../memory/needs-owner/answered-himself";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import { askRevision } from "../../memory/needs-owner/owner-request-revision";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import * as draftAsk from "../../memory/owner-requests/draft-ask";
import { CHANGED_DRAFT } from "../../memory/owner-requests/draft-contest";
import * as draftSend from "../../memory/owner-requests/draft-send";
import { deliveryOf } from "../../memory/owner-requests/owner-request-delivery";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { NO_MESSAGE_ACTS } from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import type { MainSessionLine } from "../../wire/main-session-wire";
import { tellAssignment } from "../assignments/assignment-writes";
import { hisDraftChangesOf } from "../assignments/packet-records";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import { ENDS_WORK } from "../registered-agent-tools/registered-agent-tool";
import { refusalOf } from "../registered-agent-tools/turn-refusal";
import {
  advance,
  flush,
  matterView,
  on,
  ownerRequestFields,
  seeding,
  setup,
  started,
  withMatters,
} from "../test-support/test-agent-service";
import { askLife } from "./main-session";
import { hisWordsIn } from "./main-session-turn-state";
import { openEntry } from "./thread-entries";

// The matter's conversation and its draft (plan step 6), replayed on a made-up dispute over a flat's deposit: his words
// reach the matter's worker by id, his asked-for changes reach every redraft, his hand edit is the draft sent as shown,
// and his own reply from his messaging app ends the draft and makes the matter his. Made-up people and chats.

const MATTER = "matter_00000000b6b1";
const STEP = "obs_00000000b6b1";
const CHATS: Record<string, string> = {
  Ana: "100@s.whatsapp.net",
  Ben: "200@s.whatsapp.net",
};
const matter = (): MatterSeed => ({
  at: clock().toISOString(),
  goal: "The deposit is returned",
  id: MATTER,
  matterKey: MATTER,
  primary: { at: clock().toISOString(), ref: "msg:whatsapp|b6b1" },
  title: "Deposit",
});
const view = matterView(MATTER, [STEP]);
/** Ben's made-up WhatsApp chat holding his own reply at `at`, from his messaging app. */
const benChat = (at: Date) =>
  ({
    kind: "chat",
    label: "WhatsApp",
    name: "whatsapp",
    read: () => [
      {
        at: at.toISOString(),
        chat: CHATS.Ben,
        chatName: "Ben",
        fromMe: true,
        id: "b1",
        sender: "me",
        source: "whatsapp",
        text: "Ben, I'll call you",
      },
    ],
    send: {
      block: () => Promise.resolve(undefined),
      holds: (chats: string[]) => chats,
      limitMs: () => 1000,
      refusal: () => Promise.resolve(undefined),
      send: () => Promise.resolve(["$sent"]),
      takes: () => ({
        ...NO_MESSAGE_ACTS,
        file: true,
        mentions: true,
        reaction: true,
        reply: true,
      }),
    },
    onMap: false,
    silentAfter: 0,
  }) as unknown as Descriptor;
const draftCard = (to: string, text: string) => ({
  ...ownerRequestFields("send"),
  context: "A made-up dispute over a flat's deposit.",
  deadline: new Date(clock().getTime() + DAY).toISOString(),
  draft: { channel: "whatsapp", styleDigest: "none", text, to },
  options: [
    { id: "send", label: "Send it", outgoing: true },
    { id: "wait", label: "Wait" },
  ],
  question: `Send this to ${to}?`,
  subject: MATTER,
  title: "Get the deposit back",
});

afterEach(() => {
  rmSync(MATTER_LOG, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
  setSystemTime();
  setSettings({ agentService: null });
});

/** An agent service with one worker on the dispute, no turn of it running (the worker's turns are played by the test). */
async function dispute() {
  const t = setup();
  const id = await started(t.agentService, STEP);
  const s = on(t.agentService, id);
  seeding(t.agentService.db).run(
    "update assignment set matter_id = ? where id = ?",
    [MATTER, s.id]
  );
  seeding(t.agentService.db).run(
    "update turn set ended_at = ? where agent_id = ?",
    [clock().toISOString(), id]
  );
  seedMatterEvents([matter()]);
  const resolved = spyOn(draftAsk, "resolveDraft").mockImplementation(
    (d) => Promise.resolve({ ...d, chat: CHATS[d.to] }) as never
  );
  const ask = (to: string, text: string, isRedraft = false) =>
    withMatters([view], () =>
      submitAgentRequest(t.agentService, on(t.agentService, id), {
        ...draftCard(to, text),
        ...(isRedraft && { changed: ["edit:words"] }),
      } as never)
    );
  return { ...t, ask, id, resolved, s };
}

async function runQuestionDuringDraft(
  agentService: Awaited<ReturnType<typeof dispute>>["agentService"],
  fake: Awaited<ReturnType<typeof dispute>>["fake"],
  firstId: string
) {
  const prevSaid = fake.said.length;
  const questionAsk = {
    files: [
      {
        id: `file_${"a".repeat(64)}`,
        name: "lease.pdf",
        type: "application/pdf",
      },
    ],
    key: "k-question",
    matter: MATTER,
    screen: { open: MATTER },
    words: "What is the status of the deposit?",
  };
  const pendingReply = withMatters([view], () =>
    askLife(agentService, questionAsk, () => undefined)
  );
  for (let i = 0; i < 20 && fake.said.length <= prevSaid; i += 1) {
    await flush();
  }
  const qSaid = fake.said.at(-1);
  fake.hear(qSaid?.ref ?? "", {
    kind: "words",
    text: "Waiting for your approval on the draft to Ana.",
  });
  fake.exit(qSaid?.ref ?? "", true);
  return {
    firstCardState: agentQuestionsNow().find((d) => d.id === firstId)?.state,
    message: qSaid?.message,
    reply: await pendingReply,
  };
}

it("the dispute, replayed: questions never withdraw drafts, explicit edits replace only their card, hand edit and own reply work", async () => {
  const { ask, agentService, fake, id, resolved, s } = await dispute();
  agentService.runtimes = { ...agentService.runtimes, pi: fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });

  agentService.runningMatters = () =>
    Promise.resolve({
      matters: [
        { id: MATTER, name: "Deposit", needsYou: false, status: "running" },
      ],
    });

  // The first draft, to the landlord.
  const first = await ask("Ana", "Hi Ana, when will the deposit come back?");
  advance(MIN);
  const asked = await runQuestionDuringDraft(agentService, fake, first.id);
  expect(asked.message).toContain("What is the status of the deposit?");
  expect(asked.message).toContain("lease.pdf");
  expect(asked.message).toContain(`{"name":"Deposit","open":"${MATTER}"}`);
  expect(asked.message).toContain(`matter \`${MATTER}\``);
  expect(asked.message).not.toContain("must change it");
  expect(asked.reply).toMatchObject({
    kind: "reply",
    text: "Waiting for your approval on the draft to Ana.",
  });
  expect(asked.firstCardState).toBe("open");

  // Explicit revision (`askRevision`) puts only that card in revision; submitting with `revises` replaces only that card.
  await askRevision(first.id, "Mention the inspection photos");
  const e1 = openEntry(agentService.db, {
    key: "k2",
    words: "Mention the inspection photos",
  });
  tellAssignment(agentService, s.id, "Mention the inspection photos", {
    entry: e1,
    kind: "redraft",
    ref: `tell:e:${e1}`,
  });
  advance(MIN);
  const second = await withMatters([view], () =>
    submitAgentRequest(agentService, on(agentService, id), {
      ...draftCard(
        "Ana",
        "Hi Ana, the inspection photos show the flat clean: when will the deposit come back?"
      ),
      changed: ["edit:words"],
      revises: first.id,
    } as never)
  );
  expect(agentQuestionsNow().find((d) => d.id === first.id)?.state).toBe(
    "withdrawn"
  );
  advance(MIN);
  await askRevision(second.id, "And keep it short");
  const e2 = openEntry(agentService.db, {
    key: "k3",
    words: "And keep it short",
  });
  tellAssignment(agentService, s.id, "And keep it short", {
    entry: e2,
    kind: "redraft",
    ref: `tell:e:${e2}`,
  });
  // Every change he asked reaches the next redraft, not only the newest.
  expect(
    toldOnMatterOf(agentService.db, MATTER)
      .filter((t) => t.kind === "redraft")
      .map((t) => t.words)
  ).toEqual(["Mention the inspection photos", "And keep it short"]);
  const third = await withMatters([view], () =>
    submitAgentRequest(agentService, on(agentService, id), {
      ...draftCard("Ana", "Hi Ana, photos show it clean. Deposit date?"),
      changed: ["edit:words"],
      revises: second.id,
    } as never)
  );
  expect(agentQuestionsNow().find((d) => d.id === second.id)?.state).toBe(
    "withdrawn"
  );

  // His hand edit (typed or dictated): his text is the card's draft, the old card never sends, the matter is his,
  // and any earlier agent translation is cleared so stale translations never sit under his edited words.
  const translated = await submitOwnerRequest("t1", {
    ask: "Reply to Ana",
    context: "Photos arrived.",
    deadline: new Date(clock().getTime() + 60 * MIN).toISOString(),
    draft: {
      channel: "whatsapp",
      styleDigest: "none",
      text: "สวัสดีครับ",
      to: CHATS.Ana,
      translation: "Hello",
    },
    onSilence: null,
    options: [
      { id: "send", label: "Send", outgoing: true },
      { id: "skip", label: "Don't send" },
    ],
    question: "Send this?",
    push: "none",
    recommended: "send",
    subject: MATTER,
    title: "Reply to Ana",
  });
  const editedTranslated = (
    await editDraftByHand(translated.id, {
      bubbles: [{ i: 0, text: "Hi Ana, thanks!" }],
    })
  ).id;
  expect(
    agentQuestionsNow().find((d) => d.id === editedTranslated)?.draft
      ?.translation
  ).toBeUndefined();
  // His edit stays on the same card.
  expect(editedTranslated).toBe(translated.id);
  expect(agentQuestionsNow().find((d) => d.id === translated.id)?.state).toBe(
    "open"
  );

  advance(MIN);
  const edited = (
    await editDraftByHand(third.id, {
      bubbles: [
        {
          i: 0,
          text: "Hi Ana, the photos show it clean. When does the deposit come back?",
        },
      ],
    })
  ).id;
  const now = agentQuestionsNow();
  expect(edited).toBe(third.id);
  const mine = now.find((d) => d.id === edited);
  // Field by field: `toMatchObject` would write its matchers into the cached card.
  expect(mine?.changed).toContain("edit:hand");
  expect(mine).toMatchObject({
    bubblesByOwner: [0],
    handEditedAt: expect.any(String),
    matter: MATTER,
    state: "open",
  });
  expect(mine?.agentDraft?.text).not.toBe(mine?.draft?.text);
  expect(mine?.draft?.text).toBe(
    "Hi Ana, the photos show it clean. When does the deposit come back?"
  );
  expect(mine?.draft?.chat).toBe(CHATS.Ana);
  expect(readMatterById(MATTER)?.heldSince).toBeDefined();
  // His words are never pushed; the worker's next wake lists every change and points at his text.
  expect(mine === undefined ? undefined : deliveryOf(mine).state).toBe(
    "delivered"
  );
  const record = hisDraftChangesOf(agentService.db, MATTER, s.id).join("\n");
  expect(record).toContain('"Mention the inspection photos"');
  expect(record).toContain('"And keep it short"');
  expect(record).toContain(`Its card ${edited} holds his own text`);
  // His pick sends exactly his text, "someone wrote since" counted from the card's ask.
  const sent: { since: Cursor; text?: string }[] = [];
  await answerSubmittedRequest(edited, ["send"], undefined, {
    deliver: (d, _txn, { since }) => {
      sent.push({ since, text: d.text });
      return Promise.resolve(["$mine"]);
    },
    via: "connector",
  });
  expect(sent).toEqual([
    {
      since: cursorAt(now.find((d) => d.id === third.id)?.at ?? ""),
      text: "Hi Ana, the photos show it clean. When does the deposit come back?",
    },
  ]);

  // The second recipient: his own reply to the agency from his messaging app withdraws its draft and keeps the matter his.
  advance(MIN);
  // His edited card holds the landlord's chat; the agency's is another chat, asked by a paired agent of his.
  const agency = await withMatters([view], () =>
    submitOwnerRequest(
      "planner",
      draftCard("Ben", "Hi Ben, any news on the deposit?")
    )
  );
  advance(MIN);
  advance(MIN);
  const own = await withdrawDraftsAnsweredInChat(clock(), (cards) =>
    draftSend.wroteSince(cards, [
      benChat(new Date(clock().getTime() - MIN / 2)),
    ])
  );
  expect(own).toEqual([agency.id]);
  // No draft after his own send: the agency's card is withdrawn and nothing new is open to Ben.
  expect(
    agentQuestionsNow().filter(
      (d) => d.state === "open" && d.draft?.chat === CHATS.Ben
    )
  ).toEqual([]);

  // Zero withdrawals for a slot: every card that left went for an explicit revision or his own reply; his edits stay.
  const reasons = agentQuestionsNow().flatMap((d) =>
    d.withdrawn ? [d.withdrawn.why] : []
  );
  expect(
    reasons.every((w) =>
      [CHANGED_DRAFT, "he answered in the chat himself"].includes(w)
    )
  ).toBe(true);
  resolved.mockRestore();
});

it("his words on a matter with no worker go through Ask Life, answered once without forcing mutation", async () => {
  const t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  seedMatterEvents([matter()]);
  const ask = {
    key: "k9",
    matter: MATTER,
    screen: { open: MATTER },
    words: "Done",
  };
  const lines: MainSessionLine[] = [];
  const answer = askLife(t.agentService, ask, (l) => {
    lines.push(l);
  });
  for (let i = 0; i < 20 && !t.fake.said.length; i += 1) {
    await flush();
  }
  const said = t.fake.said.at(-1);
  expect(said?.message).toContain('"Done"');
  expect(said?.message).toContain(`matter \`${MATTER}\``);
  expect(said?.message).toContain(`"open":"${MATTER}"`);
  expect(said?.message).not.toContain("must change it");
  const turn = t.agentService.db
    .query<{ id: number }, []>("select max(id) as id from turn")
    .get()?.id;
  expect(hisWordsIn(t.agentService, turn, "done")).toBe("Done");
  expect(hisWordsIn(t.agentService, turn, "")).toBe("Done");
  // His phone's retry while it runs hears the same turn: no second ask.
  const retried = askLife(t.agentService, ask, () => undefined);
  t.fake.hear(said?.ref ?? "", { kind: "words", text: "Closed: done." });
  t.fake.exit(said?.ref ?? "", true);
  const reply = { kind: "reply", text: "Closed: done." };
  expect(await answer).toMatchObject(reply);
  expect(await retried).toMatchObject(reply);
  expect(lines.some((l) => l.kind === "words")).toBe(true);
  expect(t.fake.said).toHaveLength(1);
  expect(await askLife(t.agentService, ask, () => undefined)).toMatchObject(
    reply
  );
});

it("no asker writes his hand edit; a worker never proposes past it; only one text draft is edited", async () => {
  const { ask, agentService, id, resolved } = await dispute();
  const card = await ask("Ana", "Hi Ana, any news?");
  await expect(
    withMatters([view], () =>
      submitAgentRequest(agentService, on(agentService, id), {
        ...draftCard("Ana", "Hi Ana, forged"),
        changed: ["edit:hand"],
      } as never)
    )
  ).rejects.toThrow("`edit:hand` is his own edit");
  // An agent service turn running on it: his hand edit since it began is unread, so the worker may not ask or finish.
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, started_at, cause) select agent_id, id, ?, 'event' from assignment where id = ?",
    [clock().toISOString(), on(agentService, id).id]
  );
  advance(MIN);
  await expect(
    editDraftByHand(card.id, { bubbles: [{ i: 0, text: "   " }] })
  ).rejects.toThrow("into words");
  const edited = (
    await editDraftByHand(card.id, {
      bubbles: [{ i: 0, text: "Hi Ana, any news on the deposit?" }],
    })
  ).id;
  expect(
    refusalOf(
      agentService,
      ENDS_WORK,
      {},
      openTurn(agentService.db, id) ?? undefined,
      null,
      on(agentService, id)
    )?.message
  ).toContain("he said more");
  // A second edit stays on the same card: the newest words stand.
  expect(
    (await editDraftByHand(card.id, { bubbles: [{ i: 0, text: "again" }] })).id
  ).toBe(card.id);
  expect(edited).toBe(card.id);
  expect(agentQuestionsNow().find((d) => d.id === card.id)?.draft?.text).toBe(
    "again"
  );
  resolved.mockRestore();
});
