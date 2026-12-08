import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, rmSync, utimesSync } from "node:fs";
import { dirname } from "node:path";
import { appendJsonl } from "../../core/files";
import { DESK_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { askFilePathOf, sweepAskFiles } from "../../desk-store/ask-files";
import { askFileRoutes } from "../../host/http/ask-files-routes";
import { CORRECTIONS } from "../../memory/memory-files";
import { MainSessionAsk } from "../../records/main-session-wire";
import { Correction } from "../../records/observation";
import { token, verify } from "../../test-data/connector/mcp-test-harness";
import { openDesk } from "../store/desk-store";
import { carriedOf } from "./main-session-fresh";
import { messageOf } from "./main-session-prompt";
import { blankDeletedThreadEntries } from "./thread-deletions";
import { openEntry } from "./thread-entries";

// Made-up photos and files throughout.

const app = askFileRoutes(verify);
const FILE_ID = /^file_[0-9a-f]{64}$/;
let db: Database;
beforeEach(() => {
  setSettings({ desk: { defaultRuntime: "claude", runtimes: { claude: {} } } });
  rmSync(dirname(DESK_STORE), { force: true, recursive: true });
  db = openDesk();
});
afterEach(() => {
  db.close();
  rmSync(CORRECTIONS, { force: true });
  setSettings({ desk: null });
  rmSync(dirname(DESK_STORE), { force: true, recursive: true });
});

const his = async () => `Bearer ${await token({ agent: undefined })}`;
const upload = async (body: string, bearer?: string) =>
  await app.request("/files", {
    body,
    headers: bearer ? { authorization: bearer } : {},
    method: "POST",
  });
const download = async (id: string) =>
  await app.request(`/files/${id}`, {
    headers: { authorization: await his() },
  });
const photo = (id: string) => ({
  id,
  name: "beach.jpg",
  type: "image/jpeg",
});

test("his app uploads a file once by its bytes; an agent's token or none is refused", async () => {
  const first = await upload("made-up photo bytes", await his());
  expect(first.status).toBe(200);
  const kept = (await first.json()) as { id: string; size: number };
  expect(kept.id).toMatch(FILE_ID);
  expect(kept.size).toBe(19);
  expect(existsSync(askFilePathOf(kept.id))).toBe(true);
  expect(
    await (await upload("made-up photo bytes", await his())).json()
  ).toEqual(kept);
  expect(
    (await upload("x", `Bearer ${await token({ agent: "Orbit" })}`)).status
  ).toBe(403);
  expect((await upload("x")).status).toBe(401);
  expect((await upload("", await his())).status).toBe(400);
});

test("a file is downloaded only while an entry of his thread shows it; a deletion naming the entry hides it at once, and the sweep then removes it", async () => {
  const { id } = (await (await upload("made-up pdf", await his())).json()) as {
    id: string;
  };
  // Uploaded, asked with no ask yet: nothing serves it.
  expect((await download(id)).status).toBe(404);
  const entry = openEntry(db, {
    files: [{ id, name: "lease.pdf", type: "application/pdf" }],
    words: "What does this say?",
  });
  const got = await download(id);
  expect(got.status).toBe(200);
  expect(await got.text()).toBe("made-up pdf");
  expect(got.headers.get("content-type")).toBe("application/pdf");
  expect(got.headers.get("content-disposition")).toStartWith("attachment");
  // His deletion: the desk blanks the entry and its file's name, the sweep removes the bytes at once.
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: new Date().toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: [`thread:${entry}`],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  expect((await download(id)).status).toBe(404);
  blankDeletedThreadEntries(db);
  expect(
    db.query("select name from thread_entry_file where entry_id = ?").get(entry)
  ).toEqual({ name: "" });
  expect(sweepAskFiles(db)).toBe(1);
  expect(existsSync(askFilePathOf(id))).toBe(false);
  // Attached again after the deletion: kept for the ask he is writing.
  await upload("made-up pdf", await his());
  expect(sweepAskFiles(db)).toBe(0);
  expect(existsSync(askFilePathOf(id))).toBe(true);
});

test("two uploads of the same bytes at once both keep the file", async () => {
  const bearer = await his();
  const both = await Promise.all([
    upload("same made-up photo", bearer),
    upload("same made-up photo", bearer),
  ]);
  expect(both.map((r) => r.status)).toEqual([200, 200]);
  const kept = (await both[0]?.json()) as { id: string };
  expect(existsSync(askFilePathOf(kept.id))).toBe(true);
});

test("a fresh session carries his last exchanges, one of files alone with its files' names", () => {
  const id = `file_${"c".repeat(64)}`;
  const entry = openEntry(db, { files: [photo(id)] });
  db.run("update thread_entry set answer = 'A beach at dusk.' where id = ?", [
    entry,
  ]);
  // The formatter sorts keys, so the line's order is checked as text.
  expect(carriedOf(db, entry + 1)).toContain(
    '{"he":"","files":"beach.jpg","you":"A beach at dusk."}'
  );
});

test("bytes no ask holds go a day after their upload; a held file stays", async () => {
  const held = (await (await upload("held", await his())).json()) as {
    id: string;
  };
  const loose = (await (await upload("loose", await his())).json()) as {
    id: string;
  };
  openEntry(db, { files: [photo(held.id)], words: "Look" });
  expect(sweepAskFiles(db)).toBe(0);
  const old = new Date(Date.now() - 2 * 24 * 3600 * 1000);
  for (const f of [held, loose]) {
    utimesSync(askFilePathOf(f.id), old, old);
  }
  expect(sweepAskFiles(db)).toBe(1);
  expect(existsSync(askFilePathOf(held.id))).toBe(true);
  expect(existsSync(askFilePathOf(loose.id))).toBe(false);
});

test("an ask may be files alone; never files with a Stop or into a matter", () => {
  const id = `file_${"a".repeat(64)}`;
  expect(MainSessionAsk.safeParse({ files: [photo(id)] }).success).toBe(true);
  expect(
    MainSessionAsk.safeParse({ files: [photo(id)], stop: true }).success
  ).toBe(false);
  expect(
    MainSessionAsk.safeParse({
      files: [photo(id)],
      matter: "mat_0123456789ab",
      words: "Same",
    }).success
  ).toBe(false);
  expect(
    MainSessionAsk.safeParse({ files: [{ ...photo(id), id: "../x" }] }).success
  ).toBe(false);
});

test("the answering agent gets each file's path, in his order, and his words alone are his", () => {
  const a = `file_${"a".repeat(64)}`;
  const b = `file_${"b".repeat(64)}`;
  const files = [
    photo(a),
    { id: b, name: "lease.pdf", type: "application/pdf" },
  ];
  const withWords = messageOf(db, { files, words: "Which is better?" });
  expect(withWords).toContain(
    'His words, through Ask Life: "Which is better?"'
  );
  expect(withWords).toContain(
    `1. "beach.jpg" (image/jpeg) at ${askFilePathOf(a)}; 2. "lease.pdf" (application/pdf) at ${askFilePathOf(b)}`
  );
  expect(messageOf(db, { files })).toContain("He sent files alone");
});
