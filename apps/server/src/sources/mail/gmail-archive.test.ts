import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setSystemTime, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GMAIL_SCOPE } from "../../core/gog";
import { openReadOnly } from "../../core/sqlite";
import {
  fakeGog,
  got,
  HOUR_MS,
  LIVE_SEARCH,
  ME,
  ok,
  T0,
} from "../../test-data/gmail-fake";
import {
  archiveCheckpointPath,
  archiveDb,
  incomingArchived,
} from "../archive/archived";
import {
  accountsGmailReads,
  readGmail,
  readGmailSentTo,
} from "./gmail-archive";
import { gmailCopier } from "./gmail-copy";

afterAll(() => setSystemTime());

const at = (s: number) => setSystemTime(new Date(T0 + s * 1000));
const EPOCH = new Date(0);
/** Everything Gmail's reader gives from this archive. */
const readAll = (archive: string) => readGmail(EPOCH, undefined, { archive });
const dir = () => mkdtempSync(join(tmpdir(), "gmail-archive-"));
test("the copier stores a message under its thread, its Message-ID as its id, and his files by name only", async () => {
  const g = fakeGog();
  g.live.set(ME, ["g1", "g2"]);
  g.messages.set("g1", got("g1"));
  g.messages.set(
    "g2",
    got("g2", {
      body: "Done.",
      headers: { from: ME, subject: "Re: The invoice", to: "ana@example.com" },
      parts: [
        {
          body: { attachmentId: "a1" },
          filename: "quote.pdf",
          mimeType: "application/pdf",
          partId: "2",
        },
        { parts: [{ mimeType: "text/plain" }] },
      ],
      threadId: "th-g1",
    })
  );
  const archive = dir();
  at(0);
  expect(
    await gmailCopier({ accounts: () => [ME], archive, run: g.run })()
  ).toBe(2);
  // Gmail is only ever read.
  expect(g.calls.every((c) => c.includes("--readonly"))).toBe(true);
  expect(g.searches()[0]?.slice(2, 7)).toEqual([
    "messages",
    "search",
    "newer_than:2d -in:drafts -in:spam",
    "--max=100",
    "--ids-only",
  ]);
  const when = new Date(T0 - HOUR_MS).toISOString();
  expect(
    readAll(archive).map((e) => ({
      at: e.at,
      chat: e.chat,
      chatName: e.chatName,
      files: e.files,
      fromMe: e.fromMe,
      id: e.id,
      sender: e.sender,
      text: e.text,
    }))
  ).toEqual([
    {
      at: when,
      chat: "th-g1",
      chatName: "The invoice",
      files: [],
      fromMe: false,
      id: "gmail:th-g1/g1.mid@mail.example.com",
      sender: "ana@example.com",
      text: "The invoice\nIt went out today.",
    },
    {
      at: when,
      chat: "th-g1",
      chatName: "Re: The invoice",
      files: [
        { mime: "application/pdf", name: "quote.pdf", ref: "gmail:g2#2" },
      ],
      fromMe: true,
      id: "gmail:th-g1/g2.mid@mail.example.com",
      sender: "me",
      text: "Re: The invoice\nDone.",
    },
  ]);
});

test("a stored message is never got again, and a message gone from Gmail stays in the copy", async () => {
  const g = fakeGog();
  g.live.set(ME, ["g1"]);
  g.messages.set("g1", got("g1"));
  const archive = dir();
  const copy = gmailCopier({ accounts: () => [ME], archive, run: g.run });
  at(0);
  expect(await copy()).toBe(1);
  const asked = g.gets().length;
  at(120);
  expect(await copy()).toBe(0);
  expect(g.gets().length).toBe(asked);
  // Gmail no longer has g1: the copy keeps it, and g2 still lands after it.
  g.dangling.add("g1");
  g.live.set(ME, ["g1", "g2"]);
  g.messages.set("g2", got("g2"));
  at(240);
  expect(await copy()).toBe(1);
  expect(readAll(archive).map((e) => e.id)).toEqual([
    "gmail:th-g1/g1.mid@mail.example.com",
    "gmail:th-g2/g2.mid@mail.example.com",
  ]);
});

test("the backfill walks the mailbox a page a pass, then is done for good", async () => {
  const g = fakeGog();
  g.pages.set(`${ME}|`, { ids: ["b"], next: "p2" });
  g.pages.set(`${ME}|p2`, { ids: ["c"] });
  g.messages.set("b", got("b"));
  g.messages.set("c", got("c"));
  const archive = dir();
  const copy = gmailCopier({ accounts: () => [ME], archive, run: g.run });
  at(0);
  expect(await copy()).toBe(1);
  at(120);
  expect(await copy()).toBe(1);
  at(240);
  expect(await copy()).toBe(0);
  const backfills = () =>
    g.searches().filter((c) => !LIVE_SEARCH.test(c[4] ?? ""));
  expect(backfills().map((c) => c.includes("--page=p2"))).toEqual([
    false,
    true,
  ]);
  // Done: only the newer mail is asked for any more.
  expect(backfills().length).toBe(2);
  expect(readAll(archive).map((e) => e.chat)).toEqual(["th-b", "th-c"]);
});

test("a second pass within the minute asks nothing; a failing account pauses on its own and says so meanwhile", async () => {
  const g = fakeGog();
  const other = "other@example.com";
  g.live.set(ME, ["g1"]);
  g.messages.set("g1", got("g1"));
  g.failing.add(other);
  const archive = dir();
  const copy = gmailCopier({
    accounts: () => [ME, other],
    archive,
    run: g.run,
  });
  at(0);
  await expect(copy()).rejects.toThrow("invalid_grant");
  // The account that answered was copied all the same.
  expect(readAll(archive).length).toBe(1);
  const asked = g.calls.length;
  at(30);
  await expect(copy()).rejects.toThrow("invalid_grant");
  expect(g.calls.length).toBe(asked);
  // Healed: asked again once its minute is up, then no more until the next.
  g.failing.delete(other);
  at(60);
  expect(await copy()).toBe(0);
  expect(g.calls.length).toBeGreaterThan(asked);
  const healed = g.calls.length;
  at(61);
  expect(await copy()).toBe(0);
  expect(g.calls.length).toBe(healed);
});

test("bulk mail is the list header's, and a mail he sent only to himself is marked as his words to Life", async () => {
  const g = fakeGog();
  g.live.set(ME, ["g1", "g2"]);
  g.messages.set(
    "g1",
    got("g1", {
      body: "News",
      headers: {
        from: "list@club.example",
        "list-id": "<club>",
        subject: "Club",
        to: ME,
      },
    })
  );
  g.messages.set(
    "g2",
    got("g2", {
      body: "Note to Life",
      headers: { from: ME, subject: "Note", to: ME },
    })
  );
  const archive = dir();
  at(0);
  await gmailCopier({ accounts: () => [ME], archive, run: g.run })();
  // Gmail reads every account its copy and gog hold while its source is on, so Mail leaves them out.
  const held = (address: string) =>
    [{ address, scopes: [GMAIL_SCOPE], valid: true }] as never;
  expect([
    accountsGmailReads(archive, true),
    accountsGmailReads(archive, true, held(ME.toUpperCase())),
    accountsGmailReads(archive, true, []),
    accountsGmailReads(archive, false),
  ]).toEqual([[ME], [ME], [], []]);
  expect(readAll(archive).map((e) => [e.bulk, e.marked, e.fromMe])).toEqual([
    [true, undefined, false],
    [undefined, true, true],
  ]);
});

test("nightly-report-by-email: the Gmail read leaves out Life's own report alone, whatever is left of its body", async () => {
  const g = fakeGog();
  const report = "Life · Nightly report · 28 Dec 2026";
  const mails: [string, { body: string; subject: string; to: string }][] = [
    ["r1", { body: "Whole report", subject: report, to: ME }],
    ["r2", { body: "", subject: report, to: ME }],
    ["k1", { body: "My answer", subject: `Re: ${report}`, to: ME }],
    ["k2", { body: "Look", subject: report, to: "kit@example.test" }],
    ["k3", { body: "My note", subject: "Life · ideas", to: ME }],
  ];
  g.live.set(
    ME,
    mails.map(([id]) => id)
  );
  for (const [id, { body, subject, to }] of mails) {
    g.messages.set(id, got(id, { body, headers: { from: ME, subject, to } }));
  }
  const archive = dir();
  at(0);
  await gmailCopier({ accounts: () => [ME], archive, run: g.run })();
  // The copy keeps them all: only the read leaves the report out.
  expect(storedRows(archive)).toHaveLength(mails.length);
  expect(new Set(readAll(archive).map((e) => e.chatName))).toEqual(
    new Set(["Life · ideas", report, `Re: ${report}`])
  );
  expect(readAll(archive)).toHaveLength(3);
});

test("a gap bigger than one page is copied whole in one pass", async () => {
  const g = fakeGog();
  const first = Array.from({ length: 100 }, (_, i) => `m${i}`);
  g.livePages.set(`${ME}|`, { ids: first, next: "p2" });
  g.livePages.set(`${ME}|p2`, { ids: ["late"] });
  for (const id of [...first, "late"]) {
    g.messages.set(id, got(id));
  }
  const archive = dir();
  at(0);
  expect(
    await gmailCopier({ accounts: () => [ME], archive, run: g.run })()
  ).toBe(101);
  expect(g.searches().some((c) => c.includes("--page=p2"))).toBe(true);
});

const LONG_GAP_PAGES = 5;
const PASS_S = 60;
const SECOND_MS = 1000;
const LIVE_QUERY = "newer_than:2d -in:drafts -in:spam";
/** Where a search's query sits in its gog command line. */
const QUERY_ARG = 4;
const pageTokenOf = (p: number): string => (p ? `p${p}` : "");

/** His account behind by `LONG_GAP_PAGES` pages of newer mail, another account with one new mail; what each pass asked. */
const longGapFixture = () => {
  const g = fakeGog();
  const pages: string[][] = Array.from(
    { length: LONG_GAP_PAGES },
    (_, p): string[] => [`m${p}a`, `m${p}b`, `m${p}c`]
  );
  for (const [p, ids] of pages.entries()) {
    g.livePages.set(`${ME}|${pageTokenOf(p)}`, {
      ids,
      next: p + 1 < LONG_GAP_PAGES ? pageTokenOf(p + 1) : undefined,
    });
  }
  for (const id of [...pages.flat(), "o1"]) {
    g.messages.set(id, got(id));
  }
  g.live.set(OTHER, ["o1"]);
  const archive = dir();
  const copy = gmailCopier({
    accounts: (): string[] => [ME, OTHER],
    archive,
    run: g.run,
  });
  return {
    chats: (): Set<string> =>
      new Set(readAll(archive).map((e): string => e.chat)),
    pages,
    /** One copier pass at `s` seconds after `T0`. */
    passAt: (s: number): Promise<number> => {
      at(s);
      return copy();
    },
    searchesOf: (account: string, isLive: boolean): string[][] =>
      g.searches().filter(
        (c: string[]): boolean =>
          c.includes(`--account=${account}`) &&
          // The daily look back for rescued mail is neither step.
          !(c[QUERY_ARG] ?? "").startsWith("newer_than:31d") &&
          LIVE_SEARCH.test(c[QUERY_ARG] ?? "") === isLive
      ),
  };
};

describe("gmail-bounded-pages-fair-resume", (): void => {
  it("a first pass copies two pages of his long gap and the other account's new mail, and no backfill yet", async (): Promise<void> => {
    const { chats, passAt, searchesOf } = longGapFixture();
    await passAt(0);
    expect(
      searchesOf(ME, true).map((c): string | undefined => c[QUERY_ARG])
    ).toStrictEqual(Array.from({ length: 2 }, (): string => LIVE_QUERY));
    expect(chats().has("th-o1")).toBe(true);
    expect(searchesOf(ME, false)).toStrictEqual([]);
  });

  it("the next passes resume the gap by its page token to its end with nothing dropped; the next window starts a day before the walk began", async (): Promise<void> => {
    const { chats, pages, passAt, searchesOf } = longGapFixture();
    await passAt(0);
    await passAt(PASS_S);
    await passAt(PASS_S * LONG_GAP_PAGES);
    expect(
      searchesOf(ME, true).map(
        (c): string => c.find((a): boolean => a.startsWith("--page=")) ?? ""
      )
    ).toStrictEqual(
      pages.map((_, p): string => (p ? `--page=${pageTokenOf(p)}` : ""))
    );
    expect(chats()).toStrictEqual(
      new Set([...pages.flat(), "o1"].map((id): string => `th-${id}`))
    );
    const asked = searchesOf(ME, true).length;
    await passAt(PASS_S * LONG_GAP_PAGES * LONG_GAP_PAGES);
    expect(searchesOf(ME, true)[asked]?.[QUERY_ARG]).toBe(
      `after:${Math.floor((T0 - DAY_MS) / SECOND_MS)} -in:drafts -in:spam`
    );
  });
});

test("a mail the live step copies 30 hours late is an arrival; a backfilled one is not", async () => {
  const g = fakeGog();
  const incoming = () => incomingArchived("gmail", "eventId", 0, archive).rows;
  g.live.set(ME, ["g1"]);
  g.messages.set("g1", got("g1"));
  g.pages.set(`${ME}|`, { ids: ["old"] });
  g.messages.set("old", got("old", { internalDate: T0 - 3 * 24 * HOUR_MS }));
  const archive = dir();
  const copy = gmailCopier({ accounts: () => [ME], archive, run: g.run });
  at(0);
  expect(await copy()).toBe(2);
  // An account's first pass and the backfill write export rows: nothing they copy arrived.
  expect(incoming()).toEqual([]);
  // 30 hours old, copied by the newer-mail step: a new arrival all the same.
  g.live.set(ME, ["g1", "g2"]);
  g.messages.set("g2", got("g2", { internalDate: T0 - 30 * HOUR_MS }));
  at(120);
  expect(await copy()).toBe(1);
  expect(incoming().map((r) => r.id)).toEqual([
    "gmail:th-g2/g2.mid@mail.example.com",
  ]);
});

/** What the archive stores of each message, as the copy wrote it. */
function storedRows(archive: string) {
  const db = openReadOnly(archiveDb("gmail", archive));
  try {
    return db
      .query<
        {
          fromMe: number;
          recipients: string | null;
          senderName: string | null;
        },
        []
      >("select fromMe, recipients, senderName from messages order by rowid")
      .all();
  } finally {
    db.close();
  }
}

const OTHER = "other@example.com";

test("a mail from his other address reads as his, not as the account it was copied under, which it carries", async () => {
  const g = fakeGog();
  g.live.set(ME, ["g1"]);
  g.live.set(OTHER, ["g0"]);
  g.messages.set("g1", got("g1", { headers: { from: `Me <${OTHER}>` } }));
  g.messages.set("g0", got("g0"));
  const archive = dir();
  at(0);
  await gmailCopier({ accounts: () => [ME, OTHER], archive, run: g.run })();
  expect(
    readAll(archive)
      .map((e) => [e.id, e.fromMe, e.sender, e.account])
      .sort()
  ).toEqual([
    ["gmail:th-g0/g0.mid@mail.example.com", false, "ana@example.com", OTHER],
    ["gmail:th-g1/g1.mid@mail.example.com", true, "me", ME],
  ]);
});

test("recipients are To, Cc and Bcc one a line; a self-mail with someone else on it is no note to himself; his mail by whom it went to", async () => {
  const g = fakeGog();
  g.live.set(ME, ["g1", "g2"]);
  g.messages.set(
    "g1",
    got("g1", {
      headers: {
        bcc: "Bo <bo@example.com>",
        cc: "Ana <ana@example.com>",
        from: `Me <${ME}>`,
        to: `Me <${ME}>`,
      },
      labelIds: ["SENT"],
    })
  );
  // From the first account's own address, sent to itself alone: his words to Life.
  g.messages.set("g2", got("g2", { headers: { from: ME, to: ME } }));
  const archive = dir();
  at(0);
  await gmailCopier({ accounts: () => [ME], archive, run: g.run })();
  const read = readAll(archive);
  expect(read.map((e) => e.marked)).toEqual([undefined, true]);
  // His sent mail by recipient, by the id `fetch` opens (`msg:gmail|<id>`): the archive's own read's.
  const sent = readGmailSentTo(["ANA@example.com"], EPOCH, archive);
  expect(sent.map((m) => m.id)).toEqual(read.slice(0, 1).map((e) => e.id));
  expect(readGmailSentTo(["kit@example.com"], EPOCH, archive)).toEqual([]);
  expect(storedRows(archive)).toEqual([
    {
      fromMe: 1,
      recipients: `${ME}\nana@example.com\nbo@example.com`,
      senderName: "Me",
    },
    { fromMe: 0, recipients: ME, senderName: null },
  ]);
});

test("a mail two accounts hold is read once", async () => {
  const g = fakeGog();
  g.live.set(ME, ["g1"]);
  g.live.set(OTHER, ["g0"]);
  g.messages.set("g1", got("g1"));
  g.messages.set("g0", got("g0"));
  const archive = dir();
  const copy = gmailCopier({
    accounts: () => [ME, OTHER],
    archive,
    run: g.run,
  });
  at(0);
  expect(await copy()).toBe(2);
  // The other account now sees the same message as newer mail: a second row, read once.
  g.live.set(OTHER, ["g0", "g1"]);
  at(120);
  expect(await copy()).toBe(1);
  expect(
    readAll(archive)
      .map((e) => e.id)
      .sort()
  ).toEqual([
    "gmail:th-g0/g0.mid@mail.example.com",
    "gmail:th-g1/g1.mid@mail.example.com",
  ]);
});

test("a refused backfill get pauses that backfill before its cursor moves", async () => {
  const g = fakeGog();
  g.pages.set(`${ME}|`, { ids: ["b"], next: "p2" });
  const archive = dir();
  const copy = gmailCopier({ accounts: () => [ME], archive, run: g.run });
  const run = g.run as unknown as (cmd: string[]) => Promise<unknown>;
  // Searches answer, but every get is refused: the token was revoked between the two.
  const refusing = (cmd: string[]) =>
    cmd[2] === "get"
      ? Promise.resolve({ ...ok, code: 1, stderr: "invalid_grant" })
      : run(cmd);
  const refused = gmailCopier({
    accounts: () => [ME],
    archive,
    run: refusing as never,
  });
  at(0);
  await expect(refused()).rejects.toThrow("invalid_grant");
  // The next copier starts the backfill from its first page again: nothing was skipped.
  g.messages.set("b", got("b"));
  at(120);
  expect(await copy()).toBe(1);
  expect(g.searches().some((c) => c.includes("--page=p2"))).toBe(false);
});

test("gmail-malformed-message-does-not-pause-account: gone or malformed mail never hides valid mail or pauses the account", async () => {
  const g = fakeGog();
  g.livePages
    .set(`${ME}|`, {
      ids: ["gone1", "gone2", "malformed"],
      next: "p2",
    })
    .set(`${ME}|p2`, { ids: ["older"] });
  g.dangling.add("gone1").add("gone2");
  g.messages
    .set("malformed", { ...got("malformed"), body: 0 })
    .set("older", got("older"));
  g.pages.set(`${ME}|`, { ids: ["malformed"] });
  const archive = dir();
  at(0);
  const copy = gmailCopier({ accounts: () => [ME], archive, run: g.run });
  expect(await copy()).toBe(1);
  expect(readAll(archive).map((e) => e.id)).toEqual([
    "gmail:th-older/older.mid@mail.example.com",
  ]);
});

test('a display name holding a comma stores only the address: "Duarte, Ana" <ana@…>', async () => {
  const g = fakeGog();
  g.live.set(ME, ["g1"]);
  g.messages.set(
    "g1",
    got("g1", {
      headers: {
        from: '"Duarte, Ana" <Ana@Example.com>',
        to: `"Duarte, Ana" <ana@example.com>, ${ME}`,
      },
    })
  );
  const archive = dir();
  at(0);
  await gmailCopier({ accounts: () => [ME], archive, run: g.run })();
  expect(storedRows(archive)[0]?.recipients).toBe(`ana@example.com\n${ME}`);
  expect(readAll(archive)[0]?.sender).toBe("ana@example.com");
});

test("an inline reply is stored whole, quoted history too; the read gives its own words", async () => {
  const g = fakeGog();
  g.live.set(ME, ["g1"]);
  const body = "Yes, Friday.\n\nOn Monday, Ana wrote:\n> Friday?";
  g.messages.set("g1", got("g1", { body }));
  const archive = dir();
  at(0);
  await gmailCopier({ accounts: () => [ME], archive, run: g.run })();
  const db = openReadOnly(archiveDb("gmail", archive));
  try {
    expect(
      db.query<{ text: string }, []>("select text from messages").get()?.text
    ).toBe(`The invoice\n${body}`);
  } finally {
    db.close();
  }
  expect(readAll(archive)[0]?.text).toBe("The invoice\nYes, Friday.");
});

test("an account that fails, then leaves the list, stops failing the copy", async () => {
  const g = fakeGog();
  const other = "other@example.com";
  g.failing.add(other);
  let list = [ME, other];
  const copy = gmailCopier({
    accounts: () => list,
    archive: dir(),
    run: g.run,
  });
  at(0);
  await expect(copy()).rejects.toThrow("invalid_grant");
  list = [ME];
  at(60);
  expect(await copy()).toBe(0);
  // Between two passes, nothing of it is thrown again.
  at(70);
  expect(await copy()).toBe(0);
});

test("before any copy, the Gmail read finds nothing rather than throwing", () => {
  expect(readAll(dir())).toEqual([]);
});

const DAY_MS = 24 * HOUR_MS;

function pagedLiveFixture(page2Error: string) {
  const g = fakeGog();
  g.live.set(ME, ["seed"]);
  g.messages.set("seed", got("seed", { internalDate: T0 - HOUR_MS }));
  const archive = dir();
  const baseRun = g.run as unknown as (cmd: string[]) => Promise<unknown>;
  const cutoffs: string[] = [];
  let failPage2 = true as boolean;
  const ordered = [
    { at: T0 + 5 * DAY_MS, id: "newer" },
    { at: T0 + 2 * DAY_MS, id: "gap" },
  ];
  for (const { at: sent, id } of ordered) {
    g.messages.set(id, got(id, { internalDate: sent }));
  }
  const run = (cmd: string[]) => {
    const query = cmd[4] ?? "";
    if (!query.startsWith("after:")) {
      return baseRun(cmd);
    }
    const cutoff = query.split(" ")[0] ?? "";
    cutoffs.push(cutoff);
    const threshold = Number(cutoff.slice(6)) * 1000;
    const isPage2 = cmd.includes("--page=p2");
    if (isPage2 && failPage2) {
      return Promise.resolve({ ...ok, code: 1, stderr: page2Error });
    }
    const batch = isPage2 ? [ordered[1]] : [ordered[0]];
    const messages = batch
      .filter((m): m is (typeof ordered)[number] => Boolean(m))
      .filter(({ at: sent }) => sent > threshold)
      .map(({ id }) => ({ id }));
    return Promise.resolve({
      ...ok,
      stdout: JSON.stringify({
        messages,
        ...(isPage2 ? {} : { nextPageToken: "p2" }),
      }),
    });
  };
  return {
    archive,
    cutoffs,
    heal: () => {
      failPage2 = false;
    },
    options: { accounts: () => [ME], archive, run: run as never },
  };
}

test("a page-2 live failure after page-1 inserts does not advance the checkpoint past the gap across a restart", async () => {
  const { archive, cutoffs, heal, options } = pagedLiveFixture(
    "synthetic page-2 failure"
  );

  at(0);
  expect(await gmailCopier(options)()).toBe(1);
  // Checkpoint lives in LIFE_STATE_DIR, never inside the archive directory.
  expect(existsSync(archiveCheckpointPath("gmail", archive))).toBe(true);
  expect(readdirSync(archive).some((f) => f.endsWith(".json"))).toBe(false);

  // Page 1 inserts `newer` (+5d), then page 2 fails before `gap` (+2d).
  at((6 * DAY_MS) / 1000);
  await expect(gmailCopier(options)()).rejects.toThrow(
    "synthetic page-2 failure"
  );
  expect(readAll(archive).map((e) => e.chat)).toEqual(["th-seed", "th-newer"]);

  // Restart: a fresh copier still uses Pass 1's completed checkpoint, skips `newer`, and fetches `gap`.
  heal();
  at((6 * DAY_MS) / 1000 + 60);
  expect(await gmailCopier(options)()).toBe(1);
  expect(new Set(cutoffs).size).toBe(1);
  expect(readAll(archive).map((e) => e.chat)).toEqual([
    "th-seed",
    "th-gap",
    "th-newer",
  ]);
  expect(
    incomingArchived("gmail", "eventId", 0, archive).rows.map((r) => r.id)
  ).toEqual([
    "gmail:th-newer/newer.mid@mail.example.com",
    "gmail:th-gap/gap.mid@mail.example.com",
  ]);
});

test("an interrupted first pass stays historical until it completes, then later mail arrives live", async () => {
  const g = fakeGog();
  g.messages.set("m1", got("m1", { internalDate: T0 - HOUR_MS }));
  g.messages.set("m2", got("m2", { internalDate: T0 - 2 * HOUR_MS }));
  g.messages.set("live1", got("live1", { internalDate: T0 + 60_000 }));
  const archive = dir();
  const baseRun = g.run as unknown as (cmd: string[]) => Promise<unknown>;
  let failPage2 = true as boolean;
  let phase: "first" | "live" = "first";
  const run = (cmd: string[]) => {
    const query = cmd[4] ?? "";
    if (!LIVE_SEARCH.test(query)) {
      return baseRun(cmd);
    }
    if (phase === "live") {
      return Promise.resolve({
        ...ok,
        stdout: JSON.stringify({ messages: [{ id: "live1" }] }),
      });
    }
    if (cmd.includes("--page=p2")) {
      if (failPage2) {
        return Promise.resolve({
          ...ok,
          code: 1,
          stderr: "first-pass page-2 error",
        });
      }
      return Promise.resolve({
        ...ok,
        stdout: JSON.stringify({ messages: [{ id: "m2" }] }),
      });
    }
    return Promise.resolve({
      ...ok,
      stdout: JSON.stringify({
        messages: [{ id: "m1" }],
        nextPageToken: "p2",
      }),
    });
  };
  const options = { accounts: () => [ME], archive, run: run as never };

  at(0);
  await expect(gmailCopier(options)()).rejects.toThrow(
    "first-pass page-2 error"
  );
  // Page 1 was inserted as historical export, and the first pass is still incomplete.
  expect(readAll(archive).map((e) => e.chat)).toEqual(["th-m1"]);
  expect(incomingArchived("gmail", "eventId", 0, archive).rows).toEqual([]);

  // Restart finishes page 2: `m2` is still written as historical `export:`, not a live arrival.
  failPage2 = false;
  at(60);
  expect(await gmailCopier(options)()).toBe(1);
  expect(readAll(archive).map((e) => e.chat)).toEqual(["th-m2", "th-m1"]);
  expect(incomingArchived("gmail", "eventId", 0, archive).rows).toEqual([]);

  // Now that the first pass completed, subsequent live mail counts as an arrival.
  phase = "live";
  at(120);
  expect(await gmailCopier(options)()).toBe(1);
  expect(
    incomingArchived("gmail", "eventId", 0, archive).rows.map((r) => r.id)
  ).toEqual(["gmail:th-live1/live1.mid@mail.example.com"]);
});

test("a failing file insert rolls back the Gmail message row in the same SQLite transaction", async () => {
  const g = fakeGog();
  g.live.set(ME, ["seed"]);
  g.messages.set("seed", got("seed"));
  const archive = dir();
  const options = { accounts: () => [ME], archive, run: g.run };

  at(0);
  expect(await gmailCopier(options)()).toBe(1);

  g.live.set(ME, ["seed", "with-file"]);
  g.messages.set(
    "with-file",
    got("with-file", {
      internalDate: T0 + HOUR_MS,
      parts: [
        { filename: "receipt.pdf", mimeType: "application/pdf", partId: "1" },
      ],
    })
  );
  const db = new Database(archiveDb("gmail", archive));
  try {
    db.run(
      "create trigger block_gmail_file before insert on files begin select raise(abort, 'synthetic file failure'); end"
    );
    at(60);
    await expect(gmailCopier(options)()).rejects.toThrow(
      "synthetic file failure"
    );
    // Neither the message nor the file was committed.
    expect(readAll(archive).map((e) => e.chat)).toEqual(["th-seed"]);
    expect(db.query("select * from files").all()).toEqual([]);

    db.run("drop trigger block_gmail_file");
    at(120);
    expect(await gmailCopier(options)()).toBe(1);
    const saved = readAll(archive).find((e) => e.chat === "th-with-file");
    expect(saved?.files?.[0]?.name).toBe("receipt.pdf");
  } finally {
    db.close();
  }
});

test("a pre-checkpoint Gmail archive persists its baseline before page-1 inserts so a page-2 failure still recovers the gap", async () => {
  const { archive, cutoffs, heal, options } = pagedLiveFixture(
    "upgrade page-2 failure"
  );

  // Seed an archive with rows + cursor, then remove the checkpoint file to simulate a pre-checkpoint upgrade.
  at(0);
  expect(await gmailCopier(options)()).toBe(1);
  const checkpoint = archiveCheckpointPath("gmail", archive);
  rmSync(checkpoint, { force: true });
  expect(existsSync(checkpoint)).toBe(false);

  // First post-upgrade pass inserts page 1 (+5d), then fails on page 2 (+2d).
  at((6 * DAY_MS) / 1000);
  await expect(gmailCopier(options)()).rejects.toThrow(
    "upgrade page-2 failure"
  );
  // Pre-upgrade baseline was persisted before page 1 committed.
  expect(existsSync(checkpoint)).toBe(true);
  expect(readAll(archive).map((e) => e.chat)).toEqual(["th-seed", "th-newer"]);

  // Retry uses the persisted pre-upgrade cutoff (not +5d max(at)) and recovers `gap`.
  heal();
  at((6 * DAY_MS) / 1000 + 60);
  expect(await gmailCopier(options)()).toBe(1);
  expect(new Set(cutoffs).size).toBe(1);
  expect(readAll(archive).map((e) => e.chat)).toEqual([
    "th-seed",
    "th-gap",
    "th-newer",
  ]);
});
