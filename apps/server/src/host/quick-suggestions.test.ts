import { beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAY, MIN, SECOND } from "../core/clock";
import type { AgentQuestion } from "../memory/decisions/agent-question-lines";
import { chatKeyOf } from "../memory/draft-contest";
import { chatMessage } from "../test-data/messaging-fake";
import {
  readSuggestionPushes,
  type SuggestionChat,
  type SuggestionDeps,
  suggestionNeedOf,
  suggestionsFor,
} from "./quick-suggestions";
import {
  arrivalDelayMsOf,
  recordSuggestionPush,
  type SuggestionSyncDeps,
  startQuickSuggestions,
  sweepSuggestions,
} from "./suggestion-sync";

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
  expect(need(group("see you all"))).toBe("Not for you");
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
let style: { digest: string; lines: string[] } | undefined;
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
  style = { digest: "s1", lines: ["short, warm"] };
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

const syncDeps = (more: Partial<SuggestionSyncDeps> = {}) => {
  const timers: Timer[] = [];
  const made: string[] = [];
  let onDecisions: () => void = () => undefined;
  const d: SuggestionSyncDeps = {
    ...deps(),
    later: (ms, fn) => {
      const t = { fn, ms, stopped: false };
      timers.push(t);
      return () => {
        t.stopped = true;
      };
    },
    made: (a) => {
      made.push(a.chat.ref);
      return Promise.resolve();
    },
    onDecisions: (fn) => {
      onDecisions = fn;
      return () => undefined;
    },
    pushes: join(dir, "pushes.json"),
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
  return { d, decisions: () => onDecisions(), fire, made, timers };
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
  expect(s.made).toEqual([REF]);
  q.stop();

  const watched = syncDeps({ watched: () => Promise.resolve(true) });
  startQuickSuggestions(watched.d).arrived([REF]);
  await flush();
  expect(watched.timers.some((t) => t.ms === 75 * SECOND)).toBe(false);

  const woken = syncDeps({ wokenSince: () => true });
  startQuickSuggestions(woken.d).arrived([REF]);
  await flush();
  await woken.fire(75 * SECOND);
  expect(woken.made).toEqual([]);
});

test("fresh-draft-after-block: his typed card's block suggests at once, an agent's after its redraft time", async () => {
  const cards: AgentQuestion[] = [
    // A block already written at start is history.
    card({ id: "q_0", notSent: blockedAt(ago(DAY)) as never }),
  ];
  const s = syncDeps({ cards: () => cards });
  startQuickSuggestions(s.d);
  s.decisions();
  expect(s.timers.filter((t) => t.ms !== 60 * 60 * 1000)).toHaveLength(0);

  cards.push(
    card({
      id: "q_typed",
      notSent: blockedAt(ago(0)) as never,
      origin: "typed",
    })
  );
  s.decisions();
  await s.fire(0);
  expect(s.made).toEqual([REF]);

  cards.push(card({ id: "q_agent", notSent: blockedAt(ago(0)) as never }));
  s.decisions();
  s.decisions();
  expect(s.timers.filter((t) => t.ms === 2 * MIN)).toHaveLength(1);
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
