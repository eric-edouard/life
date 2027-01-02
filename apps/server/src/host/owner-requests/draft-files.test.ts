import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { MIN } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import type { MessageDraft } from "../../memory/asks/draft";
import { cursorAt } from "../../memory/asks/draft";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { typedRequestOf } from "../../memory/owner-requests/request-submission";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
} from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { keepAskFile } from "../../test-data/keep-ask-file";
import {
  ConnectorDraft,
  DRAFT_FILES_DIR,
  sweepDraftFiles,
  withDraftFilesOf,
} from "./draft-files";

// Draft files: his phone's uploads copied for his card's draft, swept once no card names them and they are an hour old.
// Made-up photos throughout.

const NOW = new Date("2026-11-18T09:00:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);

beforeEach(() => {
  rmSync(DRAFT_FILES_DIR, { force: true, recursive: true });
  rmSync(OWNER_REQUESTS, { force: true });
  setSystemTime(NOW);
});
afterEach(() => {
  setSystemTime();
  rmSync(OWNER_REQUESTS, { force: true });
});

const uploaded = async (
  bytes: string,
  name: string,
  type = "image/jpeg"
): Promise<string> => {
  const { id } = await keepAskFile(bytes);
  const draft = await withDraftFilesOf(
    {
      channel: "line",
      files: [{ name, type, upload: id }],
      to: "!kit:life.local",
    },
    undefined
  );
  const file = draft?.files?.[0];
  if (file === undefined) {
    throw new Error("missing draft file");
  }
  return file;
};

/** A card naming `path` in its draft, in `state`. */
const card = (
  path: string,
  state: SubmittedRequestForOwner["state"],
  more: Partial<SubmittedRequestForOwner> = {}
): SubmittedRequestForOwner => ({
  asker: "agent_service",
  at: NOW.toISOString(),
  context: "Draft file test",
  deadline: at(60 * MIN).toISOString(),
  draft: {
    channel: "line",
    chat: "!kit:life.local",
    files: [
      {
        mime: "image/jpeg",
        name: basename(path),
        path,
        sha256: "0".repeat(64),
        size: 1,
      },
    ],
    to: "Kit",
  },
  id: "dec_000000000001",
  kind: "asked",
  links: [],
  onSilence: null,
  options: [
    { id: "send", label: "Send", outgoing: true },
    { id: "drop", label: "Drop" },
  ],
  question: "Send this?",
  schemaVersion: OWNER_REQUESTS_VERSION,
  state,
  title: "Draft file test",
  ...more,
});

test("an upload is copied to draft-files/<sha256>/<name>, its name kept and safe, an extension from its type when it has none", async () => {
  const path = await uploaded("made-up photo", "IMG_2041.jpg");
  expect(path.startsWith(join(DRAFT_FILES_DIR, ""))).toBe(true);
  expect(basename(path)).toBe("IMG_2041.jpg");
  expect(basename(await uploaded("other photo", "../.scan", "image/png"))).toBe(
    "scan.png"
  );
  // A mail names its files: a Windows path, a character Windows refuses and a name longer than a disk takes are made safe, the extension kept.
  expect(basename(await uploaded("third photo", "C:\\scans\\le:ase.jpg"))).toBe(
    "le_ase.jpg"
  );
  const long = basename(await uploaded("long photo", `${"é".repeat(300)}.jpg`));
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(255);
  expect(long).toEndWith("é.jpg");
  // The card stamps its mime from its name (`stampFile`), and its bytes are the upload's.
  expect(Bun.file(path).type).toStartWith("image/jpeg");
  expect(await Bun.file(path).text()).toBe("made-up photo");
});

test("the same upload named by two cards at once is one whole file, with no half copy left", async () => {
  const [path, twin] = await Promise.all([
    uploaded("made-up film", "film.mov"),
    uploaded("made-up film", "film.mov"),
  ]);
  expect(twin).toBe(path);
  expect(await Bun.file(path).text()).toBe("made-up film");
  expect(readdirSync(dirname(path))).toEqual(["film.mov"]);
  // Named again later: the file another card may be sending is never written over.
  const { ino } = statSync(path);
  await uploaded("made-up film", "film.mov");
  expect(statSync(path).ino).toBe(ino);
});

test("the sweep keeps a file copied a minute ago and one a card holds, and removes an unnamed one an hour old", async () => {
  const fresh = await uploaded("fresh photo", "fresh.jpg");
  setSystemTime(at(-2 * 60 * MIN));
  const named = await uploaded("named photo", "named.jpg");
  const unnamed = await uploaded("unnamed photo", "unnamed.jpg");
  const sent = await uploaded("sent photo", "sent.jpg");
  setSystemTime(at(MIN));
  expect(
    sweepDraftFiles(() => [card(named, "open"), card(sent, "withdrawn")])
  ).toBe(2);
  expect(existsSync(fresh)).toBe(true);
  expect(existsSync(named)).toBe(true);
  expect(existsSync(unnamed)).toBe(false);
  expect(existsSync(sent)).toBe(false);
});

test("an answered card holds its files only while its send is in flight; a non-send answer, sent back or lapsed one holds none", async () => {
  setSystemTime(at(-2 * 60 * MIN));
  const [sending, dropped, sentBack, lapsed] = await Promise.all([
    uploaded("sending photo", "sending.jpg"),
    uploaded("dropped photo", "dropped.jpg"),
    uploaded("sent-back photo", "sent-back.jpg"),
    uploaded("lapsed photo", "lapsed.jpg"),
  ]);
  setSystemTime(at(MIN));
  const answered = (path: string, option: string): SubmittedRequestForOwner =>
    card(path, "answered", {
      answer: {
        at: NOW.toISOString(),
        id: "dec_000000000001",
        kind: "answered",
        options: [option],
        schemaVersion: OWNER_REQUESTS_VERSION,
        via: "connector",
      },
    });
  expect(
    sweepDraftFiles(() => [
      answered(sending, "send"),
      answered(dropped, "drop"),
      card(sentBack, "sent_back"),
      card(lapsed, "lapsed"),
    ])
  ).toBe(3);
  expect(existsSync(sending)).toBe(true);
  expect(existsSync(dropped)).toBe(false);
  expect(existsSync(sentBack)).toBe(false);
  expect(existsSync(lapsed)).toBe(false);
});

test("a bad upload id is refused, and an agent naming an upload is refused", async () => {
  const bad = ConnectorDraft.safeParse({
    channel: "line",
    files: [{ name: "a.jpg", type: "image/jpeg", upload: "../../etc/passwd" }],
    to: "!kit:life.local",
  });
  expect(bad.success).toBe(false);
  const { id } = await keepAskFile("agent photo");
  await expect(
    withDraftFilesOf(
      {
        channel: "line",
        files: [{ name: "a.jpg", type: "image/jpeg", upload: id }],
        to: "!kit:life.local",
      },
      "agt_1"
    )
  ).rejects.toThrow("Not asked: an uploaded file is his own app's to send");
});

test("hand-edit-keeps-files: his edit of a draft with a file and a reply keeps both on the copy, and the sweep keeps the file the copy names", async () => {
  setSystemTime(at(-2 * 60 * MIN));
  const path = await uploaded("made-up photo", "IMG_2041.jpg");
  const stamped = ({ files: _, ...d }: MessageDraft) =>
    Promise.resolve({
      ...d,
      chat: "!kit:life.local",
      files: [
        {
          mime: "image/jpeg",
          name: "IMG_2041.jpg",
          path,
          sha256: "a".repeat(64),
          size: 13,
        },
      ],
      to: "Kit",
    });
  const now = new Date();
  const asked = await submitOwnerRequest(
    OWNER_ASKER,
    typedRequestOf(
      {
        draft: {
          channel: "line",
          files: [path],
          onMessage: "line:kit/1",
          text: "Look",
          to: "!kit:life.local",
        },
        name: "Kit",
      },
      now
    ),
    now,
    stamped,
    { seenUpTo: cursorAt(now), typed: true }
  );
  const copy = (
    await editDraftByHand(asked.id, {
      bubbles: [{ i: 0, text: "Look at this one" }],
    })
  ).id;
  setSystemTime(at(MIN));
  const cards = agentQuestionsNow(new Date(), {
    includeOwnerComposedMessages: true,
  });
  expect(cards.find((d) => d.id === copy)?.draft).toMatchObject({
    files: [{ path }],
    onMessage: "line:kit/1",
    text: "Look at this one",
  });
  expect(sweepDraftFiles()).toBe(0);
  expect(existsSync(path)).toBe(true);
});
