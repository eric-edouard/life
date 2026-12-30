import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

import { z } from "zod";

import { releasePath, takeOwned } from "../../core/lock";
import { TEST_SHARES_COPY } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { ShapeReport } from "../../core/shape-report";
import * as historical from "../../memory/historical-collection";
import { LOCK } from "../../memory/store/memory-lock";
import { IMPORTED } from "../../memory/store/memory-paths";
import type { AskOnceOptions } from "../../models/contract/model-call";
import * as models from "../../models/llm";
import { exportsDir } from "../../sources/assistants/assistants-exports";
import { readAssistantRecords } from "../../sources/assistants/assistants-records";
import { refuseIfTooLarge } from "../../sources/assistants/assistants-unpack";
import { ImportPreview } from "../../wire/overview";
import { importCommand } from "../commands/import-command";
import * as spending from "../health/spending";
import {
  assistantImportNow,
  IMPORT_LOCK,
  IMPORTS_DIR,
  readUnfinishedImport,
  runningImport,
} from "../integrations/unfinished-imports";
import { appAnswer } from "../status/app-answer";
import {
  continueAssistantImport,
  importAssistantExport,
  importUsageOf,
  previewAssistantImport,
} from "./assistant-import";

// Made-up exports alone, in temporary folders. The model is a stand-in that counts its calls.

const UNREADABLE =
  "This isn’t an export Life can read. Choose the .zip you got by email.";

interface Part {
  data: string;
  mode?: number;
  name: string;
  /** The size the zip claims, when it lies. */
  states?: number;
}

/** A zip of `parts`, deflated, each with its Unix mode: enough of the format to write hostile ones too. */
function zipOf(parts: Part[]) {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  for (const { data, mode = 0o100600, name, states } of parts) {
    const raw = Buffer.from(data);
    const packed = deflateRawSync(raw);
    const path = Buffer.from(name);
    const sizes = Buffer.alloc(12);
    sizes.writeUInt32LE(crc32(raw), 0);
    sizes.writeUInt32LE(packed.length, 4);
    sizes.writeUInt32LE(states ?? raw.length, 8);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    sizes.copy(local, 14);
    local.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(0x0314, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    sizes.copy(entry, 16);
    entry.writeUInt16LE(path.length, 28);
    entry.writeUInt32LE(mode * 0x10000, 38);
    entry.writeUInt32LE(at, 42);
    locals.push(local, path, packed);
    central.push(entry, path);
    at += local.length + path.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, directory, end]);
}

let temp = "";
const zipAt = (name: string, bytes: Uint8Array) => {
  const path = join(temp, name);
  writeFileSync(path, bytes);
  return path;
};
const claudeChats = (count: number, prefix = "c") =>
  Array.from({ length: count }, (_, i) => ({
    chat_messages: [
      {
        created_at: "2026-03-02T09:15:00.000Z",
        sender: "human",
        text: `My made-up friend ${prefix} planted orchard number ${i}.`,
        uuid: `${prefix}${i}-m`,
      },
    ],
    name: `Orchard ${i}`,
    uuid: `${prefix}${i}`,
  }));
const chatgptChat = {
  conversation_id: "g1",
  create_time: 1_772_442_900,
  current_node: "n1",
  mapping: {
    n1: {
      message: {
        author: { role: "user" },
        content: { content_type: "text", parts: ["Bo moves to Lyon."] },
        create_time: 1_772_442_900,
        id: "g1-m1",
      },
    },
  },
  title: "Bo",
};
const claudeZip = (name: string, chats: unknown = claudeChats(3)) =>
  zipAt(
    name,
    zipOf([
      { data: "{}", name: "users.json" },
      { data: JSON.stringify(chats), name: "conversations.json" },
    ])
  );

const Judged = z.object({
  conversations: z.array(z.object({ id: z.string() })),
});
const answer = (opts: { input: unknown }) => ({
  conversations: Judged.parse(opts.input).conversations.map(({ id }) => ({
    id,
    keep: true,
    why: "About a made-up friend.",
  })),
});
const textCalls: { askOnce: (opts: AskOnceOptions) => Promise<unknown> } =
  models;
const ask = spyOn(textCalls, "askOnce");
const guard = spyOn(spending, "spendGuard");
const askedIds = () =>
  ask.mock.calls.flatMap(([opts]) =>
    answer(opts).conversations.map((c) => c.id)
  );

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "import-"));
  ask.mockReset();
  ask.mockImplementation((opts) => Promise.resolve(answer(opts)));
  guard.mockReset();
  guard.mockResolvedValue(undefined);
  setSettings({ backfillEngine: "claude" });
});
afterEach(() => {
  for (const dir of [
    temp,
    IMPORTS_DIR,
    exportsDir("claude"),
    exportsDir("chatgpt"),
    IMPORTED,
  ]) {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("a new export is previewed, imported, and a repeated one brings nothing", async () => {
  const path = claudeZip("claude-export.zip");
  const first = ImportPreview.parse(await previewAssistantImport(path));
  expect(first).toEqual({
    can: "import",
    file: "claude-export.zip",
    known: 0,
    new: 3,
    source: "claude",
    usage: "Included in your Claude plan",
  });
  // A preview keeps nothing and calls no model.
  expect(existsSync(exportsDir("claude"))).toBe(false);
  expect(readdirSync(IMPORTS_DIR)).toEqual([]);
  expect(ask).not.toHaveBeenCalled();

  expect(await importAssistantExport(path, "claude")).toMatchObject({
    asked: 3,
    isOver: true,
  });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(assistantImportNow("claude")).toBeNull();
  expect(readdirSync(IMPORTS_DIR)).toEqual([]);

  expect(await previewAssistantImport(path)).toMatchObject({
    known: 3,
    new: 0,
    usage: "Nothing",
  });
  await importAssistantExport(path);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(readdirSync(exportsDir("claude"))).toHaveLength(1);
});

test("a folder, a zip of that folder and numbered files are read alike", async () => {
  const folder = join(temp, "unzipped");
  mkdirSync(folder);
  const [a, b] = claudeChats(2);
  writeFileSync(join(folder, "conversations-000.json"), JSON.stringify([a]));
  writeFileSync(join(folder, "conversations-001.json"), JSON.stringify([b]));
  const zipped = zipAt(
    "again.zip",
    zipOf([
      { data: JSON.stringify([a]), name: "export/conversations-000.json" },
      { data: JSON.stringify([b]), name: "export/conversations-001.json" },
      { data: "junk", name: "__MACOSX/export/deep/conversations.json" },
    ])
  );
  for (const path of [folder, zipped]) {
    expect(await previewAssistantImport(path, "claude")).toMatchObject({
      can: "import",
      new: 2,
    });
  }
});

test("the other assistant's export is refused by name, in the preview and in the import", async () => {
  const path = claudeZip("claude-export.zip");
  const refused = "This file is a Claude export. Add it to Claude instead.";
  expect(await previewAssistantImport(path, "chatgpt")).toEqual({
    can: "not",
    refused,
  });
  await expect(importAssistantExport(path, "chatgpt")).rejects.toThrow(refused);
  const chatgpt = zipAt(
    "chatgpt.zip",
    zipOf([{ data: JSON.stringify([chatgptChat]), name: "conversations.json" }])
  );
  expect(await previewAssistantImport(chatgpt, "claude")).toMatchObject({
    refused: "This file is a ChatGPT export. Add it to ChatGPT instead.",
  });
  expect(readdirSync(IMPORTS_DIR)).toEqual([]);
});

test("an unreadable, half or hostile zip is refused and leaves nothing, inside or outside Life's folder", async () => {
  const good = JSON.stringify(claudeChats(3));
  const conversations = { data: good, name: "conversations.json" };
  const whole = zipOf([conversations]);
  const corrupt = Buffer.from(whole);
  corrupt.fill(0xff, 60, 90);
  const cases: Record<string, Uint8Array> = {
    absolute: zipOf([conversations, { data: "x", name: "/tmp/escaped.txt" }]),
    corrupt,
    empty: new Uint8Array(),
    escape: zipOf([
      conversations,
      { data: good, name: "../escaped/conversations.json" },
    ]),
    half: whole.subarray(0, whole.length / 2),
    halfJson: zipOf([{ ...conversations, data: good.slice(0, -40) }]),
    lies: zipOf([{ ...conversations, states: 10 }]),
    link: zipOf([
      { data: "/etc/hosts", mode: 0o120777, name: "conversations.json" },
    ]),
    noExport: zipOf([{ data: "hello", name: "readme.txt" }]),
    notZip: Buffer.from("hello"),
    twice: zipOf([conversations, conversations]),
  };
  for (const [name, bytes] of Object.entries(cases)) {
    const path = zipAt(`${name}.zip`, bytes);
    expect([name, await previewAssistantImport(path, "claude")]).toEqual([
      name,
      { can: "not", refused: UNREADABLE },
    ]);
    await expect(importAssistantExport(path, "claude")).rejects.toThrow(
      UNREADABLE
    );
  }
  expect(readdirSync(IMPORTS_DIR)).toEqual([]);
  expect(existsSync(join(IMPORTS_DIR, "..", "escaped"))).toBe(false);
  expect(existsSync("/tmp/escaped.txt")).toBe(false);
  expect(existsSync(exportsDir("claude"))).toBe(false);
  expect(ask).not.toHaveBeenCalled();
});

test("a zip bomb is refused from the size it states, a full disk with what is missing", async () => {
  const bomb = zipAt(
    "bomb.zip",
    zipOf(
      [0, 1, 2].map((i) => ({
        data: "[]",
        name: `conversations-00${i}.json`,
        states: 0xff_ff_ff_fe,
      }))
    )
  );
  expect(await previewAssistantImport(bomb)).toEqual({
    can: "not",
    refused: "This file is too large to be an export.",
  });
  expect(() => refuseIfTooLarge(2e9, 1e9)).toThrow(
    "This computer needs 3 GB more space to open this file."
  );
  expect(() => refuseIfTooLarge(2e9, 1e11)).not.toThrow();
});

test("a folder whose conversations are a link is refused", async () => {
  const folder = join(temp, "linked");
  mkdirSync(folder);
  const real = join(temp, "elsewhere.json");
  writeFileSync(real, JSON.stringify(claudeChats(1)));
  symlinkSync(real, join(folder, "conversations.json"));
  expect(await previewAssistantImport(folder)).toEqual({
    can: "not",
    refused: UNREADABLE,
  });
});

test("an import that meets a held memory lock waits, then runs; an update waits for it", async () => {
  expect(appAnswer().importRunning).toBe(false);
  const night = takeOwned(LOCK, "watcher");
  const importing = importAssistantExport(claudeZip("a.zip"), "claude");
  while (!assistantImportNow("claude")) {
    await Bun.sleep(5);
  }
  await Bun.sleep(50);
  expect(ask).not.toHaveBeenCalled();
  expect(assistantImportNow("claude")).toEqual({
    done: 0,
    state: "running",
    total: 3,
  });
  expect(appAnswer().importRunning).toBe(true);
  releasePath(LOCK, night ?? undefined);
  expect(await importing).toMatchObject({ asked: 3, isOver: true });
  expect(appAnswer().importRunning).toBe(false);
});

test("a second import is refused in words while one runs, and the first goes on", async () => {
  const night = takeOwned(LOCK, "watcher");
  const path = claudeZip("a.zip");
  const importing = importAssistantExport(path, "claude");
  while (!assistantImportNow("claude")) {
    await Bun.sleep(5);
  }
  const refused =
    "Life is already importing Claude. Try again when it is done.";
  await expect(importAssistantExport(path, "claude")).rejects.toThrow(refused);
  await expect(continueAssistantImport("chatgpt")).rejects.toThrow(refused);
  // Looking at another file meanwhile is fine, and leaves the running import's folder alone.
  expect(await previewAssistantImport(path)).toMatchObject({ new: 3 });
  releasePath(LOCK, night ?? undefined);
  expect(await importing).toMatchObject({ isOver: true });
});

test("an empty quota pauses it; Continue judges only what is left", async () => {
  const path = claudeZip("a.zip", claudeChats(21));
  // The start and the first call pass; the second is refused.
  guard
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("quota used"));
  await expect(importAssistantExport(path, "claude")).rejects.toThrow(
    "quota used"
  );
  expect(runningImport()).toBeNull();
  expect(assistantImportNow("claude")).toEqual({
    done: 10,
    state: "paused",
    total: 21,
  });
  // The file he chose may be gone by then.
  rmSync(path);
  expect(await continueAssistantImport("claude")).toMatchObject({
    asked: 11,
    isOver: true,
  });
  expect(askedIds()).toHaveLength(21);
  expect(new Set(askedIds()).size).toBe(21);
  expect(assistantImportNow("claude")).toBeNull();
  expect(readdirSync(IMPORTS_DIR)).toEqual([]);
  await expect(continueAssistantImport("claude")).rejects.toThrow(
    "No Claude import is waiting to continue."
  );
});

const unanswered = new Set<string>();
/** The stand-in model leaves out the conversations in `unanswered`. */
const answerAllBut = (...ids: string[]) => {
  unanswered.clear();
  for (const id of ids) {
    unanswered.add(id);
  }
  ask.mockImplementation((opts) =>
    Promise.resolve({
      conversations: answer(opts).conversations.filter(
        ({ id }) => !unanswered.has(id)
      ),
    })
  );
};
const copies = () => readdirSync(exportsDir("claude")).length;

// Regression case: import-ends-on-unanswered.
test("a conversation the model never answers for ends the import at the next Continue, said in words; a newer file imports", async () => {
  const chats = claudeChats(3);
  const [silent = ""] = chats.map((c) => c.uuid);
  answerAllBut(silent);
  expect(
    await importAssistantExport(claudeZip("a.zip", chats), "claude")
  ).toMatchObject({ isOver: false, unjudged: 1 });
  expect(assistantImportNow("claude")).toEqual({
    done: 2,
    state: "paused",
    total: 3,
  });
  expect(await continueAssistantImport("claude")).toMatchObject({
    asked: 1,
    isOver: true,
    note: "Life couldn’t read 1 conversation. Everything else is imported.",
  });
  expect(ask).toHaveBeenCalledTimes(2);
  expect(readdirSync(IMPORTS_DIR)).toEqual([]);
  answerAllBut();
  expect(
    await importAssistantExport(claudeZip("b.zip", claudeChats(4)), "claude")
  ).toMatchObject({ asked: 2, isOver: true });
});

test("offline, Continue leaves it paused however often he presses it, and works once back online", async () => {
  ask.mockImplementation(() => Promise.reject(new Error("no connection")));
  expect(
    await importAssistantExport(claudeZip("a.zip"), "claude")
  ).toMatchObject({ isOver: false });
  const paused = { done: 0, state: "paused", total: 3 } as const;
  const stopped = { isOver: false, note: undefined };
  expect(await continueAssistantImport("claude")).toMatchObject(stopped);
  expect(assistantImportNow("claude")).toEqual(paused);
  expect(await continueAssistantImport("claude")).toMatchObject(stopped);
  expect(assistantImportNow("claude")).toEqual(paused);
  answerAllBut();
  expect(await continueAssistantImport("claude")).toMatchObject({
    asked: 3,
    isOver: true,
  });
  expect(assistantImportNow("claude")).toBeNull();
});

// Regression case: import-replaced-days-collected.
test("the days a replaced import judged and never collected are collected by the one that takes its place", async () => {
  const on = (at: string, prefix: string) =>
    claudeChats(1, prefix).map((c) => ({
      ...c,
      chat_messages: c.chat_messages.map((m) => ({ ...m, created_at: at })),
    }));
  const old = on("2026-01-05T09:15:00.000Z", "old");
  const recent = on("2026-03-02T09:15:00.000Z", "recent");
  const collect = spyOn(historical, "collectHistorical");
  try {
    // The old conversation is judged, the recent one is not: it pauses, with nothing collected.
    answerAllBut("recent0");
    expect(
      await importAssistantExport(
        claudeZip("a.zip", [...old, ...recent]),
        "claude"
      )
    ).toMatchObject({ isOver: false, unjudged: 1 });
    expect(collect).not.toHaveBeenCalled();
    answerAllBut();
    const newer = on("2026-03-04T09:15:00.000Z", "newer");
    expect(
      await importAssistantExport(
        claudeZip("b.zip", [...old, ...recent, ...newer]),
        "claude"
      )
    ).toMatchObject({
      asked: 2,
      isOver: true,
      units: { from: "2026-03-02", to: "2026-03-04" },
    });
    expect(collect.mock.calls).toEqual([
      [{ from: "2026-01-04", to: "2026-03-05" }],
    ]);
  } finally {
    collect.mockRestore();
  }
}, 30_000);

test("a newer file takes the place of a paused import, whose copy is kept first when it stopped before that", async () => {
  // Its quota ran out before anything was kept.
  guard.mockRejectedValueOnce(new Error("quota used"));
  await expect(
    importAssistantExport(claudeZip("a.zip", claudeChats(2, "old")), "claude")
  ).rejects.toThrow("quota used");
  expect(existsSync(exportsDir("claude"))).toBe(false);
  // A file Life can't read replaces nothing.
  await expect(
    importAssistantExport(zipAt("bad.zip", Buffer.from("hello")), "claude")
  ).rejects.toThrow(UNREADABLE);
  expect(assistantImportNow("claude")?.state).toBe("paused");
  expect(
    await importAssistantExport(
      claudeZip("b.zip", claudeChats(3, "new")),
      "claude"
    )
  ).toMatchObject({ asked: 5, isOver: true });
  expect(copies()).toBe(2);
  expect(readdirSync(IMPORTS_DIR)).toEqual([]);
});

test("a paused import whose unpacked export can't be read any more says so, and a newer file takes its place", async () => {
  guard
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("quota used"));
  await expect(
    importAssistantExport(claudeZip("a.zip"), "claude")
  ).rejects.toThrow("quota used");
  const folder = readUnfinishedImport("claude")?.folder ?? "";
  writeFileSync(join(IMPORTS_DIR, folder, "conversations.json"), "{}");
  await expect(continueAssistantImport("claude")).rejects.toThrow(
    "Life can’t read this export any more. Add the file again."
  );
  expect(
    await importAssistantExport(claudeZip("b.zip", claudeChats(4)), "claude")
  ).toMatchObject({ isOver: true });
  expect(readdirSync(IMPORTS_DIR)).toEqual([]);
});

test("a small zip that would fill the memory is refused, as is a conversation that never closes", async () => {
  const tight = zipOf([
    { data: "[]", name: "conversations.json", states: 0x20_00_00_00 },
  ]);
  expect(await previewAssistantImport(zipAt("tight.zip", tight))).toEqual({
    can: "not",
    refused: "This file is too large to be an export.",
  });
  const open = join(temp, "conversations.json");
  writeFileSync(open, `[{"name":"${"x".repeat(200_000)}`);
  expect(() => [...readAssistantRecords(open, undefined, 100_000)]).toThrow(
    ShapeReport
  );
  writeFileSync(open, `[{"name":"${"x".repeat(200_000)}"}]`);
  expect([...readAssistantRecords(open, undefined, 300_000)]).toHaveLength(1);
});

test("killed while it judges, it is paused, and Continue judges only the rest", async () => {
  const path = claudeZip("a.zip", claudeChats(21, "k"));
  const child = Bun.spawn(
    [
      process.execPath,
      "test",
      `./${join("apps", "server", "src", "test-data", "import-stopped-process.ts")}`,
    ],
    {
      cwd: join(import.meta.dir, "..", "..", "..", "..", ".."),
      env: { ...process.env, TEST_EXPORT: path, [TEST_SHARES_COPY]: "1" },
      stderr: "ignore",
      stdout: "ignore",
    }
  );
  while ((assistantImportNow("claude")?.done ?? 0) < 10) {
    expect(child.exitCode).toBeNull();
    await Bun.sleep(20);
  }
  expect(assistantImportNow("claude")?.state).toBe("running");
  child.kill("SIGKILL");
  await child.exited;
  expect(assistantImportNow("claude")).toEqual({
    done: 10,
    state: "paused",
    total: 21,
  });
  expect(appAnswer().importRunning).toBe(false);
  expect(await continueAssistantImport("claude")).toMatchObject({
    asked: 11,
    isOver: true,
  });
  // The 11 left, in two calls: none of the 10 the killed process judged.
  expect(ask).toHaveBeenCalledTimes(2);
  expect(askedIds()).toHaveLength(11);
  expect(readdirSync(IMPORTS_DIR)).toEqual([]);
}, 60_000);

test("leftover folders go, and nothing the imports didn't unpack", async () => {
  const left = join(IMPORTS_DIR, "unpacked-0123456789ab");
  const used = join(IMPORTS_DIR, "unpacked-ba9876543210");
  const other = join(IMPORTS_DIR, "unpacked-by-hand");
  for (const dir of [left, used, other]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "conversations.json"), "[]");
  }
  writeFileSync(`${left}.lock`, "999999999\n\nx");
  takeOwned(`${used}.lock`);
  writeFileSync(join(IMPORTS_DIR, "notes.txt"), "his");
  await importAssistantExport(claudeZip("a.zip"), "claude");
  expect(readdirSync(IMPORTS_DIR).sort()).toEqual([
    "notes.txt",
    "unpacked-ba9876543210",
    "unpacked-ba9876543210.lock",
    "unpacked-by-hand",
  ]);
});

test("the usage is the engine's own price, his plan, or unknown", () => {
  const counts = { calls: 100, due: 1000, gistChars: 3_000_000 };
  const flash = models.llmFor("fast", "openrouter");
  expect(importUsageOf(counts, flash)).toMatch(/^About \$\d+\.\d\d$/);
  expect(importUsageOf({ calls: 1, due: 1, gistChars: 30 }, flash)).toBe(
    "Less than $0.01"
  );
  expect(
    importUsageOf(counts, {
      ...flash,
      model: "openrouter:other/model@host=low",
    })
  ).toBe("Unknown");
  expect(
    importUsageOf(counts, { engine: "example-plugin", model: "example/model" })
  ).toBe("Unknown");
  expect(importUsageOf(counts, models.llmFor("fast", "codex"))).toBe(
    "Included in your ChatGPT plan"
  );
});

test("`life import`: the preview is one line of JSON, refusals are words with exit 2, a stop is exit 1", async () => {
  const out = spyOn(process.stdout, "write").mockReturnValue(true);
  const err = spyOn(process.stderr, "write").mockReturnValue(true);
  const said = () =>
    ImportPreview.parse(JSON.parse(String(out.mock.lastCall?.[0])));
  try {
    const path = claudeZip("a.zip");
    expect(await importCommand(path, { dry: true, source: "claude" })).toBe(0);
    expect(said()).toMatchObject({ can: "import", new: 3 });
    expect(await importCommand(path, { dry: true, source: "chatgpt" })).toBe(0);
    expect(said().can).toBe("not");
    expect(await importCommand(path, { source: "chatgpt" })).toBe(2);
    expect(err.mock.lastCall?.[0]).toBe(
      "This file is a Claude export. Add it to Claude instead.\n"
    );
    guard.mockRejectedValueOnce(new Error("quota used"));
    expect(await importCommand(path, {})).toBe(1);
    expect(err.mock.calls.map(([words]) => words)).toContain("quota used\n");
    expect(await importCommand(undefined, { continue: "claude" })).toBe(0);
    for (const [bad, opts] of [
      [undefined, {}],
      [path, { continue: "claude" }],
      [path, { source: "gemini" }],
    ] as const) {
      expect(await importCommand(bad, opts)).toBe(2);
    }
    expect(existsSync(IMPORT_LOCK)).toBe(false);
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
});
