import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clock, DAY, HOUR, MIN, SECOND } from "../core/clock";
import type { Push } from "../core/push";
import { register, setWait } from "../desk/assignments/assignment-writes";
import { queue } from "../desk/store/desk-writes";
import { ahead, on, setup } from "../desk/test-support/test-desk";
import { wakeDue } from "../desk/wakes/wake-due";
import {
  agentWakesSince,
  isChatWatchedByAgent,
} from "../desk-store/agent-reads";
import {
  ARRIVAL_CONFIRMED,
  MESSAGE_RECEIVED,
  messageMatchableOf,
  messagePayloadOf,
} from "../events/events";
import {
  type ChatStyleRead,
  canonicalChatRefOf,
  communicationStylePath,
  STYLE_WANTS,
  styleDigestOf,
} from "../memory/communication-style-read";
import type { AgentQuestion } from "../memory/decisions/agent-question-lines";
import {
  cutOf,
  type Deletions,
  messageRefOf,
  NO_DELETIONS,
} from "../memory/deletions";
import { chatKeyOf } from "../memory/draft-contest";
import { appendMatterEvent } from "../memory/matters/matter-events";
import { MATTER_INDEX } from "../memory/matters/matter-index";
import { MATTER_LOG } from "../memory/memory-files";
import { readPeople } from "../memory/who";
import type { Matter } from "../records/matter-version";
import type { SourceEvent } from "../records/source";
import { expectWire } from "../test-data/connector/wire-fixture";
import { chatMessage, fakeMessaging } from "../test-data/messaging-fake";
import { seedMatters } from "../test-data/test-matters";
import {
  isWatchedByMatter,
  MATTER_WOKE,
  mattersWatchingOf,
} from "./matter-waits";
import {
  probeOf,
  readChatStyleWaited,
  readSuggestionChat,
  readSuggestionPushes,
  type SuggestionChat,
  type SuggestionDeps,
  suggestionDepsNow,
  suggestionNeedOf,
  suggestionPushIdOf,
  suggestionsFor,
} from "./quick-suggestions";
import {
  arrivalDelayMsOf,
  isWakeFor,
  recordSuggestionPush,
  type SuggestionSyncDeps,
  startQuickSuggestions,
  sweepSuggestions,
} from "./suggestion-sync";
import { translateDepsNow, translateText } from "./translate-text";

// Quick suggestions (host/quick-suggestions.ts, host/suggestion-sync.ts): made-up chats and cards, a fake clock and timers.

const NOW = new Date(Date.UTC(2026, 11, 9, 12));
const CHAT = "33600000009@s.whatsapp.net";
const REF = `chat:whatsapp|${CHAT}`;
const KEY = chatKeyOf({
  draft: { channel: "whatsapp", chat: CHAT },
} as never) as string;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const chatWith = (more: Partial<SuggestionChat> = {}): SuggestionChat => ({
  isGroup: false,
  languages: ["th"],
  marks: undefined,
  matter: null,
  messages: [
    chatMessage({ at: ago(MIN), id: "m2", text: "Dinner tonight?" }),
    chatMessage({ at: ago(10 * MIN), fromMe: true, id: "m1", text: "Hi" }),
  ],
  name: "Mali",
  notify: "on",
  ownerNames: ["Tom", "Thomas"],
  person: "mali",
  ref: REF,
  source: "whatsapp",
  ...more,
});

/** A made-up open matter, its watch written by each test. */
const WATCHED_MATTER: Matter = {
  areas: [],
  at: "2026-12-09T10:00:00.000Z",
  deadline: null,
  delivery: "offer",
  evidence: "strong",
  feedback: null,
  goal: "Answer Mali",
  id: "matter_333333333333",
  impact: "high",
  materialChange: "none",
  matterKey: "reply:mali",
  nextLook: null,
  notifiedAt: null,
  notifiedDeadline: null,
  notifiedVersions: null,
  people: [],
  policyHash: "0000000000000000",
  projects: [],
  rev: 1,
  schemaVersion: 1,
  snoozedUntil: null,
  sources: [
    {
      at: "2026-12-09T09:50:00.000Z",
      channel: "whatsapp",
      quote: "Dinner tonight?",
      sourceRef: `msg:whatsapp|whatsapp:${CHAT}/3EB00`,
    },
  ],
  state: "open",
  steps: [{ kind: "to_do", ref: `msg:whatsapp|whatsapp:${CHAT}/3EB00` }],
  title: "Dinner",
  unknowns: [],
};

afterEach(() => {
  rmSync(MATTER_LOG, { force: true });
  rmSync(MATTER_INDEX, { force: true });
});

const card = (more: Partial<AgentQuestion>) =>
  ({
    at: ago(5 * MIN),
    draft: { channel: "whatsapp", chat: CHAT },
    id: "q_1",
    state: "open",
    ...more,
  }) as AgentQuestion;

const blockedAt = (at: string) => ({
  at,
  error: "someone wrote since",
  kind: "send-failed" as const,
  wrote: { at, by: "Mali", id: "m2", text: "Dinner tonight?" },
});

test("suggestions-only-when-needed: the pre-check holds before any model call", () => {
  const need = (c: SuggestionChat, cards: AgentQuestion[] = [], now = NOW) =>
    suggestionNeedOf(c, cards, KEY, now);
  const group = (text: string) =>
    chatWith({
      isGroup: true,
      messages: [chatMessage({ at: ago(MIN), id: "g1", text })],
    });
  expect(need(chatWith())).toBeUndefined();
  expect(
    need(
      chatWith({
        messages: [chatMessage({ at: ago(MIN), fromMe: true, id: "m3" })],
      })
    )
  ).toBe("You answered last");
  expect(need(chatWith({ marks: { mutedUntil: "forever" } as never }))).toBe(
    "Muted or archived in Life"
  );
  expect(need(chatWith({ marks: { archived: true } as never }))).toBe(
    "Muted or archived in Life"
  );
  expect(need(chatWith({ notify: "off" }))).toBe("Notifications off");
  expect(need(group("see you all"))).toBe("Not for you");
  // His name only inside a longer word does not name him.
  expect(need(group("Tomatoes are in."))).toBe("Not for you");
  expect(need(group("Ask Thomas."))).toBeUndefined();
  expect(need(group("tom, you in"))).toBeUndefined();
  expect(need(group("who's in?"))).toBeUndefined();
  expect(need(chatWith(), [], new Date(NOW.getTime() + 15 * DAY))).toBe(
    "Too old to answer"
  );
  expect(need(chatWith(), [card({})])).toBe("A draft is on its way");
  // His open typed card holds nothing; sending, it does.
  expect(need(chatWith(), [card({ origin: "typed" })])).toBeUndefined();
  // An agent card a new message blocked holds the chat for its redraft, then no more unless a revision came in time.
  const blocked = card({ notSent: blockedAt(ago(MIN)) as never });
  expect(need(chatWith(), [blocked])).toBe("A draft is on its way");
  const late = card({ notSent: blockedAt(ago(3 * MIN)) as never });
  expect(need(chatWith(), [late])).toBeUndefined();
  expect(
    need(chatWith(), [
      late,
      card({ at: ago(2 * MIN), id: "q_2", revises: "q_1", state: "withdrawn" }),
    ])
  ).toBe("A draft is on its way");
});

let dir: string;
let asked: unknown[];
let style: ChatStyleRead | undefined;
const WARM = {
  kind: "chat" as const,
  quotes: [],
  text: "Short, warm.",
  writer: "owner" as const,
};
let reply: unknown;
let chat: SuggestionChat;

const deps = (): SuggestionDeps => ({
  ask: (input) => {
    asked.push(input);
    return Promise.resolve(reply);
  },
  cards: () => [],
  chat: () => Promise.resolve({ chat, key: KEY }),
  dir,
  now: () => NOW,
  owner: () => ({ languages: ["en", "fr"], translateInto: "en" }),
  style: () => Promise.resolve(style),
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sug-"));
  asked = [];
  style = { digest: "s1", lines: [WARM] };
  reply = {
    needed: true,
    suggestions: [
      { bubbles: ["ได้เลย", "กี่โมง"], translations: ["Sure", "What time"] },
    ],
  };
  chat = chatWith();
});

test("suggestions-only-when-needed: a chat state is paid for once, its translations only when his languages miss the chat's", async () => {
  const [a, b] = await Promise.all([
    suggestionsFor(REF, deps()),
    suggestionsFor(REF, deps()),
  ]);
  const again = await suggestionsFor(REF, deps());
  expect(asked).toHaveLength(1);
  expect(a).toEqual(b);
  expect(again).toEqual(a);
  expect(a.state === "ready" && a.suggestions[0]?.translations).toEqual([
    "Sure",
    "What time",
  ]);
  // A new style is a new state: paid once more.
  style = { digest: "s2", lines: [] };
  await suggestionsFor(REF, deps());
  expect(asked).toHaveLength(2);
  // A chat in a language he reads gets no translation.
  chat = chatWith({ languages: ["fr"] });
  style = { digest: "s3", lines: [] };
  const fr = await suggestionsFor(REF, deps());
  expect(fr.state === "ready" && fr.suggestions[0]?.translations).toBeNull();
  // A chat whose language his directory doesn't know keeps the model's translations: it detected the language.
  chat = chatWith({ languages: [] });
  style = { digest: "s4", lines: [] };
  const unknown = await suggestionsFor(REF, deps());
  expect(
    unknown.state === "ready" && unknown.suggestions[0]?.translations
  ).toEqual(["Sure", "What time"]);
  // The chat's open matter reaches the prompt.
  chat = chatWith({ matter: "Dinner" });
  style = { digest: "s5", lines: [] };
  await suggestionsFor(REF, deps());
  expect(asked.at(-1)).toMatchObject({ matter: "Dinner" });
});

test("suggestions-only-when-needed: a group naming him only inside a longer word, or a chat with notifications off, makes no call", async () => {
  chat = chatWith({
    isGroup: true,
    messages: [
      chatMessage({ at: ago(MIN), id: "g2", text: "Tomatoes are in." }),
    ],
  });
  expect(await suggestionsFor(REF, deps())).toMatchObject({ state: "none" });
  chat = chatWith({ notify: "off" });
  expect(await suggestionsFor(REF, deps())).toMatchObject({ state: "none" });
  expect(asked).toHaveLength(0);
});

test("suggestions-only-when-needed: none when the model says no reply is needed, being made without a style", async () => {
  reply = { needed: false };
  expect(await suggestionsFor(REF, deps())).toMatchObject({
    state: "none",
    why: "No reply needed",
  });
  style = undefined;
  chat = chatWith({
    messages: [chatMessage({ at: ago(MIN), id: "m9", text: "hey" })],
  });
  expect(await suggestionsFor(REF, deps())).toMatchObject({
    state: "being made",
  });
  expect(asked).toHaveLength(1);
});

interface Timer {
  fn: () => void;
  ms: number;
  stopped: boolean;
}
/** Lets the promise chains a fired timer starts settle. */
const flush = () => Bun.sleep(5);

let pushFiles = 0;
const syncDeps = (more: Partial<SuggestionSyncDeps> = {}) => {
  pushFiles += 1;
  const timers: Timer[] = [];
  const pushed: Push[] = [];
  let onDecisions: () => void = () => undefined;
  const d: SuggestionSyncDeps = {
    ...deps(),
    isBadMoment: () => Promise.resolve(false),
    later: (ms, fn) => {
      const t = { fn, ms, stopped: false };
      timers.push(t);
      return () => {
        t.stopped = true;
      };
    },
    onDecisions: (fn) => {
      onDecisions = fn;
      return () => undefined;
    },
    push: (p) => {
      pushed.push(p);
      return Promise.resolve(true);
    },
    pushes: join(dir, `pushes-${pushFiles}.json`),
    settleMs: () => 60 * SECOND,
    watched: () => Promise.resolve(false),
    wokenSince: () => false,
    ...more,
  };
  const fire = async (ms: number) => {
    for (const t of timers.filter((x) => x.ms === ms && !x.stopped)) {
      t.stopped = true;
      t.fn();
    }
    await flush();
  };
  /** The chats a suggestion push was recorded for. */
  const made = () =>
    Object.values(readSuggestionPushes(d.pushes)).map((p) => p.chat);
  return { d, decisions: () => onDecisions(), fire, made, pushed, timers };
};

test("suggestions-only-when-needed: an arrival waits past any agent's wake, once per burst, never for a watched or woken chat", async () => {
  expect(arrivalDelayMsOf(0)).toBe(45 * SECOND);
  expect(arrivalDelayMsOf(60 * SECOND)).toBe(75 * SECOND);
  const s = syncDeps();
  const q = startQuickSuggestions(s.d);
  q.arrived([REF]);
  await flush();
  q.arrived([REF]);
  await flush();
  expect(
    s.timers.filter((t) => t.ms === 75 * SECOND && !t.stopped)
  ).toHaveLength(1);
  await s.fire(75 * SECOND);
  expect(s.made()).toEqual([REF]);
  q.stop();

  const watched = syncDeps({ watched: () => Promise.resolve(true) });
  startQuickSuggestions(watched.d).arrived([REF]);
  await flush();
  expect(watched.timers.some((t) => t.ms === 75 * SECOND)).toBe(false);

  const woken = syncDeps({ wokenSince: () => true });
  startQuickSuggestions(woken.d).arrived([REF]);
  await flush();
  await woken.fire(75 * SECOND);
  expect(woken.made()).toEqual([]);
});

test("fresh-draft-after-block: his typed card's block suggests at once, an agent's after its redraft time", async () => {
  const cards: AgentQuestion[] = [
    // A block already written at start is history.
    card({ id: "q_0", notSent: blockedAt(ago(DAY)) as never }),
  ];
  const s = syncDeps({ cards: () => cards });
  startQuickSuggestions(s.d);
  s.decisions();
  expect(
    s.timers.filter((t) => t.ms !== 60 * 60 * 1000 && t.ms !== 5 * MIN)
  ).toHaveLength(0);

  cards.push(
    card({
      id: "q_typed",
      notSent: blockedAt(ago(0)) as never,
      origin: "typed",
    })
  );
  s.decisions();
  await s.fire(0);
  expect(s.made()).toEqual([REF]);

  cards.push(card({ id: "q_agent", notSent: blockedAt(ago(0)) as never }));
  s.decisions();
  s.decisions();
  expect(s.timers.filter((t) => t.ms === 2 * MIN)).toHaveLength(1);
});

const PUSH_M2 = suggestionPushIdOf(REF, messageRefOf("whatsapp", "m2"));
const readyPush = (level: "active" | "passive") => ({
  kind: "chat.suggestions_ready" as const,
  level,
  pushId: PUSH_M2,
});
const newer = (fromMe: boolean) =>
  chatWith({
    messages: [
      chatMessage({ at: ago(0), fromMe, id: "m3", text: "Still on?" }),
      ...chatWith().messages,
    ],
  });

test("suggestions-only-when-needed: an arrival's suggestion pushes once, passive for a quiet chat; none when no reply is needed", async () => {
  const s = syncDeps();
  startQuickSuggestions(s.d).arrived([REF]);
  await flush();
  await s.fire(75 * SECOND);
  expect(s.pushed).toEqual([readyPush("active")]);

  chat = chatWith({ notify: "quiet" });
  const quiet = syncDeps({ dir: join(dir, "sug-q-") });
  startQuickSuggestions(quiet.d).arrived([REF]);
  await flush();
  await quiet.fire(75 * SECOND);
  expect(quiet.pushed).toEqual([readyPush("passive")]);

  reply = { needed: false, suggestions: [] };
  const none = syncDeps({ dir: join(dir, "sug-n-") });
  startQuickSuggestions(none.d).arrived([REF]);
  await flush();
  await none.fire(75 * SECOND);
  expect(none.pushed).toEqual([]);
});

test("suggestions-only-when-needed: made in a bad moment it pushes nothing, then once when the moment ends; one whose chat moved never", async () => {
  let isBad = true;
  const s = syncDeps({ isBadMoment: () => Promise.resolve(isBad) });
  startQuickSuggestions(s.d).arrived([REF]);
  await flush();
  await s.fire(75 * SECOND);
  expect(s.pushed).toEqual([]);
  expect(readSuggestionPushes(s.d.pushes)[PUSH_M2]?.held).toBe(true);
  await s.fire(5 * MIN);
  expect(s.pushed).toEqual([]);
  isBad = false;
  await s.fire(5 * MIN);
  expect(s.pushed).toEqual([readyPush("active")]);
  expect(readSuggestionPushes(s.d.pushes)[PUSH_M2]?.held).toBeUndefined();
  await s.fire(5 * MIN);
  expect(s.pushed).toHaveLength(1);

  isBad = true;
  const moved = syncDeps({
    dir: join(dir, "sug-m-"),
    isBadMoment: () => Promise.resolve(isBad),
  });
  startQuickSuggestions(moved.d).arrived([REF]);
  await flush();
  await moved.fire(75 * SECOND);
  chat = newer(true);
  isBad = false;
  await moved.fire(5 * MIN);
  expect(moved.pushed).toEqual([]);
  expect(readSuggestionPushes(moved.d.pushes)).toEqual({});
});

// stale-suggestion-push-removed: "Draft for Mai is ready" leaves his lock screen once the chat moves past it.
test("stale-suggestion-push-removed: a newer message, or his own reply, takes the shown push back once; no newer message, nothing", async () => {
  for (const fromMe of [false, true]) {
    chat = chatWith();
    const s = syncDeps({
      dir: join(dir, "sug-r-"),
    });
    const q = startQuickSuggestions(s.d);
    q.arrived([REF]);
    // biome-ignore lint/performance/noAwaitInLoops: his reply and theirs, one after the other
    await flush();
    await s.fire(75 * SECOND);
    q.arrived([REF]);
    await flush();
    expect(s.pushed).toEqual([readyPush("active")]);
    chat = newer(fromMe);
    q.arrived([REF]);
    await flush();
    q.arrived([REF]);
    await flush();
    expect(s.pushed.slice(1)).toEqual([
      { kind: "decisions.removed", removed: [PUSH_M2] },
    ]);
    // The phone decodes it as it does a card's removal: the same payload, a suggestion's pushId in it.
    expectWire("push_decisions_removed_suggestion", {
      ...s.pushed[1],
      // A pushId is keyed per Mac: steady in the fixture.
      removed: ["0123456789abcdef"],
    });
    expect(readSuggestionPushes(s.d.pushes)).toEqual({});
    q.stop();
  }
});

test("suggestions-only-when-needed: the sweep drops what is past 14 days; two pushes written at once both land", async () => {
  const old = join(dir, "old.json");
  const fresh = join(dir, "fresh.json");
  writeFileSync(old, "{}");
  writeFileSync(fresh, "{}");
  const then = (NOW.getTime() - 15 * DAY) / 1000;
  utimesSync(old, then, then);
  const pushes = join(dir, "pushes.json");
  const ready = (ref: string, forMessage: string) => ({
    chat: { name: "x", ref, source: "whatsapp" },
    forMessage,
    state: "ready" as const,
    suggestions: [],
  });
  await Promise.all([
    recordSuggestionPush(
      ready(REF, "msg:a"),
      old,
      new Date(NOW.getTime() - 15 * DAY),
      pushes
    ),
    recordSuggestionPush(ready(REF, "msg:b"), fresh, NOW, pushes),
  ]);
  expect(Object.keys(readSuggestionPushes(pushes))).toHaveLength(2);
  await sweepSuggestions(NOW, dir, pushes);
  expect(existsSync(old)).toBe(false);
  expect(existsSync(fresh)).toBe(true);
  expect(
    Object.values(readSuggestionPushes(pushes)).map((p) => p.forMessage)
  ).toEqual(["msg:b"]);
});

test("suggestions-only-when-needed: the sweep of a folder not made yet (a fresh install) does nothing and still sweeps the pushes", async () => {
  const pushes = join(dir, "pushes.json");
  await recordSuggestionPush(
    {
      chat: { name: "x", ref: REF, source: "whatsapp" },
      forMessage: "msg:old",
      state: "ready",
      suggestions: [],
    },
    "gone.json",
    new Date(NOW.getTime() - 15 * DAY),
    pushes
  );
  await sweepSuggestions(NOW, join(dir, "not-made-yet"), pushes);
  expect(readSuggestionPushes(pushes)).toEqual({});
});

// Regression case chat-read-applies-deletions (suggestions): a deleted message or cut words never reach his provider.
test("chat-read-applies-deletions (suggestions, translate): a deleted newest message makes no call; a cut word reaches no prompt", async () => {
  const wa = fakeMessaging([{ chat: CHAT, members: ["+33600000009"] }]);
  const waId = (n: number) => `whatsapp:${CHAT}/3EB0${n}`;
  wa.add(CHAT, { at: ago(10 * MIN), id: waId(1), text: "meet at Joe's bar" });
  wa.add(CHAT, { at: ago(5 * MIN), fromMe: true, id: waId(2), text: "ok" });
  wa.add(CHAT, { at: ago(MIN), id: waId(3), text: "my secret code is 4421" });
  let deletions: Deletions = {
    ...NO_DELETIONS,
    refs: new Set([`msg:whatsapp|${waId(3)}`]),
  };
  const sources = () => [
    { label: "WhatsApp", messaging: wa.reads, name: "whatsapp" as const },
  ];
  const read = (ref: string) =>
    readSuggestionChat(ref, NOW, { deletions: () => deletions, sources });
  // His deleted newest message is no arrival: his own is the newest shown, so no call.
  expect(await suggestionsFor(REF, { ...deps(), chat: read })).toMatchObject({
    state: "none",
    why: "You answered last",
  });
  expect(asked).toHaveLength(0);

  const cut = `msg:whatsapp|${waId(1)}`;
  deletions = {
    ...NO_DELETIONS,
    cuts: new Map([[cut, [cutOf(cut, "meet at Joe's bar", 8, 13)]]]),
  };
  await suggestionsFor(REF, { ...deps(), chat: read });
  const translated: unknown[] = [];
  await translateText(
    { chat: REF, into: "th", text: "see you there" },
    {
      ask: (input) => {
        translated.push(input);
        return Promise.resolve({ text: "เจอกัน" });
      },
      chat: read,
      style: () => Promise.resolve(style),
    }
  );
  expect(asked).toHaveLength(1);
  expect(JSON.stringify(asked)).not.toContain("Joe");
  expect(JSON.stringify(asked)).toContain("secret code");
  expect(JSON.stringify(translated)).not.toContain("Joe");
});

// Regression case suggestions-never-race-agent: the real `watched` and `wokenSince` pieces, over a desk and a matter log.
test("suggestions-only-when-needed: a chat an agent's wait or a matter watches is watched, by the newest writer in a group too", async () => {
  const people = await readPeople();
  const GROUP = "120363000000000002@g.us";
  const fromAna = chatMessage({
    at: ago(MIN),
    id: `whatsapp:${GROUP}/3EB09`,
    sender: "Test Ana",
    text: "who's in?",
  });
  const group = chatWith({
    isGroup: true,
    messages: [fromAna],
    person: null,
    ref: `chat:whatsapp|${GROUP}`,
  });
  const probe = probeOf(group, GROUP, people);
  // The probe is the real arrival as a filter sees it (`messageMatchableOf`): its writer, its stored chat key.
  const arrival: SourceEvent = {
    at: fromAna.at,
    chat: GROUP,
    fromMe: false,
    id: fromAna.id,
    sender: "Test Ana",
    source: "whatsapp",
    text: fromAna.text,
  };
  const real = messageMatchableOf(
    messagePayloadOf(arrival, people),
    arrival,
    people
  );
  expect(probe).toMatchObject({
    chat: real.chat,
    isGroup: real.isGroup,
    people: real.people,
  });

  const { desk, dir: folder } = setup();
  const id = register(desk, {
    brief: "Test brief: answer Ana",
    folder,
    runtime: "fake",
  });
  await wakeDue(desk);
  expect(isChatWatchedByAgent(desk.db, probe, people)).toBe(false);
  await setWait(desk, on(desk, id), {
    events: [{ person: "test-ana" }],
    reason: "Ana's answer",
    until: ahead(HOUR),
  });
  expect(isChatWatchedByAgent(desk.db, probe, people)).toBe(true);
  // Another writer in that group wakes no one: the suggestion goes on.
  expect(
    isChatWatchedByAgent(
      desk.db,
      probeOf(
        { ...group, messages: [{ ...fromAna, sender: "+33600000077" }] },
        GROUP,
        people
      ),
      people
    )
  ).toBe(false);

  // A matter watching the 1:1 chat.
  const oneToOne = probeOf(chatWith(), CHAT, people);
  expect(isWatchedByMatter(oneToOne, people)).toBe(false);
  const [m] = seedMatters([WATCHED_MATTER]);
  appendMatterEvent({
    at: ago(HOUR),
    by: "code",
    kind: "watch",
    matterId: m?.id ?? "",
    watch: { ends: false, expects: "her answer", triggers: [{ chat: CHAT }] },
  });
  expect(isWatchedByMatter(oneToOne, people)).toBe(true);
  expect(mattersWatchingOf(oneToOne, people).map((x) => x.title)).toEqual([
    "Dinner",
  ]);
});

test("suggestions-only-when-needed: an agent woken for the chat since its first arrival (arrival, standing wait, matter) makes none; an earlier wake or another chat does", async () => {
  const { desk, waiting } = setup();
  const id = await waiting();
  const since = clock();
  const LID = "900000000000001@lid";
  // A WhatsApp `@lid` folds to its phone JID, as the source names the chat now.
  const foldRef = (r: string) => r.replace(LID, CHAT);
  const woken = () =>
    agentWakesSince(desk.db, since.toISOString()).some((w) =>
      isWakeFor(REF, w, foldRef)
    );
  const answerer = (eventId: string, payload: unknown, at = clock()) =>
    desk.db.run("insert into answerer_event values (?, ?, ?, ?)", [
      eventId,
      ARRIVAL_CONFIRMED,
      JSON.stringify(payload),
      at.toISOString(),
    ]);
  answerer(
    "a0",
    { chat: CHAT, id: "x", people: [], source: "whatsapp" },
    new Date(since.getTime() - MIN)
  );
  answerer("a1", { chat: "other", id: "y", people: [], source: "whatsapp" });
  expect(woken()).toBe(false);

  answerer("a2", { chat: LID, id: "z", people: [], source: "whatsapp" });
  expect(woken()).toBe(true);
  desk.db.run("delete from answerer_event");

  queue(desk.db, MESSAGE_RECEIVED, [
    {
      assignment: on(desk, id).id,
      eventId: `whatsapp:${CHAT}/3EB01`,
      payload: {
        at: since.toISOString(),
        chat: CHAT,
        id: "m",
        person: null,
        source: "whatsapp",
      },
    },
  ]);
  expect(woken()).toBe(true);
  desk.db.run("delete from event");

  queue(desk.db, MATTER_WOKE, [
    {
      assignment: on(desk, id).id,
      eventId: "w1",
      payload: {
        at: since.toISOString(),
        eventId: "w1",
        matter: "matter_222222222222",
        source: {
          at: since.toISOString(),
          sourceRef: `msg:whatsapp|whatsapp:${LID}/3EB02`,
        },
        why: "watch",
      },
    },
  ]);
  expect(woken()).toBe(true);
});

test("drafts-always-styled: suggestions and translate_text read the chat's stored style, and wait while it is made", async () => {
  const ref = canonicalChatRefOf(REF);
  const lines = [WARM];
  await Bun.write(
    communicationStylePath(ref),
    JSON.stringify({
      built: NOW.toISOString(),
      inputs: "a",
      lines,
      madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
      page: ref,
      schemaVersion: 2,
    })
  );
  try {
    const stored = { digest: styleDigestOf(lines), lines };
    expect(await suggestionDepsNow.style(REF)).toEqual(stored);
    expect(await translateDepsNow.style(REF)).toEqual(stored);
  } finally {
    rmSync(communicationStylePath(ref), { force: true });
  }
  // Wanted and not made yet: waited for, then none ("being made").
  writeFileSync(
    STYLE_WANTS,
    `${JSON.stringify({ at: NOW.toISOString(), ref, sample: ref })}\n`
  );
  try {
    expect(
      await readChatStyleWaited(REF, clock, { every: 1, ms: 5 })
    ).toBeUndefined();
  } finally {
    rmSync(STYLE_WANTS, { force: true });
  }
});
