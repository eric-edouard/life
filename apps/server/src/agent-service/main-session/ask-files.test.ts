import type { Database } from "bun:sqlite";
import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as fs from "node:fs";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  askFilePathOf,
  sweepAskFiles,
} from "../../agent-service-reads/ask-files";
import { clock, DAY } from "../../core/clock";
import { digest } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { askFileRoutes } from "../../host/http/ask-files-routes";
import { admittedPort } from "../../host/http/auth";
import {
  DECISIONS,
  DECISIONS_VERSION,
  SubmittedRequestEvent,
} from "../../memory/owner-requests/submitted-request-events";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { token, verify } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { MainSessionAsk } from "../../wire/main-session-wire";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { seeding } from "../test-support/test-agent-service";
import { carriedOf } from "./main-session-fresh";
import { messageOf } from "./main-session-prompt";
import { blankDeletedThreadEntries } from "./thread-deletions";
import { openEntry } from "./thread-entries";

// Made-up photos and files throughout.

const app = admittedPort(askFileRoutes(), verify);
const FILE_ID = /^file_[0-9a-f]{64}$/;
let db: Database;
beforeEach(() => {
  setSettings({ desk: { defaultRuntime: "claude", runtimes: { claude: {} } } });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  db = openAgentServiceStore();
});
afterEach(() => {
  setSystemTime();
  db.close();
  rmSync(CORRECTIONS, { force: true });
  rmSync(DECISIONS, { force: true });
  setSettings({ desk: null });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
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
  expectWire("files", kept);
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
  // His deletion: the agent service blanks the entry and its file's name, the sweep removes the bytes at once.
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

const deleted = (ref: string) =>
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: new Date().toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: [ref],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);

test("a card's draft file is downloaded by its card and place, only as stamped when asked, and never once his deletion hides the card or its step", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "card-file-")), "quote.pdf");
  writeFileSync(path, "made-up quote");
  const card = "dec_00000000c0f1";
  appendJsonl(DECISIONS, SubmittedRequestEvent, [
    {
      asker: "t3-test",
      at: new Date().toISOString(),
      context: "",
      deadline: new Date(clock().getTime() + 86_400_000).toISOString(),
      draft: {
        channel: "gmail",
        files: [
          {
            mime: "application/pdf",
            name: "quote.pdf",
            path,
            sha256: digest("sha256", Buffer.from("made-up quote"), 64),
            size: 13,
          },
        ],
        from: "me@example.com",
        subject: "The quote",
        text: "Here it is.",
        to: "Test Ana",
      },
      id: card,
      kind: "asked",
      links: [],
      onSilence: null,
      options: [
        { id: "send", label: "Send" },
        { id: "no", label: "No" },
      ],
      question: "Send this?",
      schemaVersion: DECISIONS_VERSION,
      subject: "step:made-up",
      title: "Send the quote",
    },
  ]);
  const got = await download(`${card}/0`);
  expect(got.status).toBe(200);
  expect(await got.text()).toBe("made-up quote");
  expect(got.headers.get("content-type")).toBe("application/pdf");
  expect(got.headers.get("content-disposition")).toStartWith("attachment");
  expect(got.headers.get("cache-control")).toBe("no-store");
  const others = await Promise.all(
    [`${card}/1`, `${card}/x`, "dec_00000000c0f2/0"].map(download)
  );
  expect(others.map((r) => r.status)).toEqual([404, 404, 404]);
  expect(
    (
      await app.request(`/files/${card}/0`, {
        headers: { authorization: `Bearer ${await token({ agent: "Orbit" })}` },
      })
    ).status
  ).toBe(403);
  // Changed since the card was asked: no longer the file he was asked about.
  writeFileSync(path, "another quote");
  expect((await download(`${card}/0`)).status).toBe(404);
  writeFileSync(path, "made-up quote");
  deleted("step:made-up");
  expect((await download(`${card}/0`)).status).toBe(404);
  rmSync(CORRECTIONS);
  deleted(card);
  expect((await download(`${card}/0`)).status).toBe(404);
  rmSync(dirname(path), { recursive: true });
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
  seeding(db).run(
    "update thread_entry set answer = 'A beach at dusk.' where id = ?",
    [entry]
  );
  // The formatter sorts keys, so the line's order is checked as text.
  expect(carriedOf(db, entry + 1)).toContain(
    '{"answered":"A beach at dusk.","asked":"","files":"beach.jpg"}'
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
  setSystemTime(new Date(clock().getTime() + 2 * DAY));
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
  const withWords = messageOf(db, { files, words: "Which is better?" }).text;
  expect(withWords).toContain(
    'His words, through Ask Life: "Which is better?"'
  );
  expect(withWords).toContain(
    `1. "beach.jpg" (image/jpeg) at ${askFilePathOf(a)}; 2. "lease.pdf" (application/pdf) at ${askFilePathOf(b)}`
  );
  expect(messageOf(db, { files }).text).toContain("He sent files alone");
});

test("a sweep with nothing deleted, uploaded or due since its last reads no file; an entry blanked since still frees its bytes (#2307)", async () => {
  const { id } = (await (await upload("held", await his())).json()) as {
    id: string;
  };
  const entry = openEntry(db, { files: [photo(id)], words: "Look" });
  expect(sweepAskFiles(db)).toBe(0);
  const stat = spyOn(fs, "statSync");
  const read = spyOn(fs, "readdirSync");
  expect(sweepAskFiles(db)).toBe(0);
  expect(read).not.toHaveBeenCalled();
  expect(stat).toHaveBeenCalledTimes(1);
  stat.mockRestore();
  read.mockRestore();
  // Deleted a second after the upload: the file's mtime can sit a fraction of a millisecond past `new Date()`.
  seeding(db).run("update thread_entry set deleted_at = ? where id = ?", [
    new Date(fs.statSync(askFilePathOf(id)).mtimeMs + 1000).toISOString(),
    entry,
  ]);
  expect(sweepAskFiles(db)).toBe(1);
  expect(existsSync(askFilePathOf(id))).toBe(false);
});

test("the sweep's every-poll read of deleted entries uses its index, never a scan of his thread", () => {
  const plan = db
    .query<{ detail: string }, []>(
      "explain query plan select count(*) as n, max(deleted_at) as last from thread_entry where deleted_at is not null"
    )
    .all()
    .map((r) => r.detail)
    .join("\n");
  expect(plan).toContain("thread_entry_by_deleted");
});
