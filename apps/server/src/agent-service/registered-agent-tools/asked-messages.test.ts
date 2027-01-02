import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { z } from "zod";

import {
  agentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_SERVICE_ID, OWNER_ASKER } from "../../core/life-names";
import { setSettings, settings } from "../../core/settings";
import { ask, askIdOf } from "../../host/acts/asks";
import { SUBMIT_REQUEST_FOR_OWNER } from "../../host/http/tools/owner-request-tools";
import * as openRequests from "../../host/open-requests/open-requests";
import { cursorAt } from "../../memory/asks/draft";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { withdrawDraftsAnsweredInChat } from "../../memory/needs-owner/answered-himself";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import { askRevision } from "../../memory/needs-owner/owner-request-revision";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { CONTEST_WAIT } from "../../memory/owner-requests/draft-contest";
import { wroteSince } from "../../memory/owner-requests/draft-send";
import { typedRequestOf } from "../../memory/owner-requests/request-submission";
import {
  DELETED_HELD,
  TURNED_AWAY,
} from "../../memory/owner-requests/send-outcome";
import {
  Delivered,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
} from "../../memory/owner-requests/submitted-request-events";
import { settledBetween } from "../../memory/owner-requests/submitted-request-windows";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import * as sourcesModule from "../../memory/units/sources";
import * as push from "../../phone-push/voice-server-push";
import { Correction } from "../../records/correction";
import type { SourceEvent } from "../../records/source";
import { storedCardVersionNow } from "../../test-data/card-version";
import { source } from "../../test-data/draft-sources";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import * as voiceStore from "../../voice-server/voice-store";
import { register } from "../assignments/assignment-writes";
import { askLife } from "../main-session/main-session";
import type { TurnState } from "../main-session/main-session-turn-state";
import { turnsIn } from "../main-session/main-session-turn-state";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import {
  askEntryOf,
  openEntry,
  requestSendHoldOf,
} from "../main-session/thread-entries";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { markRequestClosed } from "../store/thread-writes";
import {
  advance,
  flush,
  ahead,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { agentToolCallerOf } from "./agent-tool-caller";
import { agentToolCapabilitiesOf } from "./registered-agent-tool";

// Messages he asks for (his main session's cards), one case per input class, each through the real tool and its caller.
// Made-up people and chats; the send path is a stub that records what would go.

const CREW = "!crew:life.local";
const SOLO = "!solo:life.local";
const ANNA = "anna@example.com";
const SAID = "Tell the crew we land at six, send it";

let events: SourceEvent[] = [];
let sent: string[] = [];
/** What the next sends do: go at once unless a test holds or fails them. */
let deliver: () => Promise<void> = () => Promise.resolve();
/** What happens elsewhere while the next card is being asked: after its first read of the cards, before its write. */
let meanwhile: () => Promise<unknown> = () => Promise.resolve();
/** What hears each step of the next cards' answers. */
let onReport: (line: Record<string, unknown>) => void = () => undefined;

/** A made-up source whose sends are recorded, never sent; a chat's land in it under the id they return. */
const sourceOf = (name: string, isMail = false) => {
  const made = source(
    name,
    isMail ? [] : events,
    false,
    async () => {
      await meanwhile();
      return undefined;
    },
    async (d) => {
      await deliver();
      sent.push(d.text ?? "");
      const id = `${name}:out${sent.length}`;
      if (!isMail) {
        wrote(d.text ?? "", { chat: d.chat, fromMe: true, id });
      }
      return [id];
    }
  );
  return isMail ? { ...made, kind: "mail" as const } : made;
};
const sources = () => [sourceOf("whatsapp"), sourceOf("mail", true)];

function wrote(text: string, over: Partial<SourceEvent> = {}) {
  events.push({
    at: clock().toISOString(),
    chat: CREW,
    chatName: over.chat === SOLO ? "Unknown" : "Sailing crew",
    fromMe: false,
    id: `whatsapp:in${events.length}`,
    sender: "Test Ana",
    source: "whatsapp",
    text,
    ...over,
  });
}

let spies: { mockRestore: () => void }[] = [];
const readOpen = openRequests.readOpenRequestForOwner;
beforeEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
  events = [];
  sent = [];
  deliver = () => Promise.resolve();
  meanwhile = () => Promise.resolve();
  onReport = () => undefined;
  spies = [
    spyOn(sourcesModule, "enabledSources").mockReturnValue(sources()),
    spyOn(openRequests, "readOpenRequestForOwner").mockImplementation(
      async (ref: string) => ({
        ...(await readOpen(ref)),
        cardVersion: storedCardVersionNow(ref),
      })
    ),
  ];
});
afterEach(() => {
  for (const spy of spies) {
    spy.mockRestore();
  }
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
});

const Asked = z.looseObject({
  answered: z.boolean().optional(),
  id: z.string(),
  why: z.string().optional(),
});

const askAsMainOrWorker =
  (agentService: ReturnType<typeof setup>["agentService"]) =>
  (id: string) =>
  async (text: string, over: Record<string, unknown> = {}) =>
    Asked.parse(
      await SUBMIT_REQUEST_FOR_OWNER.run(
        SUBMIT_REQUEST_FOR_OWNER.input.parse(cardOf(text, over)),
        agentToolCallerOf(
          agentService,
          agentOf(agentService.db, id),
          on(agentService, id),
          openTurn(agentService.db, id) ?? undefined,
          {
            can: agentToolCapabilitiesOf(agentOf(agentService.db, id)),
            reader: { clientId: "test", kind: "app" },
            report: (line) => onReport(line),
            server: { mode: "connector" },
          }
        )
      )
    );

/** The main session on a turn of his words, and a worker on its own work, each through the real caller. */
function world() {
  const t = setup();
  wrote("When do you land?");
  wrote("Hi", { chat: SOLO });
  advance(MIN);
  const { agentService } = t;
  const add = () =>
    register(agentService, {
      brief: "Test brief",
      folder: t.dir,
      runtime: "fake",
    });
  const main = add();
  seeding(agentService.db).run("update agent set role = 'main' where id = ?", [
    main,
  ]);
  const turn = Number(
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'owner', ?)",
      [main, on(agentService, main).id, clock().toISOString()]
    ).lastInsertRowid
  );
  openEntry(agentService.db, { key: "asked", words: SAID });
  const newState = (): TurnState => ({
    acts: [],
    entry: turn,
    followUps: new Map(),
    isTap: false,
    say: () => undefined,
    words: [{ ask: "ask:asked", isSpoken: true, screen: "null", text: SAID }],
  });
  const nextTurn = () => {
    const state = newState();
    turnsIn(agentService.db).set(turn, state);
    return state;
  };
  const askAs = askAsMainOrWorker(agentService);
  let asks = 0;
  /** His "Hey Life" ask as Life keeps it, the words of a turn: its entry. */
  const heard = (state: TurnState, text: string, isClosed: boolean) => {
    asks += 1;
    const key = `wake:${asks}`;
    const id = openEntry(agentService.db, {
      ...(isClosed ? { closed: true as const } : {}),
      key,
      wakeStart: clock().toISOString(),
      words: text,
    });
    state.words.push({
      ask: `ask:${key}`,
      isSpoken: false,
      screen: "null",
      text,
    });
    return id;
  };
  return {
    db: agentService.db,
    heard,
    his: askAs(main),
    newWorker: () => askAs(add()),
    nextTurn,
    state: nextTurn(),
  };
}

const cardOf = (text: string, over: Record<string, unknown> = {}) => ({
  ask: "Send it",
  context: "A made-up reason to ask.",
  deadline: ahead(DAY),
  draft: { channel: "whatsapp", text, to: CREW },
  options: [
    { id: "send", label: "Send", outgoing: true },
    { id: "skip", label: "Skip" },
  ],
  push: "none",
  question: "Send this?",
  recommended: "send",
  said: SAID,
  title: "Message the crew",
  ...over,
});
const NOW = { sendNow: true };
const cardNow = (id: string) => {
  const d = agentQuestionsNow(clock(), {
    includeOwnerComposedMessages: true,
  }).find((x) => x.id === id);
  if (!d) {
    throw new Error(`no card ${id}`);
  }
  return d;
};
const stateNow = (id: string) => cardNow(id).state;
const hisSend = (id: string) =>
  answerSubmittedRequest(id, ["send"], undefined, { via: "connector" });
const cardCount = () => agentQuestionsNow(clock()).length;
/** Whether `id`'s asker hears its withdrawal, as every poll reads it. */
const isHeard = (id: string) =>
  settledBetween(
    agentQuestionsNow(clock()),
    new Date(0),
    new Date(clock().getTime() + 1)
  ).some((d) => d.id === id);

// Incident 1 (22 Dec 2026): his unsent file card held the chat, so an independent update he asked to send was refused.
test("sendNow with another of its own cards open there: sent; the other stays open, named, and still sends", async () => {
  const { his } = world();
  const first = await his("The boat papers, as asked");
  advance(MIN);
  const update = await his("We land at six", NOW);
  expect(update).toMatchObject({
    alsoOpen: [{ id: first.id, says: "The boat papers, as asked" }],
    answered: true,
    send: { state: "sent" },
  });
  expect(sent).toEqual(["We land at six"]);
  expect(stateNow(first.id)).toBe("open");
  advance(MIN);
  await hisSend(first.id);
  expect(sent).toEqual(["We land at six", "The boat papers, as asked"]);
});

// Incident 2 (22 Dec 2026): a worker's older draft held the chat, and he was told a card waited when there was none.
test("a card to approve over a worker's draft: his card is open at once, the worker's withdrawn, and the worker hears why", async () => {
  const { his, newWorker } = world();
  const old = await newWorker()("Landing soon");
  expect(stateNow(old.id)).toBe("open");
  advance(MIN);
  const mine = await his("We land at six");
  expect(mine.waits).toBeUndefined();
  expect(stateNow(mine.id)).toBe("open");
  expect(cardNow(old.id).withdrawn).toMatchObject({
    replacedBy: mine.id,
    why: "he asked Life for a message into its chat instead",
  });
  expect(isHeard(old.id)).toBe(true);
});

test("a worker's draft whose push the gate holds, and one waiting on it, are withdrawn with the rest", async () => {
  const { his, newWorker } = world();
  const held = await newWorker()("Landing soon");
  const waiting = await newWorker()("Landing later");
  expect(stateNow(waiting.id)).toBe("waiting");
  appendJsonl(OWNER_REQUESTS, Delivered, [
    {
      at: clock().toISOString(),
      id: held.id,
      kind: "delivered",
      schemaVersion: OWNER_REQUESTS_VERSION,
      until: ahead(HOUR),
      verdict: "hold",
    },
  ]);
  expect(stateNow(held.id)).toBe("open");
  await his("We land at six");
  expect([stateNow(held.id), stateNow(waiting.id)]).toEqual([
    "withdrawn",
    "withdrawn",
  ]);
});

test("a worker's draft he edited by hand stays, beside his card, and past its Send", async () => {
  const { his, newWorker } = world();
  const edited = await newWorker()("Landing soon");
  advance(MIN);
  await editDraftByHand(edited.id, { bubbles: [{ i: 0, text: "Soon, Kit" }] });
  const mine = await his("We land at six");
  expect([stateNow(edited.id), stateNow(mine.id)]).toEqual(["open", "open"]);
  await hisSend(mine.id);
  expect(stateNow(edited.id)).toBe("open");
});

// 23 Dec 2026: a reply he had reworked in words vanished when he asked for another message to the same person.
test("a worker's draft he asked to change stays, while it is redone and once it is, beside his card and past its Send", async () => {
  const { his, newWorker } = world();
  const worker = newWorker();
  const first = await worker("Landing soon");
  advance(MIN);
  await askRevision(first.id, "Say it more warmly");
  const mine = await his("We land at six");
  expect([stateNow(first.id), stateNow(mine.id)]).toEqual(["open", "open"]);
  const redone = await worker("Landing soon, can't wait", {
    changed: ["edit:words"],
    revises: first.id,
  });
  expect(redone).not.toHaveProperty("waits");
  expect(cardNow(redone.id).replaces).toBeUndefined();
  await hisSend(mine.id);
  expect(stateNow(redone.id)).toBe("open");
  const ropes = await his("Bring the ropes");
  expect(stateNow(redone.id)).toBe("open");
  advance(MIN);
  await hisSend(redone.id);
  expect(stateNow(ropes.id)).toBe("open");
  await hisSend(ropes.id);
  expect(sent).toEqual([
    "We land at six",
    "Landing soon, can't wait",
    "Bring the ropes",
  ]);
});

test("a card that changed while his was being asked refuses it: read again", async () => {
  const { his, newWorker } = world();
  const old = await newWorker()("Landing soon");
  meanwhile = () =>
    editDraftByHand(old.id, { bubbles: [{ i: 0, text: "Soon, Kit" }] });
  await expect(his("We land at six")).rejects.toThrow(
    `${old.id} changed since you read it`
  );
  expect(stateNow(old.id)).toBe("open");
});

test("Always ask, a recipient Life can't tell, and a mail with `cc`: the card waits for his Send", async () => {
  const { his } = world();
  appendOwnerInstruction({
    about: "all",
    effect: "ask-before-send",
    said: "always ask me",
    scope: "all",
    text: "Always ask before sending",
  });
  const always = await his("We land at six", NOW);
  expect(always).toMatchObject({ answered: false });
  expect(always.why).toContain("Always ask before sending");
  rmSync(INSTRUCTIONS, { force: true });
  const unknown = await his("Hello", {
    ...NOW,
    draft: { channel: "whatsapp", text: "Hello", to: SOLO },
  });
  expect(unknown.answered).toBe(false);
  const mail = await his("Hello", {
    ...NOW,
    draft: {
      cc: "ben@example.com",
      channel: "mail",
      from: "owner@example.com",
      subject: "Landing",
      text: "Hello",
      to: ANNA,
    },
  });
  expect(mail.why).toContain("a mail to several people");
  expect([always, unknown, mail].map((c) => stateNow(c.id))).toEqual([
    "open",
    "open",
    "open",
  ]);
  expect(sent).toEqual([]);
});

test("a send running into that chat refuses his next card, which goes once it ended", async () => {
  const { his } = world();
  const first = await his("The boat papers, as asked");
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  deliver = () => {
    started.resolve();
    return gate.promise;
  };
  const running = hisSend(first.id);
  await started.promise;
  await expect(his("We land at six", NOW)).rejects.toThrow(
    "a message is being sent to Sailing crew now; ask again once it ends"
  );
  gate.resolve();
  await running;
  expect((await his("We land at six", NOW)).answered).toBe(true);
  expect(sent).toHaveLength(2);
});

test("while one of his two cards is sending, the other's Send is refused; then it goes", async () => {
  const { his } = world();
  const a = await his("The boat papers, as asked");
  const b = await his("We land at six");
  advance(MIN);
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  deliver = () => {
    started.resolve();
    return gate.promise;
  };
  const running = hisSend(b.id);
  await started.promise;
  await expect(hisSend(a.id)).rejects.toThrow("is still going");
  gate.resolve();
  await running;
  await hisSend(a.id);
  expect(sent).toHaveLength(2);
});

test("someone wrote since the card: its Send is refused and it stays open", async () => {
  const { his } = world();
  const mine = await his("We land at six");
  advance(MIN);
  wrote("Change of plan!");
  await hisSend(mine.id);
  expect(sent).toEqual([]);
  expect(stateNow(mine.id)).toBe("open");
  expect(cardNow(mine.id).voided).toHaveLength(1);
});

test("`revises` its own card replaces it with no revision line, and counts what was written from then", async () => {
  const { his } = world();
  const old = await his("We land at five");
  advance(MIN);
  wrote("Any news?");
  advance(MIN);
  const next = await his("We land at six", { ...NOW, revises: old.id });
  expect(next.answered).toBe(true);
  expect(sent).toEqual(["We land at six"]);
  expect(cardNow(old.id).withdrawn?.replacedBy).toBe(next.id);
  // One delivery line, whether it replaced a card shown or was asked silently.
  const lines = (await Bun.file(OWNER_REQUESTS).text()).split("\n");
  expect(
    lines.filter((l) => l.includes('"delivered"') && l.includes(next.id))
  ).toHaveLength(1);
});

test("a redraft's mark replaces its only card there, never one of two, nor one he edited; every refusal says what to do", async () => {
  const { his, newWorker } = world();
  const mark = { changed: ["edit:words"] };
  // A worker's draft waiting there too never hides which card is its own.
  await newWorker()("Landing soon");
  const one = await his("We land at five");
  await newWorker()("Landing again");
  const two = await his("We land at six", mark);
  expect(cardNow(one.id).withdrawn?.replacedBy).toBe(two.id);
  const three = await his("The boat papers, as asked");
  await expect(his("We land at seven", mark)).rejects.toThrow(
    `(${two.id}, ${three.id}); name the one to replace in \`revises\``
  );
  await expect(his("Hi", { revises: one.id })).rejects.toThrow(
    `${one.id} was replaced by ${two.id} (still open); read ${two.id} and pass \`revises: "${two.id}"\` or ask a new card without \`revises\`.`
  );
  await hisSend(three.id);
  await editDraftByHand(two.id, { bubbles: [{ i: 0, text: "At six!" }] });
  await expect(his("We land at seven", mark)).rejects.toThrow(
    `he edited ${two.id} by hand`
  );
  const four = await his("We land at seven", { revises: two.id });
  expect(cardNow(two.id).withdrawn?.replacedBy).toBe(four.id);
});

test("`revises` a worker's card is refused: its draft gives way to his own card anyway", async () => {
  const { his, newWorker } = world();
  const old = await newWorker()("Landing soon");
  await expect(his("We land at six", { revises: old.id })).rejects.toThrow(
    "ask without `revises`"
  );
});

test("the same draft again in one turn, two at once too, in a chat or by mail: one card, one send", async () => {
  const { his, nextTurn, state } = world();
  const [a, b] = await Promise.all([
    his("We land at six", NOW),
    his("We land at six", NOW),
  ]);
  expect(b).toMatchObject({
    alreadyAsked: true,
    id: a.id,
    send: { state: "sent" },
  });
  expect(sent).toEqual(["We land at six"]);
  const mail = {
    draft: {
      channel: "mail",
      from: "owner@example.com",
      subject: "Landing",
      text: "At six",
      to: ANNA,
    },
  };
  const m = await his("", mail);
  expect((await his("", mail)).id).toBe(m.id);
  expect(cardCount()).toBe(2);
  expect(state.acts).toHaveLength(2);
  // Another turn of his words is a new ask.
  nextTurn();
  expect((await his("We land at six")).id).not.toBe(a.id);
});

test("asked to approve, then to send it, in one turn: that same card is sent", async () => {
  const { his } = world();
  const asked = await his("We land at six");
  const again = await his("We land at six", NOW);
  expect(again).toMatchObject({ answered: true, id: asked.id });
  expect(sent).toEqual(["We land at six"]);
  expect(cardCount()).toBe(1);
});

test("asked to approve, edited by his hand, then to send it: his words wait for his Send, shown as they stand", async () => {
  const { his } = world();
  const asked = await his("We land at six");
  await editDraftByHand(asked.id, {
    bubbles: [{ i: 0, text: "At seven, wait" }],
  });
  const again = await his("We land at six", NOW);
  expect(again).toMatchObject({ answered: false, id: asked.id });
  expect(again.why).toContain(`he edited ${asked.id} by hand`);
  expect(again.shown).toContain("At seven, wait");
  expect(sent).toEqual([]);
  expect(stateNow(asked.id)).toBe("open");
});

test("his hand edit landing while the card is being sent at once: nothing goes", async () => {
  const { his } = world();
  const asked = await his("We land at six");
  spies.push(
    spyOn(openRequests, "readOpenRequestForOwner").mockImplementation(
      async (ref: string) => {
        await editDraftByHand(ref, {
          bubbles: [{ i: 0, text: "At seven, wait" }],
        });
        return {
          ...(await readOpen(ref)),
          cardVersion: storedCardVersionNow(ref),
        };
      }
    )
  );
  expect(await his("We land at six", NOW)).toMatchObject({ answered: false });
  expect(sent).toEqual([]);
  expect(stateNow(asked.id)).toBe("open");
});

test("a retry after `not sent:` tells the same outcome and tries nothing; `revises` replaces it", async () => {
  const { his } = world();
  deliver = () => Promise.reject(new Error("not sent: the bridge is away"));
  const failed = await his("We land at six", NOW);
  expect(failed).toMatchObject({ send: { state: "not_sent" } });
  deliver = () => Promise.resolve();
  const again = await his("We land at six", NOW);
  expect(again).toMatchObject({
    alreadyAsked: true,
    id: failed.id,
    send: { state: "not_sent" },
  });
  expect(again.why).toContain(`revises: "${failed.id}"`);
  expect(sent).toEqual([]);
  const next = await his("We land at six", { ...NOW, revises: failed.id });
  expect(next.id).not.toBe(failed.id);
  expect(sent).toEqual(["We land at six"]);
  // That replacement retried is itself no second message.
  const retried = await his("We land at six", { ...NOW, revises: failed.id });
  expect(retried.id).toBe(next.id);
  expect(sent).toHaveLength(1);
});

test("a card it withdrew itself can be asked again in the same turn", async () => {
  const { his } = world();
  const a = await his("We land at six");
  await his("", {
    draft: undefined,
    options: [],
    why: "wrong moment",
    withdraw: a.id,
  });
  const b = await his("We land at six");
  expect(b.id).not.toBe(a.id);
  expect(stateNow(b.id)).toBe("open");
});

test("workers contest each other as before; his other apps and the CLI ask as `owner` with today's rules", async () => {
  const { newWorker } = world();
  const held = await newWorker()("Landing soon");
  const waiting = await newWorker()("Landing later");
  expect(waiting.waits).toMatchObject({ on: held.id, until: ahead(10 * MIN) });
  advance(CONTEST_WAIT);
  expect(cardNow(waiting.id)).toMatchObject({
    replaces: held.id,
    state: "open",
  });
  rmSync(OWNER_REQUESTS, { force: true });
  const old = await newWorker()("Landing soon");
  const { said: _said, ...card } = cardOf("We land at six");
  const cli = await submitOwnerRequest(OWNER_ASKER, card);
  expect(cli.waits?.on).toBe(old.id);
  expect(stateNow(old.id)).toBe("open");
  advance(CONTEST_WAIT);
  expect([stateNow(cli.id), stateNow(old.id)]).toEqual(["open", "open"]);
});

test("a worker's card waits behind his until it settles, whichever of his it was linked to", async () => {
  const { his, newWorker } = world();
  const a = await his("The boat papers, as asked", {
    deadline: ahead(2 * DAY),
  });
  const b = await his("We land at six");
  const worker = await newWorker()("Landing soon");
  expect(worker.waits).toMatchObject({ until: ahead(2 * DAY) });
  advance(CONTEST_WAIT + MIN);
  expect(stateNow(worker.id)).toBe("waiting");
  // One of his settled: still behind the other, though it was linked to the first.
  await answerSubmittedRequest(b.id, ["skip"], undefined, { via: "connector" });
  expect(stateNow(worker.id)).toBe("waiting");
  await answerSubmittedRequest(a.id, ["skip"], undefined, { via: "connector" });
  expect(stateNow(worker.id)).toBe("open");
});

test("a worker's card waits at most until his card's deadline", async () => {
  const { his, newWorker } = world();
  const mine = await his("We land at six", { deadline: ahead(HOUR) });
  const worker = await newWorker()("Landing soon");
  expect(worker.waits).toMatchObject({ on: mine.id, until: ahead(HOUR) });
  advance(HOUR + 1);
  expect(cardNow(worker.id)).toMatchObject({
    replaces: mine.id,
    state: "open",
  });
  expect(stateNow(mine.id)).toBe("open");
});

test("his typed card still takes the place of every card in its chat, and of none before its Send", async () => {
  const { his } = world();
  const mine = await his("We land at six");
  advance(MIN);
  const draft = { channel: "whatsapp", text: "Six o'clock", to: CREW };
  const typed = await submitOwnerRequest(
    OWNER_ASKER,
    typedRequestOf({ draft, name: "Sailing crew" }, clock()),
    clock(),
    undefined,
    { seenUpTo: cursorAt(clock()), typed: true }
  );
  expect(stateNow(mine.id)).toBe("open");
  await hisSend(typed.id);
  expect(sent).toEqual(["Six o'clock"]);
  expect(stateNow(mine.id)).toBe("withdrawn");
});

test("Life's own send never reads as his answer in the chat: not while it runs, nor once it lands", async () => {
  const { his } = world();
  const kept = await his("The boat papers, as asked");
  const sending = await his("We land at six");
  advance(MIN);
  // The watcher read the chat just before the send's outcome was written: its message looks like his own.
  const readBefore: typeof wroteSince = (cards) =>
    wroteSince(cards.map((c) => ({ ...c, ownIds: undefined })));
  await hisSend(sending.id);
  expect(await withdrawDraftsAnsweredInChat(clock(), readBefore)).toEqual([]);
  expect(stateNow(kept.id)).toBe("open");
  // His own words after it still answer the card.
  advance(MIN);
  wrote("Papers are on the boat", { fromMe: true, id: "whatsapp:his" });
  expect(await withdrawDraftsAnsweredInChat(clock(), readBefore)).toEqual([
    kept.id,
  ]);
});

/** A turn of one "Hey Life" ask of his, closed because he turned to something else or ended on quiet. */
const heardWorld = (isClosed: boolean) => {
  const w = world();
  w.state.words = [];
  return { ...w, entry: w.heard(w.state, SAID, isClosed) };
};
const TURNED = "turned to something else right after he asked";

test("a request that closed because he turned to something else leaves its message card for his Send", async () => {
  const { his } = heardWorld(true);
  const card = await his("We land at six", NOW);
  expect(card).toMatchObject({ answered: false });
  expect(card.why).toContain(TURNED);
  expect([sent, stateNow(card.id)]).toEqual([[], "open"]);
  await hisSend(card.id);
  expect(sent).toEqual(["We land at six"]);
});

test("a request that ended on quiet sends at once", async () => {
  const { his } = heardWorld(false);
  expect(await his("We land at six", NOW)).toMatchObject({ answered: true });
  expect(sent).toEqual(["We land at six"]);
});

test("a closed mark that lands while its card is asked holds the send, from his phone or from the recording", async () => {
  const phone = heardWorld(false);
  meanwhile = () => Promise.resolve(markRequestClosed(phone.db, phone.entry));
  expect((await phone.his("We land at six", NOW)).why).toContain(TURNED);
  meanwhile = () => Promise.resolve();
  advance(HOUR);
  const recording = heardWorld(false);
  const store = voiceStore.openStore();
  try {
    const at = clock().toISOString();
    meanwhile = () =>
      Promise.resolve(
        voiceDbOf(store).run(
          "insert or replace into transcription_jobs (id, wake_start_at, wake_end_at, wake_speech_end_at, wake_closed) values ('job-turned', ?, ?, ?, 1)",
          [at, at, at]
        )
      );
    expect((await recording.his("We land at six", NOW)).why).toContain(TURNED);
  } finally {
    voiceDbOf(store).run(
      "delete from transcription_jobs where id = 'job-turned'"
    );
    store.close();
  }
  expect(sent).toEqual([]);
});

test.each(["before asking", "after answering"])(
  "deletion %s in a main turn leaves sendNow for his tap",
  async (when) => {
    const { his } = world();
    try {
      const remove = () =>
        appendJsonl(CORRECTIONS, Correction, [
          {
            at: clock().toISOString(),
            cuts: [],
            kind: "deleted",
            oldHashes: [],
            refs: ["obs_0000000000a1"],
            said: "0123456789abcdef",
            schemaVersion: 1,
            shown: [],
            withSources: false,
          },
        ]);
      if (when === "before asking") {
        remove();
      } else {
        onReport = (line) => {
          if (line.step === "recorded") {
            remove();
          }
        };
      }
      const card = await his("We land at six", NOW);
      expect(JSON.stringify(card)).toContain(DELETED_HELD);
      expect([sent, stateNow(card.id)]).toEqual([[], "open"]);
      await hisSend(card.id);
      expect(sent).toEqual(["We land at six"]);
    } finally {
      rmSync(CORRECTIONS, { force: true });
    }
  }
);

test("a closed mark that lands once its send is answered, before it goes, still holds it", async () => {
  const { db, entry, his } = heardWorld(false);
  onReport = (line) => {
    if (line.step === "recorded") {
      markRequestClosed(db, entry);
    }
  };
  const card = await his("We land at six", NOW);
  expect(JSON.stringify(card)).toContain(`not sent: ${TURNED_AWAY}`);
  expect([sent, stateNow(card.id)]).toEqual([[], "open"]);
  await hisSend(card.id);
  expect(sent).toEqual(["We land at six"]);
});

test("a new Hey Life to send it frees the card a closed request left in that turn", async () => {
  const { heard, his, state } = heardWorld(true);
  const card = await his("We land at six", NOW);
  advance(MIN);
  heard(state, "Hey Life, yes, send it", false);
  const again = await his("We land at six", {
    ...NOW,
    said: "yes, send it",
  });
  expect(again).toMatchObject({ answered: true, id: card.id });
  expect(sent).toEqual(["We land at six"]);
});

test("a new Hey Life in a later turn sends what a closed request left", async () => {
  const { heard, his, nextTurn } = heardWorld(true);
  const left = await his("We land at six", NOW);
  expect(left.answered).toBe(false);
  advance(MIN);
  const last = nextTurn();
  last.words = [];
  heard(last, "Hey Life, please send that", false);
  await his("We land at six", {
    ...NOW,
    revises: left.id,
    said: "please send that",
  });
  expect(sent).toEqual(["We land at six"]);
});

test("two requests that share the quoted words: the closed one holds the send, whichever came first", async () => {
  const marc = "write Marc that I'm late and send it";
  const kit = "tell Kit we land at six and send it";
  for (const isClosedLast of [true, false]) {
    const { heard, his, state } = world();
    state.words = [];
    heard(state, marc, !isClosedLast);
    heard(state, kit, isClosedLast);
    const card = await his("We land at six", { ...NOW, said: "and send it" });
    expect(card.why).toContain(TURNED);
    advance(HOUR);
  }
  expect(sent).toEqual([]);
});

test("the same request said again counts by the newest: it frees a closed one, and closing holds it", async () => {
  const again = heardWorld(true);
  again.heard(again.state, SAID, false);
  expect((await again.his("We land at six", NOW)).answered).toBe(true);
  expect(sent).toEqual(["We land at six"]);
  advance(HOUR);
  const closed = heardWorld(false);
  closed.heard(closed.state, SAID, true);
  expect((await closed.his("Bring coats", NOW)).why).toContain(TURNED);
  expect(sent).toEqual(["We land at six"]);
});

test("an ask that can't be found, or whose mark can't be read, holds the send", async () => {
  const lost = world();
  lost.state.words = [
    { ask: "ask:gone", isSpoken: false, screen: "null", text: SAID },
  ];
  expect((await lost.his("We land at six", NOW)).why).toContain(TURNED);
  advance(HOUR);
  const unread = heardWorld(false);
  voiceStore.openStore().close();
  const busy = spyOn(voiceStore, "readStore").mockImplementation(() => {
    throw new Error("database is locked");
  });
  try {
    expect((await unread.his("Bring coats", NOW)).why).toContain(TURNED);
  } finally {
    busy.mockRestore();
  }
  expect(sent).toEqual([]);
});

test("a new Hey Life in the same turn sends, once, a card held as its send was about to start", async () => {
  const { db, entry, heard, his, state } = heardWorld(false);
  onReport = (line) => {
    if (line.step === "recorded") {
      markRequestClosed(db, entry);
    }
  };
  const card = await his("We land at six", NOW);
  expect([sent, stateNow(card.id)]).toEqual([[], "open"]);
  heard(state, "Hey Life, yes, send it", false);
  const again = { ...NOW, said: "yes, send it" };
  expect(await his("We land at six", again)).toMatchObject({
    answered: true,
    id: card.id,
  });
  await his("We land at six", again);
  expect(sent).toEqual(["We land at six"]);
});

test("a steered press keeps the message on its card across a restart and different recorded words", async () => {
  const { agentService, fake, path } = setup();
  agentService.runtimes = { pi: fake.runtime };
  const before = settings();
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  const notice = spyOn(push, "notifyPhone").mockResolvedValue(true);
  const ref = "press:two-speakers";
  const key = askIdOf(ref);
  const at = clock().toISOString();
  try {
    wrote("When do you land?");
    advance(MIN);
    const started = askLife(
      agentService,
      { key: "first", words: "Check the tide" },
      () => undefined
    );
    for (let i = 0; i < 40 && !fake.said.length; i += 1) await flush();
    const session = fake.said[0]?.ref ?? "";
    const pressed = askLife(
      agentService,
      {
        key: "phone",
        press: {
          at,
          id: "two-speakers",
          turns: [
            { who: "owner", text: SAID },
            { who: "other", text: "Change it to midnight" },
          ],
        },
      },
      () => undefined
    );
    for (let i = 0; i < 40 && !fake.steered.length; i += 1) await flush();
    expect(fake.steered[0]?.text).toContain("Change it to midnight");
    const entry = askEntryOf(agentService.db, key);
    expect(entry?.words).toBe(SAID);
    const main = agentInRole(agentService.db, "main")?.id ?? "";
    const his = askAsMainOrWorker(agentService)(main);
    await expect(
      his("Midnight", { ...NOW, said: "Change it to midnight" })
    ).rejects.toThrow("ordinary card");
    expect(cardCount()).toBe(0);
    const card = await his("We land at six", NOW);
    expect(card.answered).toBe(false);
    expect([sent, stateNow(card.id)]).toEqual([[], "open"]);
    fake.hear(session, { kind: "words", text: "Ready for your Send." });
    fake.exit(session, true);
    await Promise.all([started, pressed]);
    const db = openAgentServiceStore(path);
    try {
      ask(
        { at, ref, quote: "Different words" },
        {
          agent: AGENT_SERVICE_ID,
          trigger: "press",
          pressTurns: [{ who: "owner", text: "Different words" }],
        },
        "watch",
        "press"
      );
      await receiveSpokenAndForwardedOwnerAsks({ ...agentService, db });
      expect(askEntryOf(db, key)).toMatchObject({
        id: entry?.id,
        words: SAID,
        turn_id: entry?.turn_id,
      });
      expect(requestSendHoldOf(db, entry?.id ?? 0)).toBeString();
      expect(
        db.query("select answer from thread_entry where answer != ''").all()
      ).toEqual([{ answer: "Ready for your Send." }]);
      expect(fake.said).toHaveLength(1);
      expect(fake.steered).toHaveLength(1);
      expect(stateNow(card.id)).toBe("open");
    } finally {
      db.close();
    }
  } finally {
    notice.mockRestore();
    setSettings({ agentService: before.agentService ?? null });
  }
});
