import { expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";

import { DAY, MIN } from "../../core/clock";
import { EMBEDDER_MODEL } from "../../core/embedder";
import { setSettings, settings } from "../../core/settings";
import type { SourceEvent } from "../../records/source";
import { withWhatsappArchive } from "../../sources/archive/archive-store";
import { readImessage } from "../../sources/imessage/imessage";
import { readAppleNotes } from "../../sources/notes/notes";
import { copyNotes } from "../../sources/notes/notes-copy";
import { readWhatsapp } from "../../sources/whatsapp/whatsapp";
import {
  copyWhatsappFixture,
  imessageFixture,
  noteData,
  notesFixture,
  whatsappFixture,
} from "../../test-data/store-fixtures";
import { writePassages } from "../../test-data/write-passages";
import { storeFiles } from "../../voice-server/voice-store";
import { communicationStylePath } from "../communication-styles/communication-style-read";
import { batchLines } from "../people/exchanges";
import { openById } from "../reads/open-by-id";
import {
  chatHits as storedChatHits,
  mailHits as storedMailHits,
} from "../search/chat-hits";
import { readSearchedTexts } from "../search/index-writer";
import { embedNew } from "../search/vectors";
import { localTime } from "../time/zone-store";
import type { DayRange } from "../time/zone-time";
import { LIFE_MAIL } from "../units/life-mail";
import { passagesOf } from "../units/passages";
import type { Tables } from "../units/sources";
import { lifeChat } from "../units/units";
import { readChatsPage } from "./words";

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
  copyWhatsappFixture(wa);
  // S1 is deleted for everyone (text wiped, a placeholder at its time); S2 is edited.
  withWhatsappArchive(wa.dir, (archive) => {
    archive.appendMessages(
      [
        {
          at: new Date(wa.now - 300_000).toISOString(),
          chat: "120@g.us",
          chatName: "Team",
          fromMe: 0,
          id: "S1",
          media: "",
          seenAt: new Date(wa.now + 5000).toISOString(),
          sender: "+66600000001",
          senderName: null,
          shared: 0,
          text: "",
          type: 0,
        },
        {
          at: new Date(wa.now - 200_000).toISOString(),
          chat: "120@g.us",
          chatName: "Team",
          fromMe: 0,
          id: "S2",
          media: "",
          seenAt: new Date(wa.now + 5000).toISOString(),
          sender: "+66600000001",
          senderName: null,
          shared: 0,
          text: "meet at 10",
          type: 0,
        },
        {
          at: new Date(wa.now - 300_000).toISOString(),
          chat: "120@g.us",
          chatName: "Team",
          fromMe: 0,
          id: "S3",
          media: "",
          seenAt: new Date(wa.now + 5000).toISOString(),
          sender: "+66600000001",
          senderName: null,
          shared: 0,
          text: "",
          type: 14,
        },
      ],
      false
    );
  });
  const ana = lineChat("send the invoice", true);
  const imessage = imessageFixture();
  const sources = {
    imessage: (since: Date) =>
      readImessage(since, undefined, { path: imessage }),
    line: () => [ana],
    whatsapp: (since: Date) =>
      readWhatsapp(since, undefined, { archive: wa.dir, whatsapp: wa.source }),
  };

  const team = (await readChatsPage({ chat: "120@g.us" }, sources)) ?? "";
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
    expect((await readChatsPage({ who: "Test Ana" }, sources)) ?? "").toContain(
      "With Test Ana (styleDigest:"
    );
    expect(team).not.toContain("With Test Ana (styleDigest:");
  } finally {
    rmSync(stylePath, { force: true });
  }
  const text = (await readChatsPage({ chat: "+33611111111" }, sources)) ?? "";
  expect(text).toContain("(imessage, chat +33611111111)");
  expect(text).toContain("salut");
  expect(await readChatsPage({}, sources)).toBeNull();
  const broken = await readChatsPage(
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
    event(lifeChat() ?? "", "Life's own answer"),
    event("!other", "a real chat"),
  ];
  expect(await readChatsPage({ chat: "!other" }, { line })).toContain(
    "a real chat"
  );
  expect(await readChatsPage({ chat: lifeChat() }, { line })).not.toContain(
    "Life's own answer"
  );
});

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
  const all = (await readChatsPage({ chat, from }, sources)) ?? "";
  expect(all).toContain("message 299");
  expect(all).toContain("message 100");
  expect(all).not.toContain("message 99\n");
  expect(all).not.toContain("(no `from`");
  const cut = NEXT.exec(all)?.[1];
  expect(cut).toBe(events[100]?.at);
  const older =
    (await readChatsPage({ before: cut, chat, from }, sources)) ?? "";
  expect(older).toContain("message 99");
  expect(older).toContain("message 0");
  expect(older).not.toContain("message 100");
  expect(older).not.toContain("earlier not shown");
  const recent = (await readChatsPage({ chat }, sources)) ?? "";
  expect(recent).toContain("(no `from`: 7 days");
  expect(recent).toContain("message 299");
  expect(recent).not.toContain("message 290");
  // Two messages in the same second at the cut stay on one page: an instant is never cut, so neither is lost.
  const burst = events.map((e, i) =>
    i === 99 ? { ...e, at: events[100]?.at ?? "" } : e
  );
  const twin = { imessage: () => burst };
  const first = (await readChatsPage({ chat, from }, twin)) ?? "";
  expect(first).toContain("message 99");
  expect(first).toContain("message 100");
  const rest =
    (await readChatsPage(
      { before: NEXT.exec(first)?.[1], chat, from },
      twin
    )) ?? "";
  expect(rest).toContain("message 98");
  expect(rest).not.toContain("message 99");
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

test("voice-off-unknown-fetch-no-store: an unknown bare id stays a miss without opening voice", async () => {
  const before = settings().sources;
  setSettings({ sources: [] });
  const { file } = storeFiles();
  const existed = existsSync(file);
  expect(existed).toBe(false);
  try {
    expect(
      await openById("unknown-recording", undefined, undefined, () =>
        Promise.resolve("")
      )
    ).toContain("(nothing found)");
    expect(existsSync(file)).toBe(existed);
  } finally {
    setSettings({ sources: before });
  }
});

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
  copyWhatsappFixture(wa);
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
  const vitre3 = await hits("vitre 3");
  expect(vitre3).toHaveLength(1);
  expect(vitre3[0]).toContain('"Agent report" vitre 3');
  expect(await hits("vitre 2")).toEqual(["(nothing found)"]);
  // Every word must be there.
  const vitreGlazier = await hits("vitre glazier");
  expect(vitreGlazier).toHaveLength(1);
  expect(vitreGlazier[0]).toContain('"Subject 0" the glazier and the vitre');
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
  copyWhatsappFixture(wa);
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
    embed: (texts: string[]) =>
      Promise.resolve(
        texts.map((t) => (t.includes("window") ? [1, 0] : [0, 1]))
      ),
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
    embed: (texts: string[]) =>
      Promise.resolve(
        texts.map((t) => (t.includes("cracked") ? [1, 0] : [0, 1]))
      ),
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

test("a chat whose own key is `mail` is that chat, never his mail", async () => {
  const text = await readChatsPage(
    { chat: "mail" },
    { line: () => [{ ...lineChat("see you there"), chat: "mail" }] }
  );
  expect(text).toContain("see you there");
});
