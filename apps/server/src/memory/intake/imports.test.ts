import { beforeEach, describe, expect, it, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { sha256Hex } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { holder } from "../../core/lock";
import { OWNER_DATA_DIR } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import type { AskOnceOptions } from "../../models/contract/model-call";
import { Imported } from "../../records/imported";
import { conversationsOf } from "../../sources/assistants/assistants";
import {
  assistantExportDoor,
  exportCopiesOf,
  exportsDir,
  readAssistantExport,
} from "../../sources/assistants/assistants-exports";
import { readAssistantRecords } from "../../sources/assistants/assistants-records";
import { readFetch } from "../lookups/words";
import { IMPORTED } from "../store/memory-paths";
import {
  dryImportFolder,
  exportSourceOf,
  importFolder,
  keepExport,
  parseJudged,
  readImportCounts,
} from "./imports";

beforeEach(() =>
  rmSync(exportsDir("claude"), { force: true, recursive: true })
);

// A made-up claude.ai export: one conversation about his life, one only code.
const exportOf = (text: string) => [
  {
    chat_messages: [
      {
        created_at: "2026-03-02T09:15:00.000Z",
        sender: "human",
        text,
        uuid: "m1",
      },
    ],
    name: "Ada's move",
    uuid: "imp1",
  },
  {
    chat_messages: [
      {
        created_at: "2026-03-03T10:00:00.000Z",
        sender: "human",
        text: "```ts\nthrow new Error()\n```",
        uuid: "m2",
      },
    ],
    name: "A bug",
    uuid: "imp2",
  },
];

const folderWith = (json: unknown) => {
  const dir = mkdtempSync(join(tmpdir(), "export-"));
  writeFileSync(join(dir, "conversations.json"), JSON.stringify(json));
  return dir;
};

test("an export is counted before anything of it is kept: new, known, and what judging reads", () => {
  const folder = folderWith(exportOf("My sister Ada moves to Lyon in May."));
  // The code-only conversation holds nothing Life reads: it counts nowhere.
  expect(readImportCounts(folder)).toEqual({
    calls: 1,
    days: { from: "2026-03-02", to: "2026-03-02" },
    due: 1,
    gistChars: 35,
    known: 0,
    new: 1,
  });
  expect(existsSync(exportsDir("claude"))).toBe(false);
});

test("importFolder routes each export to its source's door", () => {
  const claude = folderWith(exportOf("My sister Ada moves to Lyon in May."));
  const chat = join(mkdtempSync(join(tmpdir(), "whatsapp-")), "_chat.txt");
  writeFileSync(chat, "[02/03/2026, 09:15:00] Ada: See you in Lyon\n");
  // Instagram's export holds a chat's .txt too: it is still Instagram's.
  const instagram = mkdtempSync(join(tmpdir(), "instagram-"));
  mkdirSync(join(instagram, "your_instagram_activity/messages/inbox"), {
    recursive: true,
  });
  writeFileSync(join(instagram, "_chat.txt"), "");
  const nothing = mkdtempSync(join(tmpdir(), "nothing-"));
  const chatgpt = folderWith([chatgptConversation("c1", "Ada moves.")]);
  expect(
    [claude, chatgpt, chat, instagram, nothing].map(
      (p) => exportSourceOf(p)?.name
    )
  ).toEqual(["claude", "chatgpt", "whatsapp", "instagram", undefined]);
});

// A .txt whose lines are no chat Life reads.
const unreadableTxt = (name: string) => {
  const file = join(mkdtempSync(join(tmpdir(), "txt-")), name);
  writeFileSync(file, "Shopping list\nmilk\nbread\n");
  return file;
};
const quiet = () => [
  spyOn(process.stdout, "write").mockImplementation(() => true),
  spyOn(process.stderr, "write").mockImplementation(() => true),
];

test("a dry run of a WhatsApp export Life can't read exits 2", async () => {
  const file = unreadableTxt("_chat.txt");
  const source = exportSourceOf(file);
  const spies = quiet();
  try {
    expect(source?.name).toBe("whatsapp");
    expect(source && (await dryImportFolder(file, source))).toBe(2);
  } finally {
    for (const s of spies) {
      s.mockRestore();
    }
  }
});

test("instagram-dry-before-init: an Instagram dry run needs no truth/", async () => {
  // Two made-up chats: the name in both is his.
  const folder = mkdtempSync(join(tmpdir(), "instagram-"));
  for (const [other, id] of [
    ["Bo Test", "bo_10001"],
    ["Cy Test", "cy_10002"],
  ] as const) {
    const dir = join(folder, "your_instagram_activity/messages/inbox", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "message_1.json"),
      JSON.stringify({
        messages: [
          {
            content: "Hi",
            sender_name: other,
            timestamp_ms: 1_772_442_900_000,
          },
        ],
        participants: [{ name: other }, { name: "Sam Test" }],
        title: other,
      })
    );
  }
  const people = join(OWNER_DATA_DIR, "truth", "people.yaml");
  renameSync(people, `${people}.away`);
  const spies = quiet();
  try {
    const source = exportSourceOf(folder);
    expect(source?.name).toBe("instagram");
    expect(source && (await dryImportFolder(folder, source))).toBe(0);
  } finally {
    renameSync(`${people}.away`, people);
    for (const s of spies) {
      s.mockRestore();
    }
  }
});

const ctx = { atWall: () => "2026-03-02T09:15:00.000Z", ownerNames: [] };

test("keeping an export releases the archive lock when its door throws", async () => {
  const failing = {
    exports: {
      isExport: () => true,
      keep: () => {
        throw new Error("disk full");
      },
      writesArchive: true as const,
    },
    kind: "chat" as const,
    label: "Made up",
    name: "whatsapp" as const,
    onMap: false as const,
    read: () => [],
    silentAfter: 1,
  };
  await expect(keepExport("/nowhere", failing, ctx)).rejects.toThrow(
    "disk full"
  );
  expect(holder("archive")).toBeNull();
});

test("a WhatsApp .txt Life can't read, not named as WhatsApp's, is refused and not kept", async () => {
  const file = unreadableTxt("notes.txt");
  const source = exportSourceOf(file);
  const spies = quiet();
  try {
    expect(source?.name).toBe("whatsapp");
    const done = source && (await keepExport(file, source, ctx));
    expect(done?.isRefused).toBe(true);
  } finally {
    for (const s of spies) {
      s.mockRestore();
    }
  }
});

// ChatGPT's own shape: a tree of messages, his the `user` ones.
const chatgptConversation = (id: string, text: string) => ({
  conversation_id: id,
  create_time: 1_772_442_900,
  current_node: "n1",
  mapping: {
    n1: {
      message: {
        author: { role: "user" },
        content: { content_type: "text", parts: [text] },
        create_time: 1_772_442_900,
        id: `${id}-m1`,
      },
    },
  },
  title: id,
});

test("a ChatGPT export split into numbered files is one export, in the files' order", async () => {
  const dir = mkdtempSync(join(tmpdir(), "export-"));
  const [first, second] = [
    chatgptConversation("c1", "My sister Ada moves to Lyon in May."),
    chatgptConversation("c2", "I will visit Ada after her move."),
  ];
  // Written out of order, beside the export's other files; 1000 comes after 999, by number and not by letters.
  await writeFile(
    join(dir, "conversations-1000.json"),
    JSON.stringify([second])
  );
  await writeFile(join(dir, "conversations-999.json"), JSON.stringify([first]));
  await writeFile(join(dir, "conversation_asset_file_names.json"), "{}");
  const read = readAssistantExport(dir);
  expect([read.source, read.conversations.map((c) => c.id)]).toEqual([
    "chatgpt",
    ["c1", "c2"],
  ]);
  // What Life keeps is the two as one file, the same bytes on every read: a repeated import is not another export.
  expect(read.hash).toBe(sha256Hex(JSON.stringify([first, second])));
  expect(readAssistantExport(dir).hash).toBe(read.hash);
});

test("a judging reply is checked: one line per conversation asked about", () => {
  const judged = parseJudged(
    {
      conversations: [
        { id: "c1", keep: true, why: "His sister's move." },
        { id: "c1", keep: false, why: "Again." },
        { id: "zz", keep: true, why: "Not asked." },
      ],
    },
    new Map([["c1", "h1"]]),
    {
      at: "2026-10-21T00:00:00.000Z",
      madeBy: {
        engine: "codex",
        model: "m",
        prompt: "import-keep.v1",
        run: "r",
      },
      source: "claude",
    }
  );
  expect(judged.invalid).toBe(2);
  expect(judged.records.map((r) => [r.conversation, r.keep, r.hash])).toEqual([
    ["claude:c1", true, "h1"],
  ]);
});

test("an import with no engine of its own runs on his engine, never on none", async () => {
  const folder = folderWith(exportOf("An older export."));
  const before = settings().backfillEngine;
  const schedule = await import("../runs/schedule");
  const models = await import("../../models/llm");
  const quota = spyOn(schedule, "spareQuota").mockResolvedValue(undefined);
  const ask = spyOn(models, "askOnce").mockResolvedValue({
    conversations: [{ id: "c1", keep: true, why: "About family." }],
  });
  try {
    setSettings({ backfillEngine: null });
    await importFolder(folder);
    expect(quota).toHaveBeenCalledWith("claude");
    expect(ask.mock.calls[0]?.[0].llm.engine).toBe("claude");
    expect(existsSync(exportsDir("claude"))).toBe(true);
  } finally {
    ask.mockRestore();
    quota.mockRestore();
    setSettings({ backfillEngine: before ?? null });
  }
});

test("imports route quota and calls to the historical engine and keep import-keep.v1 judgments across engines", async () => {
  const json = exportOf("My sister Ada moves to Lyon in May.");
  const first = json.at(0);
  if (!first) {
    throw new Error("missing fixture conversation");
  }
  first.uuid = "already";
  const next = {
    ...first,
    chat_messages: [
      {
        created_at: "2026-03-02T10:15:00.000Z",
        sender: "human",
        text: "I will visit Ada after her move.",
        uuid: "next",
      },
    ],
    uuid: "remaining",
  };
  json.push(next, {
    ...first,
    chat_messages: [
      {
        created_at: "2001-01-01T23:30:00.000Z",
        sender: "human",
        text: "Explain these general design options.",
        uuid: "old-message",
      },
    ],
    uuid: "ancient-unkept",
  });
  const folder = folderWith(json);
  mkdirSync(exportsDir("claude"), { recursive: true });
  writeFileSync(
    join(exportsDir("claude"), "conversations.json"),
    JSON.stringify(json)
  );
  appendJsonl(IMPORTED, Imported, [
    {
      at: "2026-03-04T00:00:00Z",
      conversation: "claude:ancient-unkept",
      keep: false,
      madeBy: {
        engine: "claude",
        model: "old",
        prompt: "import-keep.v1",
        run: "old",
      },
      schemaVersion: 1,
      why: "General work, still searchable.",
    },
    {
      at: "2026-03-04T00:00:00Z",
      conversation: "claude:already",
      keep: true,
      madeBy: {
        engine: "claude",
        model: "old",
        prompt: "import-keep.v1",
        run: "old",
      },
      schemaVersion: 1,
      why: "About family.",
    },
  ]);
  const before = settings().backfillEngine;
  const schedule = await import("../runs/schedule");
  const models = await import("../../models/llm");
  const zones = await import("../time/zone-store");
  const localDay = spyOn(zones, "localDate").mockImplementation(
    (at) => zones.wall(at, "Pacific/Kiritimati").day
  );
  const quota = spyOn(schedule, "spareQuota").mockResolvedValue(undefined);
  const ask = spyOn(models, "askOnce")
    .mockRejectedValueOnce(new Error("Codex unavailable"))
    .mockResolvedValue({
      conversations: [{ id: "remaining", keep: true, why: "About family." }],
    });
  try {
    setSettings({ backfillEngine: "codex" });
    const deferred = await importFolder(folder);
    expect(deferred).toMatchObject({ asked: 1, failed: 1, unjudged: 1 });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]?.[0].llm.engine).toBe("codex");
    const result = await importFolder(folder);
    expect(quota).toHaveBeenCalledWith("codex");
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[1]?.[0].llm.engine).toBe("codex");
    expect(result).toMatchObject({
      asked: 1,
      failed: 0,
      kept: 2,
      // The copy was already there but its changes never collected: planned again from the other copies.
      units: { days: 2, from: "2001-01-01", to: "2026-03-02" },
      unjudged: 0,
    });
    expect(result).toMatchObject({
      read: { from: "2001-01-02", to: "2026-03-03" },
    });
    expect(await importFolder(folder)).toMatchObject({ asked: 0 });
    expect(ask).toHaveBeenCalledTimes(2);
  } finally {
    ask.mockRestore();
    quota.mockRestore();
    localDay.mockRestore();
    setSettings({ backfillEngine: before ?? null });
  }
});

// A made-up claude.ai conversation: its messages as [id, text, instant].
const chat = (
  uuid: string,
  updated: string,
  ...turns: [string, string, string][]
) => ({
  chat_messages: turns.map(([id, text, at]) => ({
    created_at: at,
    sender: "human",
    text,
    uuid: id,
  })),
  name: uuid,
  updated_at: updated,
  uuid,
});

test("a newer export lands beside the older and only what changed is asked, read and collected", async () => {
  const long = `My sister Ada moves to Lyon in May. ${"We talk about it. ".repeat(180)}`;
  const older = [
    chat("g1", "2026-03-02T10:00:00.000Z", [
      "a",
      long,
      "2026-03-02T09:00:00.000Z",
    ]),
    chat("g2", "2026-03-02T10:00:00.000Z", [
      "b",
      "Bo's dinner is on Friday.",
      "2026-03-02T09:30:00.000Z",
    ]),
    chat("g5", "2026-02-10T10:00:00.000Z", [
      "c",
      "Plan the Sunday lunch.",
      "2026-02-10T09:00:00.000Z",
    ]),
  ];
  const newer = [
    chat(
      "g1",
      "2026-05-01T10:00:00.000Z",
      ["a", long, "2026-03-02T09:00:00.000Z"],
      ["d", "Ada has moved.", "2026-05-01T09:00:00.000Z"]
    ),
    chat("g5", "2026-03-04T10:00:00.000Z", [
      "c",
      "Plan the Monday lunch.",
      "2026-03-04T09:00:00.000Z",
    ]),
    chat("g3", "2026-04-10T10:00:00.000Z", [
      "e",
      "Book the train to Lyon.",
      "2026-04-10T09:00:00.000Z",
    ]),
  ];
  const before = settings().backfillEngine;
  const schedule = await import("../runs/schedule");
  const models = await import("../../models/llm");
  const quota = spyOn(schedule, "spareQuota").mockResolvedValue(undefined);
  const textCalls: { askOnce: (opts: AskOnceOptions) => Promise<unknown> } =
    models;
  const Input = z.object({
    conversations: z.array(z.object({ id: z.string() })),
  });
  const ask = spyOn(textCalls, "askOnce").mockImplementation((opts) =>
    Promise.resolve({
      conversations: Input.parse(opts.input).conversations.map((c) => ({
        id: c.id,
        keep: true,
        why: "About family.",
      })),
    })
  );
  const asked = () =>
    ask.mock.calls
      .flatMap((c) => Input.parse(c[0].input).conversations)
      .map((c) => c.id);
  try {
    setSettings({ backfillEngine: "codex" });
    await importFolder(folderWith(older));
    expect(asked()).toEqual(["g1", "g2", "g5"]);
    const newerFolder = folderWith(newer);
    // g1 grew and g5 changed, g3 is new; g2, missing from the newer export, is Life's already.
    expect(readImportCounts(newerFolder)).toMatchObject({
      calls: 1,
      due: 2,
      known: 1,
      new: 3,
    });
    const result = await importFolder(newerFolder);
    // g1 grew past its gist: not asked again. g5's words changed and g3 is new.
    expect(asked().slice(3)).toEqual(["g5", "g3"]);
    // g5's old day (its edited message moved) is collected too, with every day a change touched.
    expect(result.units).toEqual({
      days: 5,
      from: "2026-02-10",
      to: "2026-05-01",
    });
    // g2 is missing from the newer export and still read; the new turn and conversation are read.
    expect(
      conversationsOf("claude").map((c) => [c.id, c.messages.length])
    ).toEqual([
      ["g1", 2],
      ["g2", 1],
      ["g5", 1],
      ["g3", 1],
    ]);
    expect(readdirSync(exportsDir("claude"))).toHaveLength(2);
    // The same export again adds no copy and asks nothing.
    const again = await importFolder(newerFolder);
    // Nothing is asked again, but the days it changed are planned again: a crash after the copy never loses them.
    expect(again).toMatchObject({ asked: 0, units: result.units });
    expect(readdirSync(exportsDir("claude"))).toHaveLength(2);
    expect(asked()).toHaveLength(5);
  } finally {
    ask.mockRestore();
    quota.mockRestore();
    setSettings({ backfillEngine: before ?? null });
  }
});

test("a judgment line from before hashes stands for the first version: a newer copy asks again only when the gist changed", () => {
  const line = (id: string) => ({
    at: "2026-03-04T00:00:00Z",
    conversation: `claude:${id}`,
    keep: true,
    madeBy: {
      engine: "claude",
      model: "old",
      prompt: "import-keep.v1",
      run: "old",
    },
    schemaVersion: 1 as const,
    why: "About family.",
  });
  appendJsonl(IMPORTED, Imported, [line("same"), line("edited")]);
  const at = "2026-03-02T09:00:00.000Z";
  const older = [
    chat("same", "2026-03-02T10:00:00.000Z", ["a", "Ada moves to Lyon.", at]),
    chat("edited", "2026-03-02T10:00:00.000Z", [
      "b",
      "Bo's dinner is Friday.",
      at,
    ]),
  ];
  const newer = [
    chat("same", "2026-04-02T10:00:00.000Z", ["a", "Ada moves to Lyon.", at]),
    chat("edited", "2026-04-02T10:00:00.000Z", [
      "b",
      "Bo's dinner moved to Sunday.",
      at,
    ]),
  ];
  mkdirSync(exportsDir("claude"), { recursive: true });
  writeFileSync(
    join(exportsDir("claude"), "conversations.json"),
    JSON.stringify(older)
  );
  expect(readImportCounts(folderWith(older)).due).toBe(0);
  // Only the edited one is due: its gist changed; the other is the same words in a later copy.
  expect(readImportCounts(folderWith(newer)).due).toBe(1);
});

test("import-batches-recheck-spend: reserve reached after a batch preserves its results and refuses the next call", async () => {
  const models = await import("../../models/llm");
  const before = settings().backfillEngine;
  const folder = folderWith(
    Array.from({ length: 21 }, (_, i) => ({
      ...exportOf(`My friend Ada planted orchard number ${i}.`)[0],
      uuid: `quota-import-${i}`,
    }))
  );
  const textCalls: { askOnce: (opts: AskOnceOptions) => Promise<unknown> } =
    models;
  const Input = z.object({
    conversations: z.array(z.object({ id: z.string() })),
  });
  const ask = spyOn(textCalls, "askOnce").mockImplementation((opts) =>
    Promise.resolve({
      conversations: Input.parse(opts.input).conversations.map((c) => ({
        id: c.id,
        keep: true,
        why: "About a made-up friend.",
      })),
    })
  );
  let guards = 0;
  const guard = (engine: unknown) => {
    expect(engine).toBe("claude");
    guards += 1;
    if (guards > 2) {
      return Promise.reject(new Error("reserve crossed between batches"));
    }
    return Promise.resolve();
  };
  try {
    setSettings({ backfillEngine: "claude" });
    await expect(importFolder(folder, undefined, guard)).rejects.toThrow(
      "reserve crossed between batches"
    );
    expect(guards).toBe(3);
    expect(ask).toHaveBeenCalledTimes(1);
    const rows = (await Bun.file(IMPORTED).text())
      .trim()
      .split("\n")
      .map((line) => Imported.parse(JSON.parse(line)));
    expect(
      rows.filter((row) => row.conversation.startsWith("claude:quota-import-"))
        .length
    ).toBe(10);
    expect(await importFolder(folder, undefined, async () => {})).toMatchObject(
      {
        asked: 11,
        failed: 0,
        unjudged: 0,
      }
    );
    expect(ask).toHaveBeenCalledTimes(3);
  } finally {
    setSettings({ backfillEngine: before ?? null });
    ask.mockRestore();
    rmSync(folder, { force: true, recursive: true });
  }
});

describe("capture-bounded-ingest", () => {
  const block = 65_536;
  const count = 5000;
  it("declines object roots even when they span multiple blocks", () => {
    for (const size of [1, block * 2]) {
      const folder = folderWith({ unexpected: "x".repeat(size) });
      expect(exportSourceOf(folder)).toBeUndefined();
    }
  });
  it("yields the first conversation before reading the tail and preserves UTF-8 across blocks", () => {
    const prefix = '[{"id":0,"text":"';
    const text = `${"a".repeat(block - prefix.length - 1)}🦊 } ] " \\`;
    const folder = folderWith(
      Array.from({ length: count }, (_, i) => ({
        id: i,
        text: i === 0 ? text : "sample words",
      }))
    );
    let bytes = 0;
    const rows = readAssistantRecords(
      join(folder, "conversations.json"),
      (chunk) => {
        bytes += chunk.length;
      }
    );
    expect(rows.next().value).toStrictEqual({ id: 0, text });
    expect(bytes).toBe(block * 2);
    expect(rows.reduce<number>((n) => n + 1, 0)).toBe(count - 1);
    expect(bytes).toBeGreaterThan(block * 2);
  });
  it("rejects a changed export after planning and publishes only the originally validated bytes", async () => {
    const original = exportOf("My first conversation.");
    const folder = folderWith(original);
    const file = join(folder, "conversations.json");
    const plan = assistantExportDoor("claude").judgeable?.plan(folder);
    await writeFile(
      file,
      JSON.stringify(exportOf("My different conversation."))
    );
    expect(() => plan?.keep()).toThrow("changed since planning");
    await writeFile(file, JSON.stringify(original));
    plan?.keep();
    expect(
      await readFile(join(exportsDir("claude"), "conversations.json"), "utf8")
    ).toBe(JSON.stringify(original));
  });
  it("rejects malformed tails without retaining a partial copy", async () => {
    const folder = folderWith(exportOf("A valid beginning."));
    const file = join(folder, "conversations.json");
    const door = assistantExportDoor("claude");
    await writeFile(file, `${JSON.stringify(exportOf("One")).slice(0, -1)},]`);
    expect(() => door.keep(folder, ctx)).toThrow();
    expect(await readdir(exportsDir("claude"))).toStrictEqual([]);
  });
});

const brokenBytesOf = (): Buffer => {
  const block = 65_536;
  const raw = JSON.stringify(exportOf("a?b"));
  const start = raw.indexOf("?");
  return Buffer.concat([
    Buffer.from(" ".repeat(block - start - 1) + raw.slice(0, start)),
    Buffer.from("e282", "hex"),
    Buffer.from(raw.slice(start + 1)),
  ]);
};

const numberedParts = async (): Promise<{
  folder: string;
  expected: string;
  first: string;
  object: string;
}> => {
  const block = 65_536;
  const folder = await mkdtemp(join(tmpdir(), "export-"));
  const [one, two] = exportOf("First message");
  const first = join(folder, "conversations-001.json");
  const object = " ".repeat(block) + JSON.stringify(one);
  await writeFile(first, object);
  await writeFile(
    join(folder, "conversations-002.json"),
    JSON.stringify([two])
  );
  const expected = JSON.stringify([one, two]);
  return { folder, expected, first, object };
};

describe("capture-export-compatibility", () => {
  const door = assistantExportDoor("claude");
  const keptPath = join(exportsDir("claude"), "conversations.json");
  it("joins a numbered object and array exactly like flatMap, and retries against the same copy", async () => {
    const { folder, expected, first, object } = await numberedParts();
    expect(door.isExport(folder)).toBe(true);
    expect(readAssistantExport(folder).hash).toBe(sha256Hex(expected));
    door.judgeable?.plan(folder).keep();
    door.judgeable?.plan(folder).keep();
    expect(await readFile(keptPath, "utf8")).toBe(expected);
    expect(await readFile(first, "utf8")).toBe(object);
    expect(await readdir(exportsDir("claude"))).toStrictEqual([
      "conversations.json",
    ]);
  });

  it("never publishes truncated or concatenated objects as one part", async () => {
    const folder = await mkdtemp(join(tmpdir(), "export-"));
    const first = JSON.stringify(exportOf("First")[0]);
    const file = join(folder, "conversations-001.json");
    await writeFile(file, first.slice(0, -1));
    expect(() => readAssistantExport(folder)).toThrow();
    await writeFile(file, first + first);
    expect(() => readAssistantExport(folder)).toThrow();
  });

  it("keeps the exact single-file bytes even with a broken character across blocks", async () => {
    const folder = await mkdtemp(join(tmpdir(), "export-"));
    const raw = brokenBytesOf();
    await writeFile(join(folder, "conversations.json"), raw);
    expect(readAssistantExport(folder).hash).toBe(sha256Hex(raw));
    door.judgeable?.plan(folder).keep();
    expect((await readFile(keptPath)).equals(raw)).toBe(true);
  });

  it("already-kept bytes remain readable through fetch without pausing the source", async () => {
    await mkdir(exportsDir("claude"), { recursive: true });
    const raw = brokenBytesOf();
    await writeFile(keptPath, raw);
    const [copy] = exportCopiesOf("claude");
    const parsed = z
      .array(
        z.object({
          chat_messages: z.array(z.object({ text: z.string() })),
        })
      )
      .parse(JSON.parse(raw.toString("utf8")));
    const expected = parsed[0]?.chat_messages[0]?.text ?? "";
    expect(expected).not.toBe("");
    expect(copy?.conversations[0]?.messages[0]?.text).toBe(expected);
    expect(door.paused?.({ data: OWNER_DATA_DIR })).toStrictEqual([]);
    expect(await readFetch("claude:imp1")).toContain(expected);
  });
});
