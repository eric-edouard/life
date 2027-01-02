import type { Database } from "bun:sqlite";
import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import * as fs from "node:fs";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import {
  ASK_FILES_DIR,
  askFilePathOf,
} from "../../agent-service-reads/ask-files";
import { clock, DAY } from "../../core/clock";
import { digest } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { askFileRoutes } from "../../host/http/ask-files-routes";
import { admittedPort } from "../../host/http/auth";
import { storeAskFile } from "../../host/owner-requests/ask-file-writes";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
} from "../../memory/owner-requests/submitted-request-events";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { token, verify } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { MainSessionAsk } from "../../wire/main-session-wire";
import {
  openAgentServiceStore,
  recordKeptFileOwner,
} from "../store/agent-service-writes";
import { sweepAskFiles } from "../store/ask-file-sweep";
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
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  db = openAgentServiceStore();
});
afterEach(() => {
  setSystemTime();
  db.close();
  rmSync(CORRECTIONS, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
  setSettings({ agentService: null });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
});

const his = async () => `Bearer ${await token({ agent: undefined })}`;
const upload = async (body: string, bearer?: string) =>
  await app.request("/files", {
    body,
    headers:
      typeof bearer === "string" && bearer !== ""
        ? { authorization: bearer }
        : {},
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

const KeptFile = z.object({ id: z.string(), size: z.number() });
const FileId = z.object({ id: z.string() });

test("his app uploads a file once by its bytes; an agent's token or none is refused", async () => {
  const first = await upload("made-up photo bytes", await his());
  expect(first.status).toBe(200);
  const kept = KeptFile.parse(await first.json());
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

const parts = () =>
  existsSync(ASK_FILES_DIR)
    ? fs.readdirSync(ASK_FILES_DIR).filter((name) => name.endsWith(".part"))
    : [];
/** A body given in pieces, `gapMs` apart; `ends` false: it then stays silent. */
const bodyOf = (pieces: string[], { ends = true, gapMs = 0 } = {}) =>
  new ReadableStream<Uint8Array>({
    async pull(controller) {
      const piece = pieces.shift();
      if (piece !== undefined) {
        await Bun.sleep(gapMs);
        controller.enqueue(new TextEncoder().encode(piece));
      } else if (ends) {
        controller.close();
      } else {
        await Promise.withResolvers<never>().promise;
      }
    },
  });

test("an upload cut, short, empty, stalled or over a full disk is refused and leaves no part; a slow one lands", async () => {
  expect(await storeAskFile(bodyOf(["made", "up"]), { length: 9 })).toEqual({
    refused: "cut",
  });
  const lost = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.error(new Error("the phone went away"));
    },
  });
  expect(await storeAskFile(lost)).toEqual({ refused: "cut" });
  expect(await storeAskFile(null)).toEqual({ refused: "empty" });
  expect(await storeAskFile(bodyOf([]))).toEqual({ refused: "empty" });
  expect(
    await storeAskFile(bodyOf(["made-up"], { ends: false }), { idleMs: 30 })
  ).toEqual({ refused: "stalled" });
  // Longer in all than its idle limit, never silent for as long.
  expect(
    await storeAskFile(bodyOf(["s", "l", "o", "w", "l", "y"], { gapMs: 100 }), {
      idleMs: 500,
      length: 6,
    })
  ).toMatchObject({ size: 6 });
  const full = spyOn(fsPromises, "open").mockRejectedValue(
    Object.assign(new Error("no space left"), { code: "ENOSPC" })
  );
  const refused = await upload("made-up film", await his());
  full.mockRestore();
  expect([refused.status, await refused.text()]).toEqual([
    507,
    "The Mac’s disk is full.",
  ]);
  expect(parts()).toEqual([]);
});

test("a disk that fills up mid-file leaves no part", async () => {
  const realOpen = fsPromises.open;
  const filling = spyOn(fsPromises, "open").mockImplementation(
    async (...args) => {
      const file = await realOpen(...args);
      spyOn(file, "write").mockRejectedValue(
        Object.assign(new Error("no space left"), { code: "ENOSPC" })
      );
      return file;
    }
  );
  expect(await storeAskFile(bodyOf(["made-up"]))).toEqual({
    refused: "disk full",
  });
  filling.mockRestore();
  expect(parts()).toEqual([]);
});

test("the sweep skips a part that goes while it looks, and takes a torn one a day later", async () => {
  await upload("held", await his());
  const gone = join(ASK_FILES_DIR, "gone.part");
  const torn = join(ASK_FILES_DIR, "torn.part");
  writeFileSync(torn, "made-up");
  // Listed, and gone when it is looked at.
  symlinkSync(join(ASK_FILES_DIR, "nowhere"), gone);
  expect(sweepAskFiles(db)).toBe(0);
  setSystemTime(new Date(clock().getTime() + 2 * DAY));
  expect(sweepAskFiles(db)).toBe(2);
  expect(existsSync(torn)).toBe(false);
});

test("a file is downloaded only while an entry of his thread shows it; a deletion naming the entry hides it at once, and the sweep then removes it", async () => {
  const { id } = FileId.parse(
    await (await upload("made-up pdf", await his())).json()
  );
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
      said: "delete that file",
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
      said: "delete that file",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);

test("a card's draft file is downloaded by its card and place, only as stamped when asked, and never once his deletion hides the card or its step", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "card-file-")), "quote.pdf");
  writeFileSync(path, "made-up quote");
  const card = "dec_00000000c0f1";
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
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
      schemaVersion: OWNER_REQUESTS_VERSION,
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

test.if(Boolean(Bun.which("ffmpeg")))(
  "a draft's tile asks form=thumb: a video gets its poster frame, a photo its bytes, anything else nothing; none is kept",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "card-thumb-"));
    const fileOf = (name: string, mime: string) => {
      const bytes = Buffer.from(fs.readFileSync(join(folder, name)));
      return {
        mime,
        name,
        path: join(folder, name),
        sha256: digest("sha256", bytes, 64),
        size: bytes.length,
      };
    };
    await Bun.$`ffmpeg -loglevel error -y -f lavfi -i color=c=green:s=640x360:d=1 -pix_fmt yuv420p ${join(folder, "clip.mov")}`.quiet();
    writeFileSync(join(folder, "beach.jpg"), "made-up photo");
    writeFileSync(join(folder, "quote.pdf"), "made-up quote");
    const card = "dec_00000000c0f3";
    appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
      {
        asker: "t3-test",
        at: new Date().toISOString(),
        context: "",
        deadline: new Date(clock().getTime() + 86_400_000).toISOString(),
        draft: {
          channel: "gmail",
          files: [
            fileOf("clip.mov", "video/quicktime"),
            fileOf("beach.jpg", "image/jpeg"),
            fileOf("quote.pdf", "application/pdf"),
          ],
          from: "me@example.com",
          subject: "The trip",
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
        schemaVersion: OWNER_REQUESTS_VERSION,
        subject: "step:made-up-trip",
        title: "Send the trip",
      },
    ]);
    const made = spyOn(fs, "mkdtempSync");
    const poster = await download(`${card}/0?form=thumb`);
    expect(poster.status).toBe(200);
    expect(poster.headers.get("content-type")).toBe("image/jpeg");
    expect(poster.headers.get("cache-control")).toBe("no-store");
    expect([
      ...new Uint8Array(await poster.arrayBuffer()).subarray(0, 2),
    ]).toEqual([0xff, 0xd8]);
    // Its frame was made in a folder of its own, gone once served.
    const kept = String(made.mock.results[0]?.value);
    made.mockRestore();
    expect(kept).toContain("life-poster-");
    expect(existsSync(kept)).toBe(false);
    // Without the form the video comes whole, as before.
    expect((await download(`${card}/0`)).headers.get("content-type")).toBe(
      "video/quicktime"
    );
    expect(await (await download(`${card}/1?form=thumb`)).text()).toBe(
      "made-up photo"
    );
    expect((await download(`${card}/2?form=thumb`)).status).toBe(404);
    deleted(card);
    expect((await download(`${card}/0?form=thumb`)).status).toBe(404);
    rmSync(folder, { recursive: true });
  }
);

test("two uploads of the same bytes at once both keep the file", async () => {
  const bearer = await his();
  const both = await Promise.all([
    upload("same made-up photo", bearer),
    upload("same made-up photo", bearer),
  ]);
  expect(both.map((r) => r.status)).toEqual([200, 200]);
  const kept = FileId.parse(await both[0].json());
  expect(existsSync(askFilePathOf(kept.id))).toBe(true);
});

test("a fresh session carries his last exchanges, one of files alone with its files' names", () => {
  const id = `file_${"c".repeat(64)}`;
  const entry = openEntry(db, { files: [photo(id)] });
  seeding(db).run(
    "update thread_entry set answer = 'A beach at dusk.', answered_at = asked_at where id = ?",
    [entry]
  );
  // The formatter sorts keys, so the line's order is checked as text.
  expect(carriedOf(db, entry + 1)).toContain(
    `{"answered":"A beach at dusk.","asked":"","entry":${entry},"files":"beach.jpg"}`
  );
});

test("bytes no ask holds go a day after their upload; a held file stays", async () => {
  const held = FileId.parse(await (await upload("held", await his())).json());
  const loose = FileId.parse(await (await upload("loose", await his())).json());
  openEntry(db, { files: [photo(held.id)], words: "Look" });
  expect(sweepAskFiles(db)).toBe(0);
  setSystemTime(new Date(clock().getTime() + 2 * DAY));
  expect(sweepAskFiles(db)).toBe(1);
  expect(existsSync(askFilePathOf(held.id))).toBe(true);
  expect(existsSync(askFilePathOf(loose.id))).toBe(false);
});

test("an ask takes any number of files", () => {
  const files = Array.from({ length: 40 }, () =>
    photo(`file_${"a".repeat(64)}`)
  );
  expect(MainSessionAsk.safeParse({ files }).success).toBe(true);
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
  const { id } = FileId.parse(await (await upload("held", await his())).json());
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

test("a kept-file card submitted and deleted after a 0-held-reviewFiles sweep purges its bytes on the next sweep", async () => {
  const bytes = "%PDF-1.4\nmade-up proof\n";
  const kept = await storeAskFile(bodyOf([bytes]));
  expect("id" in kept).toBe(true);
  if (!("id" in kept)) {
    return;
  }
  recordKeptFileOwner(db, kept.id, { agent: "agt_0d0000000001" });
  // Poll tick runs while no card holds `reviewFiles` yet (`dueAt` is 24h out).
  expect(sweepAskFiles(db)).toBe(0);
  expect(existsSync(askFilePathOf(kept.id))).toBe(true);
  // Card is submitted referencing the kept file without touching ASK_FILES_DIR mtime.
  const card = "dec_00000000c0f9";
  const uploadedMs = fs.statSync(askFilePathOf(kept.id)).mtimeMs;
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    {
      agent: "agt_0d0000000001",
      asker: "agent_service",
      at: new Date(uploadedMs + 500).toISOString(),
      context: "",
      deadline: new Date(uploadedMs + DAY).toISOString(),
      id: card,
      kind: "asked",
      links: [],
      onSilence: null,
      options: [
        { id: "approve", label: "Approve" },
        { id: "no", label: "No" },
      ],
      question: "Approve this proof?",
      reviewFiles: [
        {
          id: kept.id,
          mime: "application/pdf",
          name: "proof.pdf",
          sha256: kept.id.slice("file_".length),
          size: kept.size,
        },
      ],
      schemaVersion: OWNER_REQUESTS_VERSION,
      title: "Review proof",
    },
  ]);
  // Owner deletes the card shortly after; next sweep must purge the bytes immediately (not wait 24h).
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: new Date(uploadedMs + 1000).toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: [card],
      said: "delete that card",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  expect(sweepAskFiles(db)).toBe(1);
  expect(existsSync(askFilePathOf(kept.id))).toBe(false);
});

test("a kept-file card hidden solely by deleting its matter purges its bytes immediately using the matter deletion timestamp", async () => {
  const bytes = "%PDF-1.4\nmade-up matter proof\n";
  const kept = await storeAskFile(bodyOf([bytes]));
  expect("id" in kept).toBe(true);
  if (!("id" in kept)) {
    return;
  }
  recordKeptFileOwner(db, kept.id, { agent: "agt_0d0000000001" });
  const uploadedMs = fs.statSync(askFilePathOf(kept.id)).mtimeMs;
  const matter = "matter_00000000m0f9";
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    {
      agent: "agt_0d0000000001",
      asker: "agent_service",
      // Earlier than uploadedMs so fallback to card.at would NOT purge until 24h later.
      at: new Date(uploadedMs - 5000).toISOString(),
      context: "",
      deadline: new Date(uploadedMs + DAY).toISOString(),
      id: "dec_00000000c0fa",
      kind: "asked",
      links: [],
      matter,
      onSilence: null,
      options: [
        { id: "approve", label: "Approve" },
        { id: "no", label: "No" },
      ],
      question: "Approve matter proof?",
      reviewFiles: [
        {
          id: kept.id,
          mime: "application/pdf",
          name: "matter-proof.pdf",
          sha256: kept.id.slice("file_".length),
          size: kept.size,
        },
      ],
      schemaVersion: OWNER_REQUESTS_VERSION,
      subject: "obs_unrelated_step",
      title: "Review matter proof",
    },
  ]);
  expect(sweepAskFiles(db)).toBe(0);
  expect(existsSync(askFilePathOf(kept.id))).toBe(true);

  appendJsonl(CORRECTIONS, Correction, [
    {
      at: new Date(uploadedMs + 1000).toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: [matter],
      said: "delete that matter",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  expect(sweepAskFiles(db)).toBe(1);
  expect(existsSync(askFilePathOf(kept.id))).toBe(false);
});
