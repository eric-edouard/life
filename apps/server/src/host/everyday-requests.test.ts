import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { z } from "zod";

import { appendJsonl } from "../core/jsonl";
import * as proc from "../core/proc";
import * as draftSend from "../memory/owner-requests/draft-send";
import { OWNER_REQUESTS } from "../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../memory/owner-requests/submitted-requests";
import { UNITS } from "../memory/store/memory-paths";
import * as byteReaders from "../memory/units/file-byte-readers";
import * as readFiles from "../memory/units/read-files";
import * as sources from "../memory/units/sources";
import type { SourceEvent } from "../records/source";
import { Unit } from "../records/unit";
import { rpc, token } from "../test-data/connector/mcp-test-harness";
import { draftSourceLine, source } from "../test-data/draft-sources";
import { unit } from "../test-data/record-fixtures";
import { buildServer, CONNECTOR_TOOLS } from "./http/mcp";
import { capabilitiesAtConnector } from "./http/mcp-tool";
import { DRAFT_FILES_DIR } from "./owner-requests/draft-files";

// Everyday requests as a new user's agent carries them out: Life's own tools alone, on a computer with none of the
// developer's programs or sign-ins. Each starts from what `search` cites and ends where the owner sees it. Made up
// throughout.

const AT = "2026-11-10T09:00:00.000Z";
const THREAD = "gmail:th-rent";
const MAIL = `${THREAD}/rent@mail.example.com`;
const FILE = "gmail:g1#1";
const ROOM = "!ana:life.local";
const UNIT_ID = "unit_0000000000e1";
const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 46>>stream\nBT /F1 12 Tf 10 50 Td (Rent for October) Tj ET\nendstream\nendobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Size 6/Root 1 0 R>>\n%%EOF\n";

const mail = (over: Partial<SourceEvent> = {}): SourceEvent => ({
  at: AT,
  chat: THREAD,
  chatName: "Rent receipt",
  files: [{ mime: "application/pdf", name: "receipt-october.pdf", ref: FILE }],
  fromMe: false,
  id: MAIL,
  sender: "landlord@example.com",
  source: "gmail",
  text: "Here is your receipt.",
  ...over,
});

let events: SourceEvent[];
let bytes: Buffer | undefined;
let sends: ReturnType<typeof spyOn<typeof draftSend, "sendDraft">>;
const spies: { mockRestore: () => void }[] = [];
const unitPath = join(UNITS, "2026-11-10.jsonl");

beforeEach(() => {
  events = [mail()];
  bytes = Buffer.from(PDF);
  const base = sources.sourceOf("gmail");
  if (!sources.hasReader(base)) {
    throw new Error("gmail has no reader");
  }
  const gmail = {
    ...base,
    messageAt: (id: string) =>
      events.some((e) => e.id === id) ? { first: AT, last: AT } : undefined,
    read: () => events,
  };
  const chat = source("telegram", [draftSourceLine(ROOM, "Test Ana")]);
  const { resolveBinary } = proc;
  const { sourceOf } = sources;
  sends = spyOn(draftSend, "sendDraft").mockResolvedValue(["$ev1"]);
  spies.push(
    sends,
    spyOn(sources, "enabledSources").mockReturnValue([gmail, chat]),
    spyOn(sources, "sourceOf").mockImplementation((name) =>
      name === "gmail" ? gmail : name === "telegram" ? chat : sourceOf(name)
    ),
    spyOn(sources, "tables").mockReturnValue(sources.tablesOf([gmail, chat])),
    spyOn(byteReaders, "isReadOnDemand").mockReturnValue(true),
    spyOn(byteReaders, "fileByteReadersNow").mockReturnValue([
      {
        canRead: () => true,
        read: (f) => Promise.resolve(f.ref === FILE ? bytes : undefined),
      },
    ]),
    // What Homebrew gave the developer, a new user has not.
    spyOn(proc, "resolveBinary").mockImplementation((name, o) =>
      ["gog", "pdftoppm", "pdftotext"].includes(name)
        ? null
        : resolveBinary(name, o)
    )
  );
  rmSync(DRAFT_FILES_DIR, { force: true, recursive: true });
  rmSync(OWNER_REQUESTS, { force: true });
  appendJsonl(unitPath, Unit, [
    unit({
      date: "2026-11-10",
      end: AT,
      id: UNIT_ID,
      key: THREAD,
      source: "gmail",
      start: AT,
    }),
  ]);
});
afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
  rmSync(unitPath, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(DRAFT_FILES_DIR, { force: true, recursive: true });
});

const Answer = z.object({
  result: z.object({
    content: z.array(z.object({ text: z.string() })),
    isError: z.boolean().optional(),
  }),
});
const call = async (
  name: string,
  args: object,
  over: Record<string, unknown> = {}
) => {
  const answered = await rpc(await token(over), "tools/call", {
    arguments: args,
    name,
  });
  const { result } = Answer.parse(answered.json);
  return { isError: result.isError, text: result.content[0]?.text ?? "" };
};
const open = async (id: string, over?: Record<string, unknown>) =>
  (await call("fetch", { id }, over)).text;
/** The mail as an agent on this computer opens it (`reads`), or a plugin's chat. */
const openHere = async (onlyLifeLookups = false) => {
  const server = buildServer("reads", { onlyLifeLookups });
  return z.string().parse(
    await CONNECTOR_TOOLS.find((t) => t.name === "fetch")?.run(
      { id: `msg:gmail|${MAIL}` },
      {
        can: capabilitiesAtConnector(server, "made-up-agent"),
        reader: { clientId: "test", kind: "app" },
        report: () => undefined,
        server,
      }
    )
  );
};
const pathIn = (text: string) =>
  text
    .split("\n")
    .find((l) => l.includes(DRAFT_FILES_DIR))
    ?.split(": ")[1] ?? "";

test("“send Ana the PDF from that mail”: the cited thread names its mail, the mail gives its PDF, and a draft carries it, unsent", async () => {
  expect(await open(UNIT_ID)).toContain(`(msg:gmail|${MAIL}): `);
  const path = pathIn(await open(`msg:gmail|${MAIL}`));
  expect(basename(path)).toBe("receipt-october.pdf");
  expect(await Bun.file(path).text()).toBe(PDF);
  const asked = await call("submit_request_for_owner", {
    ask: "Send the receipt",
    deadline: new Date(Date.now() + 86_400_000).toISOString(),
    draft: { channel: "telegram", files: [path], text: "Here it is", to: ROOM },
    options: [
      { id: "send", label: "Send", outgoing: true },
      { icon: "no", id: "no", label: "Don't send" },
    ],
    push: "none",
    question: "Send Ana the receipt?",
    recommended: "send",
    title: "Send Ana the receipt",
  });
  expect(asked.isError, asked.text).toBeFalsy();
  const [card] = agentQuestionsNow();
  expect(card?.state).toBe("open");
  expect(card?.draft?.files).toMatchObject([
    { mime: "application/pdf", name: "receipt-october.pdf" },
  ]);
  expect(sends).not.toHaveBeenCalled();
});

test.each(["imessage", "whatsapp", "line"])(
  "“get me tonight's ticket”, sent on %s: the cited chat names its message, which gives the original PDF",
  async (name) => {
    const dir = mkdtempSync(join(tmpdir(), "ticket-"));
    const path = join(dir, "ticket.pdf");
    writeFileSync(path, PDF);
    const id = `${name}:ticket-1`;
    const chat = source(name, [
      {
        ...draftSourceLine(ROOM, "Test Ana"),
        at: AT,
        files: [
          { mime: "application/pdf", name: "ticket.pdf", path, ref: `${id}#1` },
        ],
        id,
        source: name,
        text: "",
      },
    ]);
    chat.messageAt = (i) => (i === id ? { first: AT, last: AT } : undefined);
    const { sourceOf } = sources;
    spies.push(
      spyOn(sources, "enabledSources").mockReturnValue([chat]),
      spyOn(sources, "sourceOf").mockImplementation((n) =>
        n === name ? chat : sourceOf(n)
      ),
      spyOn(sources, "tables").mockReturnValue(sources.tablesOf([chat]))
    );
    appendJsonl(unitPath, Unit, [
      unit({
        date: "2026-11-10",
        end: AT,
        id: "unit_0000000000e2",
        key: ROOM,
        source: name,
        start: AT,
      }),
    ]);
    const cited = /\((?<ref>msg:[^)]+)\)/u.exec(await open("unit_0000000000e2"))
      ?.groups?.["ref"];
    expect(cited).toBe(`msg:${name}|${id}`);
    const kept = pathIn(await open(cited ?? ""));
    expect(basename(kept)).toBe("ticket.pdf");
    expect(await Bun.file(kept).text()).toBe(PDF);
    rmSync(dir, { force: true, recursive: true });
  }
);

test("“show me my mails”: the list names each mail by the id that opens it, before any search index is built", async () => {
  const listed = await call("read_chat_history", {
    chat: "mail",
    from: "2026-11-01",
  });
  expect(listed.text).toContain('"Rent receipt"');
  const id = /\((msg:[^)]+)\)/u.exec(listed.text)?.[1] ?? "";
  expect(basename(pathIn(await open(id)))).toBe("receipt-october.pdf");
});

test.if(proc.resolveBinary("osascript") !== null)(
  "“what does that PDF say”: its words, on a Mac with no PDF program added",
  async () => {
    expect(await openHere()).toContain("Rent for October");
  }
);

test("a file that can't be had now says why and what to do; one its owner or sender deleted is never copied", async () => {
  bytes = undefined;
  expect(await open(`msg:gmail|${MAIL}`)).toContain("open this message again");
  bytes = Buffer.from(PDF);
  const deleted = spyOn(readFiles, "isFileDeleted").mockReturnValue(true);
  expect(pathIn(await open(`msg:gmail|${MAIL}`))).toBe("");
  deleted.mockRestore();
  events = [mail({ deleted: true })];
  expect(pathIn(await open(`msg:gmail|${MAIL}`))).toBe("");
  expect(existsSync(DRAFT_FILES_DIR)).toBe(false);
});

test("a plugin's chat, which can draft nothing, gets no copy; an app paired over the network gets the path and no words", async () => {
  expect(await openHere(true)).toContain("Here is your receipt.");
  expect(existsSync(DRAFT_FILES_DIR)).toBe(false);
  const paired = await open(`msg:gmail|${MAIL}`);
  expect(pathIn(paired)).not.toBe("");
  expect(paired).not.toContain("Rent for October");
});

test("the owner's own apps show the same page as before: no ref, path or copy", async () => {
  for (const app of [
    { agent: undefined, phone: true },
    { agent: undefined, macApp: true },
  ]) {
    expect(await open(UNIT_ID, app)).not.toContain("msg:gmail|");
    expect(pathIn(await open(`msg:gmail|${MAIL}`, app))).toBe("");
  }
  expect(existsSync(DRAFT_FILES_DIR)).toBe(false);
});
