import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { openTurn } from "../../agent-service-reads/agent-service-read";
import { toldOnMatterOf } from "../../agent-service-reads/thread-reads";
import { clock, DAY, MIN } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { ENDS_WORK } from "../../host/http/tools/shared-write";
import type { Cursor } from "../../memory/asks/draft";
import { cursorAt } from "../../memory/asks/draft";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import { withdrawDraftsAnsweredInChat } from "../../memory/owner-requests/answered-himself";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as draftAsk from "../../memory/owner-requests/draft-ask";
// biome-ignore lint/performance/noNamespaceImport: a test stands in for the send
import * as draftSend from "../../memory/owner-requests/draft-send";
import {
  EDITED_BY_HAND,
  editDraftByHand,
} from "../../memory/owner-requests/hand-edit";
import { deliveryOf } from "../../memory/owner-requests/owner-request-delivery";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { DECISIONS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { NO_MESSAGE_ACTS } from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import type { MainSessionLine } from "../../wire/main-session-wire";
import { hisDraftChangesOf } from "../assignments/packet-records";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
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
import { CHANGE_ASKED, tellMatter } from "./main-session-handed-work";
import { hisWordsIn } from "./main-session-turn-state";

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
      block: async () => undefined,
      holds: (chats: string[]) => chats,
      limitMs: () => 1000,
      refusal: async () => undefined,
      send: async () => ["$sent"],
      takes: () => ({
        ...NO_MESSAGE_ACTS,
        file: true,
        mentions: true,
        reaction: true,
        reply: true,
      }),
    },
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
  rmSync(DECISIONS, { force: true });
  setSystemTime();
  setSettings({ desk: null });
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
    (d) => Promise.resolve({ ...d, chat: CHATS[d.to ?? ""] }) as never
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

test("the dispute, replayed: two recipients, arrivals, his changes, his hand edit, his own reply, take and hand-back", async () => {
  const { ask, agentService, resolved, s } = await dispute();
  const tell = (key: string, words: string) =>
    withMatters([view], () =>
      tellMatter(agentService, { key, matter: MATTER, words }, () => undefined)
    );

  // His words in the matter's conversation reach its worker by id, no main session turn; a retry tells once.
  expect(
    await tell("k1", "Write to the landlord about the deposit")
  ).toMatchObject({
    acts: [{ kind: "agent", told: "Write to the landlord about the deposit" }],
    kind: "reply",
  });
  await tell("k1", "Write to the landlord about the deposit");
  expect(toldOnMatterOf(agentService.db, MATTER).map((t) => t.kind)).toEqual([
    "other",
  ]);

  // The first draft, to the landlord. An arrival meanwhile leaves it waiting: nothing withdraws it for a slot.
  const first = await ask("Ana", "Hi Ana, when will the deposit come back?");
  advance(MIN);
  // His change while it waits: told as a redraft, the old card withdrawn at once (never sent stale).
  await tell("k2", "Mention the inspection photos");
  expect(
    agentQuestionsNow().find((d) => d.id === first.id)?.withdrawn?.why
  ).toBe(CHANGE_ASKED);
  const second = await ask(
    "Ana",
    "Hi Ana, the inspection photos show the flat clean: when will the deposit come back?",
    true
  );
  advance(MIN);
  await tell("k3", "And keep it short");
  // Every change he asked reaches the next redraft, not only the newest.
  expect(
    toldOnMatterOf(agentService.db, MATTER)
      .filter((t) => t.kind === "redraft")
      .map((t) => t.words)
  ).toEqual(["Mention the inspection photos", "And keep it short"]);
  const third = await ask(
    "Ana",
    "Hi Ana, photos show it clean. Deposit date?",
    true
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
    recommended: "send",
    subject: MATTER,
    title: "Reply to Ana",
  });
  const editedTranslated = editDraftByHand(translated.id, {
    bubbles: [{ i: 0, text: "Hi Ana, thanks!" }],
  });
  expect(
    agentQuestionsNow().find((d) => d.id === editedTranslated)?.draft
      ?.translation
  ).toBeUndefined();
  expect(agentQuestionsNow().find((d) => d.id === translated.id)?.state).toBe(
    "withdrawn"
  );

  advance(MIN);
  const edited = editDraftByHand(third.id, {
    bubbles: [
      {
        i: 0,
        text: "Hi Ana, the photos show it clean. When does the deposit come back?",
      },
    ],
  });
  const now = agentQuestionsNow();
  expect(now.find((d) => d.id === third.id)?.withdrawn).toMatchObject({
    replacedBy: edited,
    why: EDITED_BY_HAND,
  });
  const mine = now.find((d) => d.id === edited);
  expect(mine).toMatchObject({
    changed: ["edit:hand"],
    matter: MATTER,
    state: "open",
  });
  expect(mine?.draft?.text).toBe(
    "Hi Ana, the photos show it clean. When does the deposit come back?"
  );
  expect(mine?.draft?.chat).toBe(CHATS.Ana);
  expect(readMatterById(MATTER)?.heldSince).toBeDefined();
  // His own card is never gated or pushed; the worker's next wake lists every change and points at his text.
  expect(deliveryOf(mine as never)).toEqual({
    silent: true,
    state: "delivered",
  });
  const record = hisDraftChangesOf(agentService.db, MATTER, s.id).join("\n");
  expect(record).toContain('"Mention the inspection photos"');
  expect(record).toContain('"And keep it short"');
  expect(record).toContain(`Its card ${edited} holds his own text`);
  // The replaced card never sends; his pick sends exactly his text, "someone wrote since" counted from the card's ask.
  await expect(answerSubmittedRequest(third.id, ["send"])).rejects.toThrow();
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
  const agency = await withMatters([view], async () => {
    // His edited card holds the landlord's chat; the agency's is another chat, asked by a paired agent of his.
    return await submitOwnerRequest(
      "planner",
      draftCard("Ben", "Hi Ben, any news on the deposit?")
    );
  });
  advance(MIN);
  advance(MIN);
  const own = withdrawDraftsAnsweredInChat(clock(), (cards) =>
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

  // Zero withdrawals for a slot: every card that left went for his change, his edit or his own reply.
  const reasons = agentQuestionsNow().flatMap((d) =>
    d.withdrawn ? [d.withdrawn.why] : []
  );
  expect(
    reasons.every((w) =>
      [
        CHANGE_ASKED,
        EDITED_BY_HAND,
        "he answered in the chat himself",
      ].includes(w)
    )
  ).toBe(true);
  resolved.mockRestore();
});

test("his words on a matter no agent works on are an ask about it, answered with what changed, once, never a dead end", async () => {
  // Regression (4 Dec 2026): "Someone else is taking care of that." and "Done" on matters with no worker were refused
  // with "start an agent first"; "Done" was also too short for the main session's `said` gate.
  const t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
  seedMatterEvents([matter()]);
  const ask = { key: "k9", matter: MATTER, words: "Done" };
  const lines: MainSessionLine[] = [];
  const answer = tellMatter(t.agentService, ask, (l) => lines.push(l));
  for (let i = 0; i < 20 && !t.fake.said.length; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: a poll
    await flush();
  }
  const said = t.fake.said.at(-1);
  expect(said?.message).toContain('"Done"');
  expect(said?.message).toContain(`matter \`${MATTER}\``);
  expect(said?.message).toContain(`"open":"${MATTER}"`);
  const turn = t.agentService.db
    .query<{ id: number }, []>("select max(id) as id from turn")
    .get()?.id;
  expect(hisWordsIn(t.agentService, turn, "done")).toBe("Done");
  expect(() => hisWordsIn(t.agentService, turn, "Don")).toThrow(
    "his own words"
  );
  // His phone's retry while it runs hears the same turn: no second ask.
  const retried = tellMatter(t.agentService, ask, () => undefined);
  t.fake.hear(said?.ref ?? "", { kind: "words", text: "Closed: done." });
  t.fake.exit(said?.ref ?? "", true);
  const reply = { kind: "reply", text: "Closed: done." };
  expect(await answer).toMatchObject(reply);
  expect(await retried).toMatchObject(reply);
  expect(lines.some((l) => l.kind === "words")).toBe(true);
  expect(t.fake.said).toHaveLength(1);
  expect(await tellMatter(t.agentService, ask, () => undefined)).toMatchObject(
    reply
  );
});

test("no asker writes his hand edit; a worker never proposes past it; only one text draft is edited", async () => {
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
  expect(() =>
    editDraftByHand(card.id, { bubbles: [{ i: 0, text: "   " }] })
  ).toThrow("into words");
  const edited = editDraftByHand(card.id, {
    bubbles: [{ i: 0, text: "Hi Ana, any news on the deposit?" }],
  });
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
  expect(() =>
    editDraftByHand(card.id, { bubbles: [{ i: 0, text: "again" }] })
  ).toThrow("withdrawn");
  expect(edited).toStartWith("dec_");
  resolved.mockRestore();
});
