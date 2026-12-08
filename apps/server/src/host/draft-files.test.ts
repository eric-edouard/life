import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { MIN } from "../core/clock";
import { storeAskFile } from "../desk-store/ask-files";
import type { AgentQuestion } from "../memory/decisions/agent-question-lines";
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
  setSystemTime(NOW);
});
afterEach(() => setSystemTime());

const uploaded = async (bytes: string, name: string, type = "image/jpeg") => {
  const { id } = await storeAskFile(new TextEncoder().encode(bytes));
  const draft = withDraftFilesOf(
    {
      channel: "line",
      files: [{ name, type, upload: id }],
      to: "!kit:life.local",
    },
    undefined
  );
  return draft?.files?.[0] as string;
};

/** A card naming `path` in its draft, in `state`. */
const card = (path: string, state: AgentQuestion["state"]) =>
  ({
    draft: { files: [{ path }] },
    state,
  }) as unknown as AgentQuestion;

test("an upload is copied to draft-files/<sha256>/<name>, its name kept and safe, an extension from its type when it has none", async () => {
  const path = await uploaded("made-up photo", "IMG_2041.jpg");
  expect(path.startsWith(join(DRAFT_FILES_DIR, ""))).toBe(true);
  expect(basename(path)).toBe("IMG_2041.jpg");
  expect(basename(await uploaded("other photo", "../.scan", "image/png"))).toBe(
    "scan.png"
  );
  // The card stamps its mime from its name (`stampFile`), and its bytes are the upload's.
  expect(Bun.file(path).type).toStartWith("image/jpeg");
  expect(await Bun.file(path).text()).toBe("made-up photo");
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
  const paths = await Promise.all(
    ["sending", "dropped", "sent-back", "lapsed"].map((n) =>
      uploaded(`${n} photo`, `${n}.jpg`)
    )
  );
  setSystemTime(at(MIN));
  const answered = (path: string, option: string) =>
    ({
      answer: { at: NOW.toISOString(), options: [option] },
      draft: { channel: "line", chat: "!kit:life.local", files: [{ path }] },
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "drop", label: "Drop" },
      ],
      state: "answered",
    }) as unknown as AgentQuestion;
  const [sending, dropped, sentBack, lapsed] = paths as [
    string,
    string,
    string,
    string,
  ];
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
  const { id } = await storeAskFile(new TextEncoder().encode("agent photo"));
  expect(() =>
    withDraftFilesOf(
      {
        channel: "line",
        files: [{ name: "a.jpg", type: "image/jpeg", upload: id }],
        to: "!kit:life.local",
      },
      "agt_1"
    )
  ).toThrow("Not asked: an uploaded file is his own app's to send");
});
