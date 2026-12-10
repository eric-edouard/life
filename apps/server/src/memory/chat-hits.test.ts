import { expect, test } from "bun:test";
import { DAY, MIN } from "../core/clock";
import { EMBEDDER_MODEL } from "../core/embedder";
import { setSettings, settings } from "../core/settings";
import type { SourceEvent } from "../records/source";
import { readImessage } from "../sources/imessage";
import { readAppleNotes } from "../sources/notes";
import { copyNotes } from "../sources/notes-copy";
import { readWhatsapp } from "../sources/whatsapp";
import { copyWhatsapp } from "../sources/whatsapp-copy";
import {
  imessageFixture,
  noteData,
  notesFixture,
  whatsappFixture,
} from "../test-data/store-fixtures";
import {
  chatHits as storedChatHits,
  mailHits as storedMailHits,
} from "./chat-hits";
import { LIFE_MAIL } from "./email";
import { readSearchedTexts } from "./index-writer";
import { writePassages } from "./passages";
import type { Tables } from "./sources";
import { embedNew } from "./vectors";
import { localTime } from "./zone-store";
import type { DayRange } from "./zone-time";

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
