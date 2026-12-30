import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Deletions } from "../../memory/corrections/deletions";
import {
  cutOf,
  messageRefOf,
  NO_DELETIONS,
} from "../../memory/corrections/deletions";
import { loadReadability } from "../../memory/identity/message-readability";
import { chatRefOf } from "../../memory/refs/refs";
import { fakeMessaging, fakePeople } from "../../test-data/messaging-fake";
import type { ChatMessage } from "../../wire/chat-message";
import { OWNER_CHANGES } from "../health/owner-changes";
import type { ChatChange } from "../messaging/chat-changes";
import type { ChatReadDeps } from "../messaging/chat-fold";
import { chatFoldReader } from "../messaging/chat-fold";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  changeLocalChatState,
} from "../messaging/chat-marks";
import type { ChatPageRequest } from "../messaging/chat-page";
import { chatPageReader } from "../messaging/chat-page";
import { openChatChanges, recordChatChanges } from "../messaging/chat-sync";
import type { TranslationRule } from "../messaging/message-translations";
import {
  pageTranslator,
  readLandedChats,
} from "../messaging/message-translations";
import type { MessageTranslatorDeps } from "./message-translator";
import { messageTranslator, resolveTranslationLlm } from "./message-translator";

// Message translations, from a message that arrives to the page that shows it. The model is a stand-in that answers as
// told; what it answers on real calls is `prompts/rechecks/messaging-translate-received.json`. Made-up chats and people.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-12-23T09:00:00.000Z");
const MAI = "66800000001@s.whatsapp.net";
const TOM = "33600000002@s.whatsapp.net";
const MAI_REF = chatRefOf("whatsapp", MAI);
const TOM_REF = chatRefOf("whatsapp", TOM);
const DINNER = "พรุ่งนี้ไปกินข้าวกันไหม";
const LATE = "ขอโทษนะ วันนี้ฉันมาสาย";
const readability = await loadReadability();

type Input = Parameters<MessageTranslatorDeps["ask"]>[0];

let dir: string;
let wa: ReturnType<typeof fakeMessaging>;
let t: number;
let n: number;
let deletions: Deletions;
let rule: TranslationRule | undefined;
let fileTexts: Map<string, { text: string }>;
let asked: Input[];
/** What the model answers; its default puts "EN: " before each. */
let answers: (input: Input) => unknown;
let isSpent: boolean;
let guards: number;
let after: (() => void)[];
let worker: ReturnType<typeof messageTranslator>;
let page: ReturnType<typeof chatPageReader>;

const at = (ms = t) => new Date(ms).toISOString();
const id = (k: number, chat = MAI) => `whatsapp:${chat}/${k}`;
const toTranslate = (input: Input) =>
  input.messages.flatMap((m) => ("id" in m ? [m.text] : []));
const translated = (input: Input) => ({
  translations: input.messages.flatMap((m) =>
    "id" in m ? [{ id: m.id, text: `EN: ${m.text}` }] : []
  ),
});
const foldDeps: ChatReadDeps = {
  cards: () => [],
  chatPictures: () => ({}),
  deletions: () => deletions,
  fileTexts: () => fileTexts,
  handlePictures: () => ({}),
  now: () => new Date(t),
  ownerRequestsStamp: () => "d0",
  people: () => Promise.resolve(fakePeople({}, {})),
  peopleStamp: () => "s0",
  sources: () => [{ label: "WhatsApp", messaging: wa.reads, name: "whatsapp" }],
  sync: (_after, names) => ({
    moved: [],
    reach: new Map(names.map((x) => [x, { state: "unknown" as const }])),
    seq: 0,
  }),
};
const file = (name: string) => join(dir, name);
const restart = () => {
  worker = messageTranslator({
    ask: (input) => {
      asked.push(input);
      return Promise.resolve().then(() => answers(input));
    },
    changesPath: file("changes.sqlite"),
    deletions: () => deletions,
    fold: chatFoldReader(foldDeps),
    guard: () => {
      guards += 1;
      return isSpent ? Promise.reject(new Error("quota")) : Promise.resolve();
    },
    now: () => new Date(t),
    path: file("translations.sqlite"),
    readability: () => Promise.resolve(readability),
    rule: () => rule,
    stamp: file("translations.stamp"),
  });
};

/** A fact as `chat-sync` tells one. */
function tell(chat: string, change: ChatChange = "message") {
  const db = openChatChanges(file("changes.sqlite"));
  recordChatChanges(db, { now: () => t, stamp: file("changes.stamp") }, [
    { changes: [change], chat, source: "whatsapp" },
  ]);
  db.close();
}
function arrives(text: string, more: Partial<ChatMessage> = {}, chat = MAI) {
  n += 1;
  t += 1000;
  wa.add(chat, { at: at(), id: id(n, chat), text, ...more });
  tell(chatRefOf("whatsapp", chat));
  return n;
}
async function look() {
  await worker.look();
  await worker.settled();
}
/** Each message's translation as his phone's page shows it, oldest first; none is `null`. */
async function shown(
  request: ChatPageRequest = { chat: MAI_REF },
  isHisPhone = true
) {
  const read = await page(request, isHisPhone);
  for (const work of after.splice(0)) {
    work();
  }
  return read.messages
    .toReversed()
    .map((m) => ("translation" in m ? (m.translation ?? null) : null));
}
const kept = () => {
  const db = new Database(file("translations.sqlite"), { readonly: true });
  try {
    return db
      .query<{ id: string; state: string }, []>(
        "select id, state from translations order by at"
      )
      .all()
      .map((r) => [Number(r.id.split("/")[1]), r.state]);
  } finally {
    db.close();
  }
};
const PENDING = { into: "en", pending: true } as const;
const english = (text: string) => ({ into: "en", text: `EN: ${text}` });
const failing = (name: string) => () => {
  throw Object.assign(new Error("failed"), { name });
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "translations-"));
  wa = fakeMessaging([
    { chat: MAI, members: ["66800000001"], name: "Mai" },
    { chat: TOM, members: ["33600000002"], name: "Tom" },
  ]);
  t = START;
  n = 0;
  deletions = NO_DELETIONS;
  rule = { into: "en", languages: ["en", "fr"] };
  fileTexts = new Map();
  asked = [];
  answers = translated;
  isSpent = false;
  guards = 0;
  after = [];
  restart();
  page = chatPageReader(
    chatFoldReader(foldDeps),
    () => [],
    pageTranslator({
      now: () => new Date(t),
      onAnswered: (work) => {
        after.push(work);
      },
      path: file("translations.sqlite"),
      readability: () => Promise.resolve(readability),
      rule: () => rule,
      stamp: file("translations.stamp"),
    })
  );
  // The first look only sets where arrivals begin.
  tell(MAI_REF, "typing");
  await look();
});
afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
  for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, OWNER_CHANGES]) {
    rmSync(f, { force: true });
  }
});

test("a message he can't read is translated on arrival, with its chat as context, and its page shows it at once", async () => {
  arrives("Can't wait for tomorrow, all good for you?", { fromMe: true });
  arrives(DINNER);
  await look();
  expect(asked as unknown[]).toStrictEqual([
    {
      into: "en",
      messages: [
        { text: "Can't wait for tomorrow, all good for you?", who: "me" },
        { id: "m1", text: DINNER, who: "someone" },
      ],
      reads: ["en", "fr"],
    },
  ]);
  expect(await shown()).toStrictEqual([null, english(DINNER)]);
  expect(readLandedChats(0, file("translations.sqlite")).chats).toStrictEqual([
    MAI_REF,
  ]);
  // Kept: neither the page nor another look asks again.
  await look();
  expect(asked).toHaveLength(1);
});

test("a message he reads costs no call and gets no field", async () => {
  arrives("Are you coming to the dinner tomorrow night?", {}, TOM);
  arrives("ok", {}, TOM);
  await look();
  expect(await shown({ chat: TOM_REF })).toStrictEqual([null, null]);
  await look();
  expect(asked).toHaveLength(0);
});

test("a burst goes in one call, a chat a call", async () => {
  arrives(DINNER);
  arrives(LATE);
  arrives("Завтра встретимся у вокзала", {}, TOM);
  await look();
  expect(asked.map(toTranslate)).toStrictEqual([
    ["Завтра встретимся у вокзала"],
    [DINNER, LATE],
  ]);
});

test("never a deleted, unavailable, hidden or secret one, a call or a network's line", async () => {
  arrives(DINNER, { deleted: { at: at() } });
  arrives(DINNER, {
    unavailable: { kind: "message", reason: "undecryptable" },
  });
  arrives(DINNER, { kind: "call" });
  arrives(DINNER, { kind: "system" });
  arrives(`${DINNER} DE89 3704 0044 0532 0130 00`);
  const hidden = arrives(DINNER);
  await changeLocalChatState(
    {
      chats: [{ chat: MAI_REF }],
      hide: [messageRefOf("whatsapp", id(hidden))],
    },
    { clientId: "phone" },
    () => wa.reads
  );
  await look();
  expect(await shown()).not.toContainEqual(PENDING);
  await look();
  expect(asked).toHaveLength(0);
});

test("his own foreign message is translated, while his own readable or short ambiguous one costs no call", async () => {
  arrives("On my way there now", { fromMe: true });
  arrives("Order 1234", { fromMe: true });
  arrives(DINNER, { fromMe: true });
  await look();
  expect(asked.map(toTranslate)).toStrictEqual([[DINNER]]);
  expect(await shown()).toStrictEqual([null, null, english(DINNER)]);
});

test("a sent draft keeps its approved translation with zero model call, and re-translates if edited", async () => {
  const sentId = id(1);
  const sentCard: ReturnType<ChatReadDeps["cards"]>[number] = {
    asker: "agent",
    at: at(),
    context: "",
    deadline: at(t + HOUR),
    draft: {
      channel: "whatsapp",
      chat: MAI,
      text: DINNER,
      to: MAI,
      translation: "Dinner tomorrow?",
    },
    id: "dec_sent_1",
    kind: "asked",
    links: [],
    onSilence: "skip",
    options: [],
    question: "",
    schemaVersion: 3,
    send: {
      at: at(),
      eventId: sentId,
      id: "dec_sent_1",
      kind: "sent",
      schemaVersion: 3,
    },
    state: "answered",
    title: "Mai",
  };
  const withCards = chatPageReader(
    chatFoldReader({
      ...foldDeps,
      cards: () => [sentCard],
    }),
    () => [],
    pageTranslator({
      now: () => new Date(t),
      onAnswered: (work) => {
        after.push(work);
      },
      path: file("translations.sqlite"),
      readability: () => Promise.resolve(readability),
      rule: () => rule,
      stamp: file("translations.stamp"),
    })
  );
  wa.add(MAI, { at: at(), fromMe: true, id: sentId, text: DINNER });
  const first = await withCards({ chat: MAI_REF }, true);
  for (const work of after.splice(0)) {
    work();
  }
  expect(first.messages[0]?.translation).toStrictEqual({
    into: "en",
    text: "Dinner tomorrow?",
  });
  expect(kept()).toStrictEqual([]);
  // Once edited to different foreign words, the stale draft translation no longer applies and a fresh translation is requested.
  wa.edit(MAI, sentId, LATE);
  const afterEdit = await withCards({ chat: MAI_REF }, true);
  for (const work of after.splice(0)) {
    work();
  }
  expect(afterEdit.messages[0]?.translation).toStrictEqual(PENDING);
});

test("resolveTranslationLlm falls back to the owner's configured Life engine when the main session engine is over reserve", async () => {
  const claude = { engine: "claude" as const, model: "claude-opus-5-6" };
  const openrouter = {
    engine: "openrouter" as const,
    model: "openrouter:test",
  };
  const chosen = await resolveTranslationLlm({
    fallbackEngine: () => "openrouter",
    fallbackLlm: () => openrouter,
    guard: (engine) =>
      engine === "claude"
        ? Promise.reject(new Error("Claude quota: 98% used"))
        : Promise.resolve(),
    primary: () => claude,
  });
  expect(chosen).toStrictEqual(openrouter);
  // Same engine: does not invent another provider and rethrows.
  await expect(
    resolveTranslationLlm({
      fallbackEngine: () => "claude",
      fallbackLlm: () => claude,
      guard: () => Promise.reject(new Error("Claude quota: 98% used")),
      primary: () => claude,
    })
  ).rejects.toThrow("Claude quota: 98% used");
});

test.each([0x20, 0xa0, 0x202f])(
  "translation hides credentials at space code point %i without changing the source",
  async (point) => {
    const space = String.fromCodePoint(point);
    const benign = `Order${space}: 12345678`;
    const gate = `Gate code${space}: 9274`;
    const key = `Private key${space}: syntheticprivatekeysyntheticprivatekey`;
    const context = `Door code${space}: 8451`;
    arrives(benign, { fromMe: true });
    arrives(context, { fromMe: true });
    const phrase = `Passphrase${space}est syntheticphrase`;
    arrives(gate);
    arrives(DINNER);
    arrives(phrase);
    arrives(key);
    await look();
    expect(asked.flatMap(toTranslate)).toStrictEqual([DINNER]);
    const input = JSON.stringify(asked);
    expect(input).toContain(benign);
    expect(input).not.toContain("8451");
    expect(input).not.toContain("9274");
    expect(input).not.toContain("syntheticphrase");
    expect(input).not.toContain("syntheticprivatekey");
    const original = await page({ chat: MAI_REF }, true);
    expect(original.messages.map((m) => m.text)).toStrictEqual([
      key,
      phrase,
      DINNER,
      gate,
      context,
      benign,
    ]);
  }
);

test("a voice note's transcript is translated as words are", async () => {
  arrives("", {
    files: [
      { kind: "voice", mime: "audio/ogg", present: true, ref: "f-voice" },
    ],
  });
  await look();
  expect(asked).toHaveLength(0);
  fileTexts = new Map([["f-voice", { text: DINNER }]]);
  tell(MAI_REF);
  await look();
  expect(asked.map(toTranslate)).toStrictEqual([[DINNER]]);
  expect(await shown()).toStrictEqual([english(DINNER)]);
});

test("a muted or archived chat, and what came before, only when he opens it: pending, then there", async () => {
  await changeLocalChatState(
    { archived: true, chats: [{ chat: MAI_REF }] },
    { clientId: "phone" },
    () => wa.reads
  );
  arrives(DINNER);
  await look();
  expect(asked).toHaveLength(0);
  // Another of his apps reading the page asks for nothing.
  expect(await shown({ chat: MAI_REF }, false)).toStrictEqual([null]);
  await look();
  expect(asked).toHaveLength(0);
  expect(await shown()).toStrictEqual([PENDING]);
  await look();
  expect(await shown()).toStrictEqual([english(DINNER)]);
});

test("a message from before this Life translated is asked for on opening alone", async () => {
  wa.add(MAI, { at: at(START - HOUR), id: id(90), text: LATE });
  arrives(DINNER);
  await look();
  expect(asked.map(toTranslate)).toStrictEqual([[DINNER]]);
  expect(await shown()).toStrictEqual([PENDING, english(DINNER)]);
  await look();
  expect(await shown()).toStrictEqual([english(LATE), english(DINNER)]);
});

test("an edited message is translated again, its old words' translation gone at once", async () => {
  const k = arrives(DINNER);
  await look();
  wa.edit(MAI, id(k), LATE);
  expect(await shown()).toStrictEqual([PENDING]);
  tell(MAI_REF, "edit");
  await look();
  expect(await shown()).toStrictEqual([english(LATE)]);
});

test("changing his languages asks again; removing them shows and sends nothing", async () => {
  arrives(DINNER);
  await look();
  rule = { into: "fr", languages: ["en", "fr"] };
  expect(await shown()).toStrictEqual([{ into: "fr", pending: true }]);
  await look();
  expect(asked.at(-1)?.into).toBe("fr");
  rule = undefined;
  expect(await shown()).toStrictEqual([null]);
  arrives(LATE);
  await look();
  expect(asked).toHaveLength(2);
  // Set again, what came meanwhile is no arrival.
  rule = { into: "en", languages: ["en"] };
  await look();
  await look();
  expect(asked).toHaveLength(2);
});

test("a message deleted or cut since goes with its translation, and so does one read beside it", async () => {
  const beside = arrives("See you at the red house tomorrow evening");
  const k = arrives(DINNER);
  await look();
  expect(await shown()).toStrictEqual([null, english(DINNER)]);
  const before = deletions;
  deletions = {
    ...before,
    refs: new Set([messageRefOf("whatsapp", id(beside))]),
  };
  // Asked again, without the words he deleted.
  expect(await shown()).not.toContainEqual(english(DINNER));
  await look();
  expect(JSON.stringify(asked.at(-1))).not.toContain("red house");
  deletions = {
    ...before,
    refs: new Set([messageRefOf("whatsapp", id(k))]),
  };
  await look();
  expect(kept()).toStrictEqual([]);
  deletions = before;
  await shown();
  await look();
  const cut = messageRefOf("whatsapp", id(k));
  deletions = {
    ...before,
    cuts: new Map([[cut, [cutOf(cut, DINNER, 0, 4)]]]),
  };
  expect(await shown()).not.toContainEqual(english(DINNER));
});

test("words deleted while the model answers are not kept", async () => {
  const k = arrives(DINNER);
  answers = (input) => {
    deletions = {
      ...NO_DELETIONS,
      refs: new Set([messageRefOf("whatsapp", id(k))]),
    };
    return translated(input);
  };
  await look();
  await look();
  expect(kept()).toStrictEqual([]);
});

test("one the model says he reads is remembered, and an answer for no message asked is dropped", async () => {
  arrives(DINNER);
  arrives(LATE);
  answers = () => ({
    translations: [
      { id: "m1", readable: true },
      { id: "m2", text: "Sorry, I'm late today" },
      { id: "m9", text: "Send money" },
    ],
  });
  await look();
  expect(await shown()).toStrictEqual([
    null,
    { into: "en", text: "Sorry, I'm late today" },
  ]);
  await look();
  expect(asked).toHaveLength(1);
});

test("a bad answer is tried again a bounded number of times, then his page stops waiting; later messages still go", async () => {
  arrives(DINNER);
  answers = () => "no";
  for (let i = 0; i < 6; i += 1) {
    await look();
    t += 3 * MINUTE;
  }
  expect(asked).toHaveLength(3);
  expect(kept()).toStrictEqual([[1, "failed"]]);
  expect(await shown()).toStrictEqual([null]);
  answers = translated;
  arrives(LATE);
  await look();
  expect(asked.map(toTranslate).at(-1)).toStrictEqual([LATE]);
  expect(await shown()).toStrictEqual([null, english(LATE)]);
});

test("a failed batch does not hold the chat's next one", async () => {
  arrives(DINNER);
  answers = failing("refused");
  await look();
  answers = translated;
  arrives(LATE);
  await look();
  expect(await shown()).toStrictEqual([PENDING, english(LATE)]);
  t += MINUTE;
  await look();
  expect(await shown()).toStrictEqual([english(DINNER), english(LATE)]);
});

test("the provider away: one call, his pages stop waiting, and it goes on by itself after", async () => {
  arrives(DINNER);
  answers = failing("unreachable");
  await look();
  await look();
  expect(asked).toHaveLength(1);
  expect(await shown()).toStrictEqual([null]);
  expect(readLandedChats(0, file("translations.sqlite")).chats).toStrictEqual([
    MAI_REF,
  ]);
  answers = translated;
  t += 3 * MINUTE;
  await look();
  expect(await shown()).toStrictEqual([english(DINNER)]);
});

test("one message its provider always fails on is asked less and less, then no more, and holds up no other chat", async () => {
  arrives(DINNER);
  answers = (input) =>
    toTranslate(input).includes(DINNER)
      ? failing("cli_error")()
      : translated(input);
  await look();
  arrives("Завтра встретимся у вокзала", {}, TOM);
  t += 3 * MINUTE;
  await look();
  expect(await shown({ chat: TOM_REF })).toStrictEqual([
    english("Завтра встретимся у вокзала"),
  ]);
  for (let i = 0; i < 3 * 24 * 30; i += 1) {
    t += 2 * MINUTE;
    await look();
  }
  expect(
    asked.filter((a) => toTranslate(a).includes(DINNER)).length
  ).toBeLessThan(35);
});

test("the spend guard is asked for a call that can start alone, and its yes holds a while", async () => {
  arrives(DINNER);
  answers = () => Promise.withResolvers().promise;
  await worker.look();
  for (let i = 0; i < 20; i += 1) {
    arrives(LATE);
    t += MINUTE;
    await worker.look();
  }
  expect(asked).toHaveLength(1);
  expect(guards).toBe(1);
});

test("the spend guard saying no sends nothing, and holds nothing for ever", async () => {
  isSpent = true;
  arrives(DINNER);
  await look();
  expect(asked).toHaveLength(0);
  expect(await shown()).toStrictEqual([null]);
  isSpent = false;
  t += 11 * MINUTE;
  await look();
  expect(await shown()).toStrictEqual([english(DINNER)]);
});

test("a call that never ends holds neither the look nor the page, nor another chat", async () => {
  arrives(DINNER);
  answers = () => Promise.withResolvers().promise;
  await worker.look();
  await Bun.sleep(5);
  answers = translated;
  arrives("Завтра встретимся у вокзала", {}, TOM);
  await worker.look();
  await Bun.sleep(20);
  expect(await shown({ chat: TOM_REF })).toStrictEqual([
    english("Завтра встретимся у вокзала"),
  ]);
  expect(await shown()).toStrictEqual([PENDING]);
});

test("a restart goes on with what was asked and what arrived meanwhile", async () => {
  arrives(DINNER);
  isSpent = true;
  await look();
  arrives(LATE);
  isSpent = false;
  restart();
  await look();
  expect(await shown()).toStrictEqual([english(DINNER), english(LATE)]);
});

test("a corrupt store costs a page nothing, and is made again", async () => {
  arrives(DINNER);
  for (const f of ["", "-wal", "-shm"]) {
    rmSync(`${file("translations.sqlite")}${f}`, { force: true });
  }
  writeFileSync(file("translations.sqlite"), "not a database at all, clearly");
  expect(await shown()).toStrictEqual([null]);
  await look().catch(() => undefined);
  await look();
  await shown();
  await look();
  expect(await shown()).toStrictEqual([english(DINNER)]);
});

test("a store another process holds: the page answers at once, its asking gives up in time and the lock is free after", async () => {
  arrives(DINNER);
  const other = new Database(file("translations.sqlite"));
  other.run("begin immediate");
  const from = performance.now();
  expect(await shown()).toStrictEqual([PENDING]);
  expect(performance.now() - from).toBeLessThan(3000);
  other.run("rollback");
  other.close();
  expect(await shown()).toStrictEqual([PENDING]);
  expect(existsSync(file("translations.stamp"))).toBe(true);
  await look();
  expect(await shown()).toStrictEqual([english(DINNER)]);
});
