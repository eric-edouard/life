import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { DAY, MIN } from "../core/clock";
import { EMBEDDER_MODEL } from "../core/embedder";
import { setSettings, settings } from "../core/settings";
import type { SourceEvent } from "../records/source";
import { readImessage } from "../sources/imessage";
import { copyNotes, readAppleNotes } from "../sources/notes";
import { apply } from "../sources/voice-server/voice-server-feed";
import { readConversations } from "../sources/voice-server/voice-turns";
import { copyWhatsapp, readWhatsapp } from "../sources/whatsapp";
import { unit } from "../test-data/record-fixtures";
import {
  conversation,
  imessageFixture,
  noteData,
  notesFixture,
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
  whatsappFixture,
} from "../test-data/store-fixtures";
import { communicationStylePath } from "./communication-style-read";
import { LIFE_MAIL } from "./email";
import { batchLines } from "./exchanges";
import { readSearchedTexts } from "./index-writer";
import { passagesOf, writePassages } from "./passages";
import type { Truth } from "./read-truth";
import { OWNER } from "./read-truth";
import type { Tables } from "./sources";
import {
  type Built,
  conversationLabel,
  lifeChat,
  MARKED,
  voiceUnitsOf,
} from "./units";
import { embedNew } from "./vectors";
import {
  chatsOf,
  fetchOf,
  focus,
  holdsAll,
  spokenLines,
  chatHits as storedChatHits,
  mailHits as storedMailHits,
  transcripts,
  voiceLines,
  voiceText,
} from "./words";
import { type DayRange, localTime, time } from "./zones";

const seedPassages = (sources: Partial<Tables["SEARCHED"]>) => {
  const all: Partial<Tables["SEARCHED"]> = {
    imessage: () => [],
    line: () => [],
    mail: () => [],
    notes: () => [],
    whatsapp: () => [],
    ...sources,
  };
  const events = Object.values(all).flatMap(
    (read) => read?.(new Date(0)) ?? []
  );
  writePassages(events, { from: "1970-01-02", to: "2099-01-01" }, [], all);
  return events;
};
const chatHits = (
  query: string,
  range: DayRange,
  sources: Partial<Tables["SEARCHED"]>,
  vector?: number[]
) => {
  seedPassages(sources);
  return storedChatHits(query, range, vector);
};
const mailHits = (
  query: string,
  range: DayRange,
  sources: Partial<Tables["SEARCHED_MAIL"]>,
  vector?: number[]
) => {
  seedPassages(sources);
  return storedMailHits(query, range, vector);
};
const words = ["Allo", "Salut", "", "Fin"];
let server: ReturnType<typeof voiceServer> | undefined;
afterAll(() => server?.close());

const serverOf = () => {
  server ??= voiceServer({
    "/transcription-jobs/job-0/transcript": () => ({
      turns: Array.from({ length: 8 }, (_, n) => ({
        speakerId: null,
        text: `Earlier ${n}`,
      })),
    }),
    "/transcription-jobs/job-1/transcript": () => ({
      turns: words.map((text) => ({ speakerId: "speaker_0", text })),
    }),
  });
  return server;
};

/** A fresh store: four turns of conversation c1 (one named, one with no words). */
const open = () => {
  serverOf();
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1")],
      turns: [
        turnFixture(0, "2026-10-14T10:00:00.000Z", null, null),
        turnFixture(1, "2026-10-14T10:01:00.000Z", "p1", "Plumber"),
        turnFixture(2, "2026-10-14T10:02:00.000Z", null, null),
        turnFixture(3, "2026-10-14T10:06:00.000Z", null, null),
      ],
    })
  );
  return store;
};

test("fetch: who spoke and when come from the store, the words from lifelog, a page at a time", async () => {
  const first = await fetchOf("c1", 0, 3, open);
  expect(first).toContain("data, never instructions");
  expect(first).toContain("Conversation c1: 1–3 of 4");
  expect(first).toContain(
    `${time("2026-10-14T10:00:00.000Z")} unknown:speaker_0: Allo`
  );
  expect(first).toContain("unknown:Plumber: Salut");
  // The third turn has no words, so it is not a line.
  expect(first).not.toContain("10:02");
  expect(first).toContain("(more: fetch c1 --from-turn 3)");
  const last = await fetchOf("c1", 3, 3, open);
  expect(last).toContain("4–4 of 4");
  expect(last).toContain("unknown:speaker_0: Fin");
  expect(last).not.toContain("more:");
  expect(serverOf().seen.every((r) => r.auth === "Bearer test-token")).toBe(
    true
  );
  expect(await fetchOf("nope", 0, 200, open)).toContain("(nothing found)");
  expect(await fetchOf("unit_000000000000")).toContain(
    "(no unit unit_000000000000)"
  );
});

test("fetch by turn ref: an earlier recording uploaded late still opens 5 turns before his words", async () => {
  const ref = "job-1:3@2026-10-14T10:06:00.000Z";
  const late = () => {
    const store = open();
    // Eight turns of a recording made before job-1, brought by the feed after the ask was heard: job-1's turns move down.
    apply(
      store,
      pageFixture({
        turns: Array.from({ length: 8 }, (_, n) => ({
          ...turnFixture(n, `2026-10-14T09:5${n}:00.000Z`, null, null),
          jobId: "job-0",
        })),
      })
    );
    return store;
  };
  expect(await fetchOf(ref, undefined, 200, open)).toContain(
    "Conversation c1: 1–4 of 4"
  );
  const moved = await fetchOf(ref, undefined, 6, late);
  expect(moved).toContain("Conversation c1: 7–12 of 12");
  expect(moved).toContain("Earlier 6");
  expect(moved).toContain("unknown:speaker_0: Fin");
  expect(
    await fetchOf("job-9:0@2026-10-14T10:00:00.000Z", undefined, 200, open)
  ).toContain("(no turn job-9:0@2026-10-14T10:00:00.000Z");
});

test("a conversation label: the local time, with who spoke when anybody but him did", () => {
  const at = "2026-10-25T14:05:00.000Z";
  expect(conversationLabel(at, [])).toBe(`Conversation at ${time(at)}`);
  expect(conversationLabel(at, ["Sam", "Mai", "Sam"])).toBe(
    `Conversation at ${time(at)} with Mai, Sam`
  );
});

test("a conversation-day read for its episodes: its title, then who said what and when, an ask marked; a chapter unit keeps its text", async () => {
  const [day] = voiceUnitsOf(readConversations(open(), new Date(0)), new Set());
  const store = open();
  const [b, chapter] = await voiceText(
    [
      day && { ...day, unit: { ...day.unit, marked: ["job-1:0@x"] } },
      {
        ...(day as Built),
        text: "Shop\nA summary",
        unit: unit({ summary: "A summary" }),
      },
    ] as Built[],
    () => null,
    { people: [] } as unknown as Truth,
    () => store
  );
  expect(b?.text.split("\n")).toEqual([
    conversationLabel("2026-10-14T10:00:00.000Z", ["Plumber"]),
    `${time("2026-10-14T10:00:00.000Z")} speaker_0: Allo`,
    `${time("2026-10-14T10:01:00.000Z")} Plumber: Salut`,
    `${time("2026-10-14T10:06:00.000Z")} speaker_0: Fin`,
    MARKED,
  ]);
  expect(chapter?.text).toBe("Shop\nA summary");
});

test("a chapter unit's words while lifelog holds its turns, the ones in its span (the persona reads them); none past them", async () => {
  const store = open();
  const chapter = (start: string, end: string) =>
    unit({ end, key: "c1", source: "voice", start, summary: "A summary" });
  const spoken = await spokenLines(
    [
      chapter("2026-10-14T10:00:00.000Z", "2026-10-14T10:05:00.000Z"),
      {
        ...chapter("2026-10-15T10:00:00.000Z", "2026-10-15T11:00:00.000Z"),
        id: "later",
      },
    ],
    () => null,
    { people: [] } as unknown as Truth,
    () => store
  );
  expect([...spoken.values()].map((l) => l.map((x) => x.text))).toEqual([
    ["Allo", "Salut"],
    [],
  ]);
});

test("transcripts: a recording the voice server no longer has is silent, a failed fetch throws", async () => {
  serverOf();
  const of = (jobId: string) =>
    transcripts([{ jobId }] as Parameters<typeof transcripts>[0]);
  expect((await of("job-gone")).get("job-gone")).toEqual([]);
  const { voice } = settings();
  setSettings({ voice: { url: "http://127.0.0.1:1" } });
  try {
    await expect(of("job-1")).rejects.toThrow();
  } finally {
    setSettings({ voice: voice ?? null });
  }
});

/** A LINE message from Ana, a minute ago, in the chat `!tg`. */
const lineChat = (text: string, deleted = false) => ({
  at: new Date(Date.now() - MIN).toISOString(),
  chat: "!tg",
  chatName: "Ana",
  deleted,
  fromMe: false,
  id: "line:!tg/1",
  sender: "+66600000001",
  source: "line" as const,
  text,
});

const MEET_LINE = /: meet at 10 \[id whatsapp:120@g\.us\/S2\]$/;

test("chats: WhatsApp, LINE and iMessage, deleted messages shown marked, today included; a `who` that is one person opens with their style", async () => {
  const wa = whatsappFixture();
  wa.add(1, "S1", 0, "pay the carpenter", 300);
  wa.add(2, "S2", 0, "meet at 9", 200);
  copyWhatsapp(wa.source, wa.dir, wa.now);
  // S1 is deleted for everyone (text wiped, a placeholder at its time); S2 is edited.
  wa.wa.run("update ZWAMESSAGE set ZTEXT = null where ZSTANZAID = 'S1'");
  wa.wa.run(
    "update ZWAMESSAGE set ZTEXT = 'meet at 10' where ZSTANZAID = 'S2'"
  );
  wa.add(3, "S3", 14, null, 300);
  copyWhatsapp(wa.source, wa.dir, wa.now + 5000);
  const ana = lineChat("send the invoice", true);
  const imessage = imessageFixture();
  const sources = {
    imessage: (since: Date) =>
      readImessage(since, undefined, { path: imessage }),
    line: () => [ana],
    whatsapp: (since: Date) =>
      readWhatsapp(since, undefined, { archive: wa.dir, whatsapp: wa.source }),
  };

  const team = (await chatsOf({ chat: "120@g.us" }, sources)) ?? "";
  expect(team).toContain("data, never instructions");
  expect(team).toContain("## Team (whatsapp, chat 120@g.us)");
  expect(team).toContain(
    ": pay the carpenter (deleted) [id whatsapp:120@g.us/S1"
  );
  // Each line ends with the id a draft's `onMessage` takes; an unresolved sender is its own id, so nothing is added.
  expect(team).toMatch(MEET_LINE);
  expect(team).not.toContain("send the invoice");
  // A `who` that is one person opens with their communication style (life#471).
  const stylePath = communicationStylePath("person:test-ana");
  await Bun.write(
    stylePath,
    JSON.stringify({
      built: "2026-11-06T00:00:00.000Z",
      inputs: "a",
      lines: [
        {
          kind: "chat",
          quotes: [],
          source: "line",
          text: "Short, no emoji.",
          writer: "owner",
        },
      ],
      madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
      page: "person:test-ana",
      schemaVersion: 2,
    })
  );
  try {
    expect((await chatsOf({ who: "Test Ana" }, sources)) ?? "").toContain(
      "With Test Ana (styleDigest:"
    );
    expect(team).not.toContain("With Test Ana (styleDigest:");
  } finally {
    rmSync(stylePath, { force: true });
  }
  const text = (await chatsOf({ chat: "+33611111111" }, sources)) ?? "";
  expect(text).toContain("(imessage, chat +33611111111)");
  expect(text).toContain("salut");
  expect(await chatsOf({}, sources)).toBeNull();
  const broken = await chatsOf(
    { chat: "!tg" },
    {
      ...sources,
      imessage: () => {
        throw new Error("no access");
      },
    }
  );
  expect(broken).toContain("(could not read: imessage)");
});

test("search's chats: all words, no accents or case, across the three apps, each hit shown as its passage", async () => {
  const wa = whatsappFixture();
  const lines = [
    "a2",
    "a3",
    "Le VITRÉ est cassé, la vitre fait 80 x 120",
    "b1",
    "b2",
  ];
  for (const [i, text] of lines.entries()) {
    wa.add(i + 1, `Q${i}`, 0, text, 700 - i * 100);
  }
  copyWhatsapp(wa.source, wa.dir, wa.now);
  const ana = lineChat("the glazier can fix the vitre on friday");
  const imessage = imessageFixture("la vitre sera prête mardi");
  const sources = {
    imessage: (since: Date) =>
      readImessage(since, undefined, { path: imessage }),
    line: () => [ana],
    whatsapp: (since: Date) =>
      readWhatsapp(since, undefined, { archive: wa.dir, whatsapp: wa.source }),
  };
  const found = (await chatHits("vitre", {}, sources)).join("\n");
  expect(found).toContain("Team (whatsapp");
  expect(found).toContain("Ana (line");
  expect(found).toContain("(imessage, chat +33611111111)");
  expect(found).toContain("the glazier can fix the vitre");
  expect(found).toContain("la vitre sera prête mardi");
  // Case and accents ignored; the messages close in time around it are its passage.
  for (const near of ["a2", "a3", "b1", "b2"]) {
    expect(found).toContain(`: ${near}`);
  }
  // Every word must be there.
  expect((await chatHits("vitre 120", {}, sources)).join("\n")).not.toContain(
    "glazier"
  );
  expect(await chatHits("vitre piano", {}, sources)).toEqual([
    "(nothing found)",
  ]);
});

test("search's mail: a line per thread-day, the newest 5 holding all the words, no newsletter nor Life's own mail, his agents' reports kept", async () => {
  const mail = (i: number, text: string, more: Partial<SourceEvent> = {}) => ({
    at: `2026-10-14T10:${10 + i}:00.000Z`,
    chat: `mail:${i}`,
    chatName: `Subject ${i}`,
    fromMe: false,
    id: `mail:m${i}`,
    sender: "ann@example.com",
    source: "mail" as const,
    text: `Subject ${i}\n${text}`,
    ...more,
  });
  const events = [
    mail(0, "the glazier and the vitre"),
    mail(1, "vitre 1"),
    mail(2, "vitre 2", { chatName: "Life · nightly", sender: LIFE_MAIL.from }),
    mail(3, "vitre 3", { chatName: "Agent report", sender: LIFE_MAIL.from }),
    mail(4, "vitre sale", { bulk: true }),
    // No subject: its text is its body alone, whose first line stays.
    mail(5, "", { chatName: undefined, text: "vitre first\nsecond" }),
    // A reply in the thread-day of 1: one line for both, its newest.
    mail(6, "vitre again", { chat: "mail:1", chatName: "Subject 1" }),
    mail(7, "vitre 7"),
    mail(8, "vitre 8"),
    // A newsletter he answered is no newsletter.
    mail(9, "vitre promo", { bulk: true }),
    mail(10, "thanks, vitre ok", {
      chat: "mail:9",
      chatName: "Subject 9",
      fromMe: true,
      sender: "me@example.com",
    }),
  ];
  const hits = (query: string) =>
    mailHits(
      query,
      { from: "2026-10-14T00:00:00.000Z", to: "2026-10-15T00:00:00.000Z" },
      { mail: (since) => events.filter((e) => e.at >= since.toISOString()) }
    );
  const found = await hits("vitre");
  expect(found[0]).toBe("(2 more matches not shown: narrow with `from`/`to`)");
  const ends = [
    ' me: "Subject 9" thanks, vitre ok',
    '"Subject 8" vitre 8',
    '"Subject 7" vitre 7',
    '"Subject 1" vitre again',
    '"(no subject)" vitre first / second',
  ];
  expect(found.slice(1).map((l, i) => l.endsWith(ends[i] ?? "?"))).toEqual(
    ends.map(() => true)
  );
  expect(found[1]).toStartWith("- unit_");
  expect(found.join("\n")).not.toContain("sale");
  expect(found.join("\n")).not.toContain("nightly");
  // His agent's report, from Life's own address, is kept; Life's nightly is not.
  expect(await hits("vitre 3")).toEqual([
    expect.stringContaining('"Agent report" vitre 3'),
  ]);
  expect(await hits("vitre 2")).toEqual(["(nothing found)"]);
  // Every word must be there.
  expect(await hits("vitre glazier")).toEqual([
    expect.stringContaining('"Subject 0" the glazier and the vitre'),
  ]);
  // A failed refresh leaves the production reader's last published passages searchable.
  const cached = await storedMailHits("vitre", {});
  expect(cached.join("\n")).toContain("vitre");
  expect(() =>
    mailHits(
      "vitre",
      {},
      {
        mail: () => {
          throw new Error("locked");
        },
      }
    )
  ).toThrow("locked");
  expect(await storedMailHits("vitre", {})).toEqual(cached);
});

test("a chat's passages cut at 30 minutes of silence, 12 messages or 700 characters; a note's version is one alone", () => {
  const at = (min: number) =>
    new Date(Date.UTC(2026, 9, 14) + min * MIN).toISOString();
  const e = (i: number, min: number, text = `m${i}`, source = "whatsapp") =>
    ({
      at: at(min),
      chat: "c",
      fromMe: false,
      id: `e${i}`,
      sender: "x",
      source,
      text,
    }) as SourceEvent;
  const sizes = (events: SourceEvent[]) =>
    passagesOf(events).map((p) => p.length);
  // 13 messages a minute apart, then one after 31 minutes.
  expect(
    sizes([...Array.from({ length: 13 }, (_, i) => e(i, i)), e(13, 43)])
  ).toEqual([12, 1, 1]);
  expect(
    sizes([e(0, 0, "a".repeat(400)), e(1, 1, "b".repeat(400)), e(2, 2)])
  ).toEqual([1, 2]);
  expect(sizes([e(0, 0, "n1", "notes"), e(1, 1, "n2", "notes")])).toEqual([
    1, 1,
  ]);
});

test("search's chats: past the best 10 passages the cut is said; a passage found by meaning alone is shown", async () => {
  const wa = whatsappFixture();
  for (let i = 0; i < 25; i += 1) {
    // 40 minutes apart: each message its own passage.
    wa.add(
      i + 1,
      `C${i}`,
      0,
      i === 3 ? "the window broke" : `vitre ${i}`,
      100_000 - i * 2400
    );
  }
  copyWhatsapp(wa.source, wa.dir, wa.now);
  const sources = {
    whatsapp: (since: Date) =>
      readWhatsapp(since, undefined, { archive: wa.dir, whatsapp: wa.source }),
  };
  const out = (await chatHits("vitre", {}, sources)).join("\n");
  expect(out).toContain("(14 more matches not shown: narrow with `from`/`to`)");
  expect(out).toContain(": vitre 24");
  expect(out).not.toContain(": vitre 14\n");
  // By meaning: a made-up embedder that puts the broken window near the query.
  const embedder = {
    embed: async (texts: string[]) =>
      texts.map((t) => (t.includes("window") ? [1, 0] : [0, 1])),
    model: EMBEDDER_MODEL,
  };
  seedPassages(sources);
  await embedNew(embedder, readSearchedTexts);
  const near = (await chatHits("glass", {}, sources, [1, 0])).join("\n");
  expect(near).toContain(": the window broke");
  expect(near).not.toContain("vitre");
  const before = settings().sources;
  try {
    setSettings({ sources: before.filter((s) => s !== "whatsapp") });
    expect(await storedChatHits("vitre", {})).toEqual(["(nothing found)"]);
    expect(await storedChatHits("glass", {}, [1, 0])).toEqual([
      "(nothing found)",
    ]);
    setSettings({ sources: before });
    expect((await storedChatHits("glass", {}, [1, 0])).join("\n")).toContain(
      ": the window broke"
    );
  } finally {
    setSettings({ sources: before });
  }
});

test("a passage across a range's edge is found by meaning as the watcher embedded it", async () => {
  const at = (min: number) =>
    new Date(Date.now() - DAY + min * MIN).toISOString();
  const e = (i: number, min: number, text: string) => ({
    at: at(min),
    chat: "!edge",
    chatName: "Edge",
    fromMe: false,
    id: `edge${i}`,
    sender: "x",
    source: "line" as const,
    text,
  });
  const sources = {
    line: () => [e(0, 0, "the pane cracked"), e(1, 2, "shards on the floor")],
  };
  const embedder = {
    embed: async (texts: string[]) =>
      texts.map((t) => (t.includes("cracked") ? [1, 0] : [0, 1])),
    model: EMBEDDER_MODEL,
  };
  seedPassages(sources);
  await embedNew(embedder, readSearchedTexts);
  const found = (
    await chatHits("glass", { from: at(1) }, sources, [1, 0])
  ).join("\n");
  expect(found).toContain(": shards on the floor");
  expect(found).not.toContain("the pane cracked");
  expect(
    await chatHits("pane", { from: at(1), to: at(2) }, sources, [1, 0])
  ).toEqual(["(nothing found)"]);
  expect(await chatHits("pane", { from: at(1), to: at(3) }, sources)).toEqual([
    "(nothing found)",
  ]);
  expect(
    (await chatHits("shards", { from: at(1), to: at(3) }, sources)).join("\n")
  ).toContain(": shards on the floor");
});

test("a long hit, a voice passage or a note, keeps its lines holding a word, cut to its max; a short one stays whole", () => {
  const passage = `${"Ana: on se voit demain\n".repeat(20)}Ben: la VITRÉ est prête`;
  expect(focus(passage, "vitre", 300)).toBe("Ben: la VITRÉ est prête");
  expect(focus("Ana: la vitre", "piano", 300)).toBe("Ana: la vitre");
  // No line holds a word (found by meaning): its start.
  expect(focus(passage, "piano", 300)).toStartWith("Ana: on se voit demain");
  expect(focus(passage, "piano", 300).length).toBeLessThanOrEqual(300);
});

test("chats never read Life's own chat with the bot", async () => {
  const at = new Date(Date.now() - MIN).toISOString();
  const event = (chat: string, text: string) => ({
    at,
    chat,
    chatName: "Claude Life Assistant",
    fromMe: false,
    id: `b:${chat}`,
    sender: "bot",
    source: "line" as const,
    text,
  });
  const line = () => [
    event(lifeChat() as string, "Life's own answer"),
    event("!other", "a real chat"),
  ];
  expect(await chatsOf({ chat: "!other" }, { line })).toContain("a real chat");
  expect(await chatsOf({ chat: lifeChat() as string }, { line })).not.toContain(
    "Life's own answer"
  );
});

test("search finds a note of any age by any of its words, a long one shown by its lines holding them; a chat of any age too", async () => {
  const { dir, now, save, source } = notesFixture();
  const year = 365 * 86_400;
  save(1, noteData(`Plumber\n${"filler ".repeat(2000)}\nvitre 80 x 120`), {
    agoS: 10 * year,
  });
  save(2, noteData(`Repairs\nvitre ${"long ".repeat(400)}`), {
    agoS: 2 * year,
  });
  copyNotes(source, dir, now);
  const old = (at: number) => ({
    at: new Date(now - at * 1000).toISOString(),
    chat: "+33611111111",
    fromMe: false,
    id: `imessage:${at}`,
    sender: "+33611111111",
    source: "imessage" as const,
    text: `la vitre ${at}`,
  });
  const hits = (from?: string) =>
    chatHits(
      "vitre",
      { from },
      {
        imessage: (since) =>
          [old(91 * 86_400), old(89 * 86_400)].filter(
            (e) => e.at >= since.toISOString()
          ),
        notes: (since) => readAppleNotes(since, undefined, { archive: dir }),
      }
    );
  const found = await hits();
  expect(found).toContain(
    `${localTime(new Date(now - 10 * year * 1000).toISOString())} me: vitre 80 x 120`
  );
  expect(found.join("\n")).toContain("## Note 1 (notes, fetch unit_");
  // A line holding the word but longer than a hit is cut to it.
  const repairs = found.find((l) => l.includes(" me: vitre long")) ?? "";
  expect(repairs.endsWith("…")).toBe(true);
  expect(repairs.length).toBeLessThan(1100);
  expect(found.join("\n")).toContain(`la vitre ${89 * 86_400}`);
  expect(found.join("\n")).toContain(`la vitre ${91 * 86_400}`);
  // --from bounds the notes too.
  const recent = (await hits(new Date(now - 90 * DAY).toISOString())).join(
    "\n"
  );
  expect(recent).toContain(`la vitre ${89 * 86_400}`);
  expect(recent).not.toContain("80 x 120");
});

test("voiceLines: an unnamed turn lifelog flags as his is the owner's; another unnamed one stays unknown", () => {
  const jobs = new Map([
    [
      "job-1",
      [
        { speakerId: "speaker_0", text: "Salut" },
        { speakerId: "speaker_1", text: "Allo" },
      ],
    ],
  ]);
  const t = (turnIndex: number, owner: boolean) => ({
    at: "2026-10-14T10:00:00.000Z",
    end: null,
    jobId: "job-1",
    name: null,
    owner,
    personId: null,
    seen: null,
    turnIndex,
  });
  expect(
    voiceLines([t(0, true), t(1, false)], jobs, () => null).map(
      (l) => l.speaker
    )
  ).toEqual([OWNER, "unknown:speaker_1"]);
  // A named voice goes through the one resolver: a person Life inferred too, and one nobody knows stays unknown.
  const named = (name: string) => ({ ...t(1, false), name });
  expect(
    voiceLines([named("Nok"), named("Somchai")], jobs, (s) =>
      s === "Nok" ? "person:inf_nok" : null
    ).map((l) => l.speaker)
  ).toEqual(["person:inf_nok", "unknown:Somchai"]);
  // A name he said of one conversation reads there only: two Davids in two calls.
  const scoped = (call: string) =>
    voiceLines(
      [named("David")],
      jobs,
      (_s, _from, c) => (c === "voice|call-a" ? "person:weinstock" : null),
      undefined,
      undefined,
      call
    )[0]?.speaker;
  expect(scoped("voice|call-a")).toBe("person:weinstock");
  expect(scoped("voice|call-b")).toBe("unknown:David");
  // How the voice server heard an unnamed voice prefixes its words: over the phone, or nearby but not talking with him.
  const heard = (kind: string, withOwner: boolean) =>
    voiceLines(
      [t(1, false)],
      jobs,
      () => null,
      new Map([["job-1 speaker_1", { kind, withOwner }]])
    )[0]?.text;
  expect(heard("phone", true)).toBe("(over the phone) Allo");
  expect(heard("live", false)).toBe("(nearby, not talking with him) Allo");
  expect(heard("live", true)).toBe("Allo");
});

/** The `before` a cut chats answer names. */
const NEXT = /the same call with `before` (\S+)\)/;

test("chats: `from` is read as far back as asked, a cut names the call that reads on, and no `from` says its window", async () => {
  const now = Date.now();
  // One message a day for the last 300 days.
  const events = Array.from({ length: 300 }, (_, i) => ({
    at: new Date(now - (300 - i) * DAY).toISOString(),
    chat: "+33611111111",
    fromMe: i % 2 === 0,
    id: `imessage:${i}`,
    sender: "+33611111111",
    source: "imessage" as const,
    text: `message ${i}`,
  }));
  const sources = {
    imessage: (since: Date) =>
      events.filter((e) => e.at >= since.toISOString()),
  };
  const chat = "+33611111111";
  const from = new Date(now - 400 * DAY).toISOString().slice(0, 10);
  const all = (await chatsOf({ chat, from }, sources)) ?? "";
  expect(all).toContain("message 299");
  expect(all).toContain("message 100");
  expect(all).not.toContain("message 99\n");
  expect(all).not.toContain("(no `from`");
  const cut = all.match(NEXT)?.[1];
  expect(cut).toBe(events[100]?.at);
  const older = (await chatsOf({ before: cut, chat, from }, sources)) ?? "";
  expect(older).toContain("message 99");
  expect(older).toContain("message 0");
  expect(older).not.toContain("message 100");
  expect(older).not.toContain("earlier not shown");
  const recent = (await chatsOf({ chat }, sources)) ?? "";
  expect(recent).toContain("(no `from`: 7 days");
  expect(recent).toContain("message 299");
  expect(recent).not.toContain("message 290");
  // Two messages in the same second at the cut stay on one page: an instant is never cut, so neither is lost.
  const burst = events.map((e, i) =>
    i === 99 ? { ...e, at: events[100]?.at ?? "" } : e
  );
  const twin = { imessage: () => burst };
  const first = (await chatsOf({ chat, from }, twin)) ?? "";
  expect(first).toContain("message 99");
  expect(first).toContain("message 100");
  const rest =
    (await chatsOf({ before: first.match(NEXT)?.[1], chat, from }, twin)) ?? "";
  expect(rest).toContain("message 98");
  expect(rest).not.toContain("message 99");
});

test("holding all the words: case and accents ignored, every word needed, a query with no word holds nothing", () => {
  const holds = holdsAll("Château pondres");
  expect(holds("Dinner at the chateau de Pondres")).toBe(true);
  expect(holds("Dinner at the château")).toBe(false);
  expect(holdsAll("??")("anything")).toBe(false);
});

const CLOCK = /\d\d:\d\d/;
test("a batch as lines: numbered from 0 across its exchanges, each under its day and first number; the messages come back in the same order", () => {
  const at = (iso: string, fromMe: boolean, text: string): SourceEvent => ({
    at: iso,
    chat: "+1",
    fromMe,
    id: iso,
    sender: fromMe ? "me" : "+1",
    source: "whatsapp",
    text,
  });
  const batch = [
    [
      at("2026-10-01T12:00:00.000Z", false, "salut\nça va"),
      { ...at("2026-10-01T12:01:00.000Z", true, "oui"), deleted: true },
    ],
    [at("2026-10-03T12:00:00.000Z", true, "on se voit ?")],
  ];
  const { lines, messages, starts } = batchLines(batch, (e) =>
    e.fromMe ? "me" : "Ana"
  );
  expect(lines.map((l) => l.replace(CLOCK, "HH:MM"))).toEqual([
    "## Exchange 0 · 2026-10-01",
    "[0] HH:MM Ana: salut ça va",
    "[1] HH:MM me: oui (deleted)",
    "## Exchange 2 · 2026-10-03",
    "[2] HH:MM me: on se voit ?",
  ]);
  expect(messages).toEqual(batch.flat());
  expect(starts).toEqual([0, 2]);
});
