import { Database } from "bun:sqlite";
import { afterEach, expect, test as it, mock, spyOn } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { readSettings, setSettings } from "../../core/settings";
import { SOURCE_NAMES } from "../../core/source-name";
import { openWritable } from "../../core/sqlite";
import { Correction } from "../../records/correction";
import type { Episode } from "../../records/episode";
import type { SourceEvent } from "../../records/source";
import {
  matrixArchive,
  openWhatsapp,
} from "../../sources/archive/archive-store";
import {
  ARCHIVE,
  archiveDb,
  readArchivedMessageAt,
} from "../../sources/archive/archived";
import { bridgedMessaging } from "../../sources/bridges/bridged-chats";
import { copyBridged } from "../../sources/bridges/bridged-copy";
import { readBridged } from "../../sources/bridges/bridged-reads";
import { readGithub } from "../../sources/github/github";
import type { Descriptor } from "../../sources/shared/contract";
import { networkNamed } from "../../sources/shared/networks";
import {
  ANA,
  lineHomeserver,
  ROOM,
} from "../../test-data/matrix-homeserver-fixture";
import { madeBy, unit } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceStore,
} from "../../test-data/store-fixtures";
import { apply } from "../../voice-server/voice-server-feed";
import * as correctionsModule from "../corrections/corrections";
import { messageRefOf, NO_DELETIONS } from "../corrections/deletions";
import { extraUnitRefsOf, readResolvedTarget } from "../deletion-targets";
import { readEpisode } from "../episodes/person-episodes";
import * as readEpisodesModule from "../episodes/read-episodes";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../owner-requests/submitted-request-events";
import { openById } from "../reads/open-by-id";
import { parseRef } from "../refs/refs";
import { reindex } from "../search/index-writer";
import * as memoryPathsModule from "../store/memory-paths";
import * as readIndexModule from "../store/read-index";
import { findMessageIn } from "../units/message-by-id";
import * as readFilesModule from "../units/read-files";
import * as readUnitsModule from "../units/read-units";
import * as sources from "../units/sources";
import { dayUnitId } from "../units/unit-ids";
import type { SharedReads } from "./find-refs";
import { findRef, isOpenableRef, readsOnce } from "./find-refs";

afterEach(() => mock.restore());

const MATTER = "matter_aaaaaaaaaaaa";
const OBS = "obs_cccccccccccc";
type BookMatter = Awaited<ReturnType<SharedReads["book"]>>[number];
const matterStub = (
  id: string,
  steps: BookMatter["steps"] = []
): BookMatter => ({
  areas: [],
  hasOwnOpenStep: false,
  id,
  important: false,
  lifecycle: "open",
  name: id,
  openSteps: [],
  owedTo: [],
  projects: [],
  status: "moving",
  steps,
  waitingOn: [],
  with: [],
});
const reads: SharedReads = {
  book: () =>
    Promise.resolve([
      matterStub(MATTER),
      matterStub("matter_eeeeeeeeeeee", [
        {
          at: "2026-10-14T10:00:00.000Z",
          day: "2026-10-14",
          kind: "todo_item",
          quote: "",
          ref: "entry_eeeeeeeeeeee",
          text: "",
        },
      ]),
    ]),
  people: readsOnce().people,
};
const open = () => {
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1")],
      turns: [turnFixture(0, "2026-10-14T10:00:00.000Z", null, null)],
    })
  );
  return store;
};
/** Whether `id` names something that exists, or why not. */
const found = async (id: string) => {
  const parsed = parseRef(id);
  if ("error" in parsed) {
    throw new Error(parsed.error);
  }
  const f = await findRef(parsed, reads, open);
  return f.found ? true : f.why;
};

it("each kind: a live ref is found, a dead one says why", async () => {
  expect(await found("ask/owner_request")).toBe(true);
  expect(await found("ask/draft")).toBe(true);
  expect(await found("ask/nope")).toContain("no page ask/nope");
  expect(await found("person:test-ana/now")).toBe(true);
  expect(await found("person:test-nobody/now")).toBe(
    "no one is person:test-nobody"
  );
  expect(await found("project:garden/now")).toContain("no read parts");
  // A part an add-on supplies, or a conversation summary, may not be there to open: never a link.
  expect(await found("person:test-ana/persona")).toContain("persona");
  expect(
    await found("person:test-ana/conversation/job-1:0@2026-10-14T10:00:00.000Z")
  ).toContain("conversation");
  expect(await found(MATTER)).toBe(true);
  expect(await found("matter_dddddddddddd")).toBe(
    "no matter matter_dddddddddddd"
  );
  // A to-do item held in a larger matter opens that matter (life#2087: a card closing it links each open step).
  expect(await found("entry_eeeeeeeeeeee")).toBe(true);
  expect(await found("entry_ffffffffffff")).toBe(
    "no matter entry_ffffffffffff"
  );
  expect(await found("job-1:0@2026-10-14T10:00:00.000Z")).toBe(true);
  expect(await found("job-9:0@2026-10-14T10:00:00.000Z")).toContain(
    "no turn job-9"
  );
  expect(await found("c1")).toBe(true);
  expect(await found("c9")).toBe("no conversation c9");
  // His payments of some days open only while payments are on (off in a test's settings).
  expect(await found("payments-days:2026-11-01/2026-11-30")).toBe(
    "payments are off"
  );
});

// What `findRef` refuses for a ref's kind or source, before reading any record (`refusalOf`, `NOT_FETCHED`).
const REFUSED =
  /not fetched|not to fetch|no page ask|no read parts|no part "|only a person's|is off or holds no messages|message by its id|payments are off/;

it("openable-matches-fetchable: every ref a card's link may name (`isOpenableRef`) is one `findRef` reads, never refuses", async () => {
  // Every source on, a message ref of each; one ref of every other kind.
  spyOn(sources, "enabledSources").mockReturnValue(sources.SOURCES);
  const ids = [
    ...SOURCE_NAMES.map((s) => `msg:${s}|x1`),
    "chat:whatsapp|120@g.us",
    "ask/owner_request",
    "ask/nope",
    "person:test-ana/now",
    "person:test-ana/persona",
    "project:garden/now",
    MATTER,
    "entry_eeeeeeeeeeee",
    `${MATTER}/thread`,
    OBS,
    "unit_000000000001",
    "ep_000000000001",
    "file:a.pdf",
    "payments-days:2026-11-01/2026-11-30",
    "job-1:0@2026-10-14T10:00:00.000Z",
    "c1",
    ...["dec_000000000001", "ins_000000000001", "apt_000000000001"],
  ];
  // Each unit read, each step's key held by a matter (`entry_eeeeeeeeeeee` is, in `reads`' book).
  const accepted = ids.filter((id) => isOpenableRef(id, () => true, true));
  // Each refusing kind and source is left out, and some of each are kept.
  expect(accepted).toContain("msg:whatsapp|x1");
  expect(accepted).toContain("msg:phone|x1");
  expect(accepted).not.toContain("msg:notes|x1");
  expect(accepted).not.toContain("c1");
  for (const id of accepted) {
    const why = await found(id);
    expect([id, why === true || !REFUSED.test(why)]).toEqual([id, true]);
  }
  for (const id of ids.filter((x) => !accepted.includes(x) && x !== "c1")) {
    const why = await found(id);
    expect([id, typeof why === "string" && REFUSED.test(why)]).toEqual([
      id,
      true,
    ]);
  }
});

it("an observation by its index row, a unit, a file's line", async () => {
  const db = new Database(":memory:");
  db.run(
    "create table observations (id text, date text, text text, channel text, ref text, speaker text, unit text, superseded_by text); create table observation_lines (id text, made_hash text);"
  );
  db.query("insert into observations (id, date, text) values (?, ?, ?)").run(
    OBS,
    "2026-10-14",
    "Kit fixed it"
  );
  spyOn(readIndexModule, "readIndex").mockImplementation((read) => read(db));
  spyOn(readUnitsModule, "readUnit").mockImplementation((id) =>
    Promise.resolve(id === "unit_000000000001" ? unit() : undefined)
  );
  spyOn(readFilesModule, "readFiles").mockReturnValue(
    new Map([
      [
        "whatsapp:120@g.us/S1",
        {
          description: "A boiler's label",
          hash: "0123456789abcdef",
          ref: "whatsapp:120@g.us/S1",
          schemaVersion: 1 as const,
        },
      ],
    ])
  );
  expect(await found(OBS)).toBe(true);
  expect(await found("obs_eeeeeeeeeeee")).toBe(
    "no observation obs_eeeeeeeeeeee"
  );
  expect(await found("unit_000000000001")).toBe(true);
  expect(await found("unit_000000000002")).toBe("no unit unit_000000000002");
  expect(await found("file:whatsapp:120@g.us/S1")).toBe(true);
  expect(await found("file:whatsapp:120@g.us/S2")).toBe(
    "no file whatsapp:120@g.us/S2"
  );
});

it("a message by its id, whatever its age; a source that can't find one says so", async () => {
  const id = "whatsapp:120@g.us/S1#2";
  const event = {
    at: "2020-01-02T03:04:05.000Z",
    chat: "120@g.us",
    fromMe: false,
    id,
    sender: "+66600000001",
    source: "whatsapp",
    text: "The boiler is fixed",
  } as SourceEvent;
  const read = mock((since: Date) =>
    since.toISOString() === event.at ? [event] : []
  );
  // He turned WhatsApp on, and Notes, whose store finds no message by id; Messages is off.
  const mockedSources: Descriptor[] = [
    {
      kind: "chat",
      label: "WhatsApp",
      messageAt: (m: string) =>
        m === id ? { first: event.at, last: event.at } : undefined,
      name: "whatsapp",
      onMap: false,
      read,
      silentAfter: 1,
    },
    {
      kind: "own_writing",
      label: "Notes",
      name: "notes",
      onMap: false,
      read: () => [],
      silentAfter: 1,
    },
  ];
  spyOn(sources, "enabledSources").mockReturnValue(mockedSources);
  expect(await found(`msg:whatsapp|${id}`)).toBe(true);
  expect(await found("msg:whatsapp|whatsapp:120@g.us/S9")).toBe(
    "no WhatsApp message whatsapp:120@g.us/S9"
  );
  expect(await found("msg:notes|notes:1")).toBe(
    "notes is off or holds no messages"
  );
  expect(await found("msg:imessage|imessage:G1")).toBe(
    "imessage is off or holds no messages"
  );
  const plain = await openById(`msg:whatsapp|${id}`, undefined, undefined, () =>
    Promise.resolve("")
  );
  expect(typeof plain).toBe("string");
  expect(plain).toContain("+66 60 000 0001 · WhatsApp ·");
  expect(plain).toContain("\nThe boiler is fixed");
  expect(plain).not.toContain(id);
  expect(plain).not.toContain("2020-01-02T03:04:05.000Z");
  // Shown as every chat reader shows it: a secret's value redacted.
  event.text = "The boiler is fixed\nthe door code secret is 4471";
  const shown = await openById(`msg:whatsapp|${id}`, undefined, undefined, () =>
    Promise.resolve("")
  );
  expect(shown).toContain("the door code secret is [secret removed]");
  expect(shown).not.toContain("4471");
});

it("fetch-opens-an-episode: an episode id opens the episode as it stands, a dead one says why", async () => {
  const episode = {
    copies: [],
    day: "2031-02-03",
    end: null,
    id: "ep_0000000000e1",
    importance: 2,
    madeBy,
    people: [],
    place: "the harbour",
    schemaVersion: 1,
    start: "2031-02-03 09:00",
    title: "Boat repair",
    units: ["unit_0000000000e1", "unit_0000000000e2"],
    what: "Fixed the hull.",
    within: null,
  } satisfies Episode;
  const path = join(memoryPathsModule.EPISODES, `${episode.day}.jsonl`);
  mkdirSync(memoryPathsModule.EPISODES, { recursive: true });
  writeFileSync(path, `${JSON.stringify(episode)}\n`);
  try {
    expect(await found(episode.id)).toBe(true);
    expect(await found("ep_0000000000e9")).toBe("no episode ep_0000000000e9");
    const shown = JSON.stringify(
      await openById(episode.id, undefined, undefined, () =>
        Promise.resolve("")
      )
    );
    expect(shown).toContain("Boat repair");
    expect(shown).toContain("Fixed the hull.");
    expect(shown).toContain("unit_0000000000e1 unit_0000000000e2");
  } finally {
    rmSync(path, { force: true });
  }
});

it("fetch prints a miss as before", async () => {
  const none = () => Promise.resolve("");
  expect(
    await openById("unit_000000000000", undefined, undefined, none)
  ).toContain("(no unit unit_000000000000)");
  expect(await openById("ask/nope", undefined, undefined, none)).toContain(
    "(no page ask/nope: ask/owner_request, ask/draft"
  );
});

const seedQrWaRow = (): void => {
  const wa = openWhatsapp(ARCHIVE);
  try {
    wa.run(
      "insert into messages (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt) values ('QR1', '155@s.whatsapp.net', 'Reef', '155@s.whatsapp.net', 'Reef', 0, '2026-10-14T08:00:00.000Z', 0, 'PromptPay QR attached', '', '2026-10-14T08:00:01.000Z')"
    );
  } finally {
    wa.close();
  }
};

const withLiveQrMessage = async (body: () => Promise<void>): Promise<void> => {
  const prevSources = readSettings().sources;
  seedQrWaRow();
  setSettings({ sources: [...new Set([...prevSources, "whatsapp" as const])] });
  try {
    await body();
  } finally {
    setSettings({ sources: prevSources });
    const waBase = archiveDb("whatsapp");
    await Promise.all([
      ...["", "-wal", "-shm"].map((s) => rm(`${waBase}${s}`, { force: true })),
      rm(OWNER_REQUESTS, { force: true }),
    ]);
  }
};

it("a card's context is required Markdown, at most 20,000 characters, and its life: links must open", async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  const now = new Date("2026-11-18T09:00:00.000Z");
  const ask = (context: string) => ({
    context,
    deadline: "2026-11-20T09:00:00.000Z",
    onSilence: null,
    options: [
      { id: "yes", label: "Book Kit" },
      { id: "wait", label: "Wait" },
    ],
    question: "Book Kit to fix the boiler?",
    title: "Fix the boiler",
  });
  await expect(submitOwnerRequest("planner", ask("  "), now)).rejects.toThrow(
    "`context` is required"
  );
  await expect(
    submitOwnerRequest("planner", ask("x".repeat(20_001)), now)
  ).rejects.toThrow("20000");
  await expect(
    submitOwnerRequest(
      "planner",
      ask("Kit's [quote](life:unit_0000000000ff)."),
      now
    )
  ).rejects.toThrow("the link life:unit_0000000000ff opens nothing (no unit");
  // An arrival has no ref: the refusal says what to write instead.
  await expect(
    submitOwnerRequest(
      "planner",
      ask("He reached [the post office](life:places:p1/arrived)."),
      now
    )
  ).rejects.toThrow(
    "a place or an arrival has none: name it and its time in words and link its matter"
  );
  // A link inside code is not checked; a live one passes.
  const asked = await submitOwnerRequest(
    "planner",
    ask(
      "See [how a draft is asked](life:ask/draft).\n```\n[no](life:unit_0000000000ff)\n```"
    ),
    now
  );
  expect(asked.id).toStartWith("dec_");
  // A QR's message ref must open and resolve to live evidence; non-evidence refs are refused, live messages pass.
  const qr = (ref: string) => ({
    ...ask("Reef sent the code."),
    needs: [{ kind: "qr", ref, source: "Reef's WhatsApp of Tue" }],
  });
  await expect(
    submitOwnerRequest("planner", qr("unit_0000000000ff"), now)
  ).rejects.toThrow("the need's `ref` unit_0000000000ff opens nothing");
  // Where a call's number was found must open too.
  await expect(
    submitOwnerRequest(
      "planner",
      {
        ...ask("Reef only takes calls."),
        needs: [
          {
            kind: "call",
            name: "Reef",
            number: "+33199001234",
            ref: "unit_0000000000ff",
            source: "Reef's WhatsApp of Tue",
          },
        ],
      },
      now
    )
  ).rejects.toThrow("the need's `ref` unit_0000000000ff opens nothing");
  await expect(
    submitOwnerRequest("planner", qr("ask/draft"), now)
  ).rejects.toThrow("is not a message, file, unit or observation ref");
  await withLiveQrMessage(async () => {
    const liveQr = qr("msg:whatsapp|whatsapp:155@s.whatsapp.net/QR1");
    expect((await submitOwnerRequest("planner", liveQr, now)).id).toStartWith(
      "dec_"
    );
  });
});

/** The archive of a comment an issue of `o/r` got, as the copier left it: GitHub's own dates, without milliseconds. */
const archivedComment = (archive: string) => {
  const db = openWritable(archiveDb("github", archive));
  try {
    db.run(matrixArchive(""));
    db.run(
      `insert into messages
        (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
        values (31, '31', 'o/r#1', null, 'Bob', 'Bob', 0, '2026-11-18T09:00:00Z', 'comment', 'me too', 0, '2026-11-18T09:00:00Z'),
        (32, '32', 'o/removed#1', null, 'Bob', 'Bob', 0, '2026-11-18T09:00:00Z', 'comment', 'excluded', 0, '2026-11-18T09:00:00Z')`
    );
  } finally {
    db.close();
  }
};

it("a stored GitHub comment is found by its id at its instant, which its archive keeps without milliseconds", () => {
  const archive = mkdtempSync(join(tmpdir(), "github-"));
  archivedComment(archive);
  const github = {
    kind: "chat" as const,
    label: "GitHub",
    messageAt: (id: string) =>
      readArchivedMessageAt("github", id, archive, true),
    read: (since: Date, before?: Date) =>
      readGithub(since, before, { archive }),
  };
  const { githubRepos } = readSettings();
  try {
    setSettings({ githubRepos: ["o/r"] });
    const rows = readGithub(new Date(0), undefined, { archive });
    expect(rows.map((r) => r.id)).toEqual(["github:o/r#1/31"]);
    const comment31 = findMessageIn(github, "github:o/r#1/31");
    expect(comment31.found && comment31.event.text).toContain("me too");
    expect(findMessageIn(github, "github:o/removed#1/32").found).toBe(false);
    expect(findMessageIn(github, "github:o/r#1/319").found).toBe(false);
    setSettings({ githubRepos: null });
    expect(readGithub(new Date(0), undefined, { archive })).toEqual([]);
  } finally {
    setSettings({ githubRepos: githubRepos ?? null });
    rmSync(archive, { force: true, recursive: true });
  }
});

it("bridged-sticker-deletable: a bridged sticker is found by its id through Messaging, in no unit, and no longer once he deleted it", async () => {
  const hs = lineHomeserver();
  const archive = mkdtempSync(join(tmpdir(), "sticker-"));
  hs.event("m.room.message", ANA, { body: "hi", msgtype: "m.text" });
  hs.event("m.sticker", ANA, {
    body: "a waving cat",
    info: { mimetype: "image/webp" },
    url: "mxc://life.local/s",
  });
  copyBridged("line", archive, clock().getTime(), hs.synapse);
  const line = networkNamed("line");
  const options = { archive, synapse: hs.synapse };
  const messaging = bridgedMessaging(line, options);
  const id = messaging.page(ROOM, {}, 5).find((m) => m.sticker)?.id ?? "";
  const d: Descriptor = {
    kind: "chat",
    label: "LINE",
    messageAt: (x: string) => readArchivedMessageAt("line", x, archive),
    messaging,
    name: "line",
    onMap: false,
    silentAfter: 1,
    read: (since: Date, before?: Date) =>
      readBridged(line, since, before, options),
  };
  const sticker = findMessageIn(d, id);
  expect(sticker.found && sticker.event).toMatchObject({
    chat: ROOM,
    fromMe: false,
    id,
    text: "a waving cat",
  });
  // No unit holds a sticker (`read` gives none): a deletion of it names none, so its day's facts stay (#2672).
  spyOn(sources, "enabledSources").mockReturnValue([d]);
  const [text] = readBridged(line, new Date(0), undefined, options);
  const targets = await Promise.all(
    [id, text?.id ?? ""].map((x) => readResolvedTarget(messageRefOf("line", x)))
  );
  expect(targets.map((t) => t.unit)).toEqual([
    undefined,
    text && dayUnitId(text),
  ]);
  expect([...extraUnitRefsOf(targets.slice(0, 1), []).keys()]).toEqual([]);
  spyOn(correctionsModule, "deletionsNow").mockReturnValue({
    ...NO_DELETIONS,
    refs: new Set([messageRefOf("line", id)]),
  });
  expect(findMessageIn(d, id).found).toBe(false);
  rmSync(archive, { force: true, recursive: true });
});

it("fetch-episode-reads-its-days: an episode is read from the day files the index names and those written since, merged over its days, never every day", async () => {
  const line = (day: string, title: string, units: string[]) =>
    `${JSON.stringify({
      copies: [],
      day,
      end: "2031-03-06",
      id: "ep_0000000000f1",
      importance: 2,
      madeBy,
      people: [],
      place: null,
      schemaVersion: 1,
      start: "2031-03-05 22:00",
      title,
      units,
      what: "Sailed overnight.",
      within: null,
    } satisfies Episode)}\n`;
  const file = (day: string) =>
    join(memoryPathsModule.EPISODES, `${day}.jsonl`);
  mkdirSync(memoryPathsModule.EPISODES, { recursive: true });
  writeFileSync(
    file("2031-03-05"),
    line("2031-03-05", "Night sail", ["unit_0000000000f1"])
  );
  writeFileSync(
    file("2031-03-06"),
    line("2031-03-06", "Night sail", ["unit_0000000000f2"])
  );
  mkdirSync(dirname(memoryPathsModule.INDEX), { recursive: true });
  try {
    await reindex();
    const everyDay = spyOn(readEpisodesModule, "episodesWhere");
    const read = await readEpisode("ep_0000000000f1");
    expect(read?.units).toEqual(["unit_0000000000f1", "unit_0000000000f2"]);
    expect(await readEpisode("ep_0000000000f9")).toBeUndefined();
    // Revised into a new day after the last reindex: its newest version, never the indexed one.
    writeFileSync(
      file("2031-03-07"),
      line("2031-03-07", "Night sail, then the harbour", ["unit_0000000000f3"])
    );
    // Revised a minute after the reindex began, into a day the index never saw.
    const later = new Date(clock().getTime() + 60_000);
    utimesSync(file("2031-03-07"), later, later);
    expect((await readEpisode("ep_0000000000f1"))?.title).toBe(
      "Night sail, then the harbour"
    );
    // Deleted: a miss, before and after the reindex.
    appendJsonl(memoryPathsModule.CORRECTIONS, Correction, [
      {
        at: new Date().toISOString(),
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["ep_0000000000f1"],
        said: "that goes",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    expect(await readEpisode("ep_0000000000f1")).toBeUndefined();
    expect(everyDay).not.toHaveBeenCalled();
    await reindex();
    expect(await readEpisode("ep_0000000000f1")).toBeUndefined();
  } finally {
    for (const day of ["2031-03-05", "2031-03-06", "2031-03-07"]) {
      rmSync(file(day), { force: true });
    }
  }
});
