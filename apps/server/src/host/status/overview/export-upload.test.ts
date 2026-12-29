import { afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SetupRunner } from "../../platform/host-platform-contract";
import { exportUploads, runImport } from "./export-upload";

// How an import's end is told, and that no copy of an export outlives its use: left waiting, left by a stop, or refused
// for want of space. Its way through the page is in `overview-page.test.ts`.

const NOTE = "Life couldn’t read 3 conversations. Everything else is imported.";
const FOUND = {
  can: "import",
  file: "export.zip",
  known: 0,
  new: 2,
  source: "chatgpt",
  usage: "About $0.10",
};

const root = mkdtempSync(join(tmpdir(), "life-export-upload-"));
const dir = join(root, "uploads");
afterEach(() => rmSync(root, { force: true, recursive: true }));
const files = () => (existsSync(dir) ? readdirSync(dir) : []);
const upload = () =>
  new Request("http://127.0.0.1/", { body: "made up", method: "POST" });

const answering =
  (code: number, lines: string[], error?: string): SetupRunner =>
  (_args, _input, onLine) => {
    for (const line of lines) {
      onLine(line);
    }
    return Promise.resolve({ code, ...(error !== undefined && { error }) });
  };
const looks = answering(0, [JSON.stringify(FOUND)]);

test("an import that ends says what it could not read, from its last line alone", async () => {
  const end = (...lines: string[]) => runImport(answering(0, lines), ["x"]);
  expect(
    await end("reading", JSON.stringify({ failed: 0, note: NOTE }), "")
  ).toEqual({ note: NOTE });
  expect(await end(JSON.stringify({ failed: 0 }))).toEqual({});
  expect(await end(JSON.stringify({ note: NOTE }), "done")).toEqual({});
  expect(await end()).toEqual({});
});

test("only a refusal's own words are shown; any other failure has Life's", async () => {
  expect(
    await runImport(answering(2, [], "This is a Claude export."), ["x"])
  ).toEqual({ isRefused: true, why: "This is a Claude export." });
  const stopped = { why: "The import stopped before the end." };
  for (const code of [1, 137, -1]) {
    expect(
      await runImport(answering(code, [], "at line 3 of parse.ts"), ["x"])
    ).toEqual(stopped);
  }
});

test("an export left waiting goes, and can no longer be imported", async () => {
  const exports = exportUploads({ dir, run: looks, waitsMs: 60 });
  const { id = "" } = await exports.preview(upload(), "chatgpt");
  expect(id).not.toBe("");
  for (let i = 0; i < 80 && files().length > 0; i += 1) {
    await Bun.sleep(25);
  }
  expect(files()).toEqual([]);
  expect(await exports.start(id)).toEqual({
    isRefused: true,
    why: "Choose the file again.",
  });
});

test("what an earlier run left goes at the start", () => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "export-made-up.zip"), "made up");
  exportUploads({ dir, run: looks });
  expect(files()).toEqual([]);
});

test("too little space refuses an export before a byte of it is kept", async () => {
  const exports = exportUploads({ dir, run: looks });
  const full = spyOn(fs, "statfsSync").mockReturnValue({
    bavail: 1,
    bfree: 1,
    blocks: 1,
    bsize: 1,
    ffree: 1,
    files: 1,
    frsize: 1,
    type: 1,
  });
  try {
    expect(await exports.preview(upload(), "chatgpt")).toEqual({
      preview: {
        can: "not",
        refused: "This computer needs 2 GB more space to open this file.",
      },
    });
  } finally {
    full.mockRestore();
  }
  expect(files()).toEqual([]);
});
