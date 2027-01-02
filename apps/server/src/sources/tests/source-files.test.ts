import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

// A source file is named by its source, network or family (`phone-copy.ts`), so the files of one source sit together; the few
// shared ones are listed with their reason. A `*-copy.ts` file only copies, and a file that reads never copies.
const SOURCE_PREFIXES = [
  "apple-health",
  "assistants",
  "bridged",
  "contacts",
  "github",
  "gmail",
  "google",
  "imessage",
  "instagram",
  "mail",
  "matrix",
  "notes",
  "phone",
  "photos",
  "screen",
  "voice",
  "whatsapp",
];
const SHARED_SOURCE_FILES: Record<string, string> = {
  "archive-checkpoints":
    "Persisted copier checkpoints every copier reads and writes.",
  "archive-store":
    "The one writer facade of every archive database, for every source.",
  "archive-store-bridged":
    "Bridged chat archive schema and version-deduped writes behind archive-store.",
  "archive-store-gmail":
    "Gmail archive schema, cursor and message writes behind archive-store.",
  "archive-store-schema":
    "Shared archive SQLite opener, named-binding inserts, and cross-store schema builders behind archive-store.",
  "archive-store-whatsapp":
    "WhatsApp archive schema and version-deduped writes behind archive-store.",
  "activity-text":
    "How website stints, photo words and photo addresses read as text, for their sources and the day's summary.",
  "chat-contract":
    "The chat half of the source contract: what Messaging reads and how a draft is sent.",
  archived:
    "Shared archive paths, arrival and deletion queries, and checkpoint helpers.",
  "chat-reads": "The chat-read helpers shared by every messaging source.",
  "chat-takes":
    "What a chat takes and the one window and mention rules, shared by send paths and asks.",
  contract: "The Descriptor contract and the types every source shares.",
  "file-wait":
    "How long a file of a size is waited for, shared by every send path.",
  "format-message":
    "Shared outgoing message formatting and capability downgrading across messaging sources.",
  "format-message-blocks":
    "Block-level markup parser behind shared outgoing message formatting.",
  "format-message-inline":
    "Inline AST types, URL safety checks, and inline markup parser behind shared outgoing message formatting.",
  "format-message-render":
    "Plain-text, native wire body, and capability-gated HTML renderers behind shared outgoing message formatting.",
  networks: "Static messaging network metadata shared by host and memory.",
  normalize:
    "Canonical parsers every adapter composes (Apple time, phone digits, mail ids, MIME, accounts).",
  "source-windows":
    "Shared time-window constants across capture sources (dedup tolerances, bounded call scans).",
};

const TS_EXTENSION = /\.ts$/;
const EXPORT = /^export (?:async )?(?:function|const) (\w+)/gm;
const exportsOf = (text: string) =>
  [...text.matchAll(EXPORT)].map((m) => m[1] ?? "");

/** What is wrong with the source files, by name: `{ "phone.ts": text }`. */
const sourceFileProblemsOf = (files: Record<string, string>) =>
  Object.entries(files).flatMap(([file, text]) => {
    const name = file.replace(TS_EXTENSION, "");
    const exported = exportsOf(text);
    const reads = exported.some((n) => n.startsWith("read"));
    const problems: string[] = [];
    if (
      !(
        name in SHARED_SOURCE_FILES ||
        SOURCE_PREFIXES.some((p) => name === p || name.startsWith(`${p}-`))
      )
    ) {
      problems.push(
        `${file}: named by no source, network or family, and not shared`
      );
    }
    if (name.endsWith("-copy") && reads) {
      problems.push(`${file}: a copy file exports a read`);
    }
    if (reads && exported.some((n) => n.startsWith("copy"))) {
      problems.push(`${file}: exports both a read and a copy`);
    }
    return problems;
  });

test("capture-source-files-named: every source file names its source or is shared, and none both reads and copies", () => {
  expect(sourceFileProblemsOf({ "foo.ts": "export const x = 1;" })).toEqual([
    "foo.ts: named by no source, network or family, and not shared",
  ]);
  expect(
    sourceFileProblemsOf({
      "phone.ts":
        "export function readPhone() {}\nexport const copyPhone = () => 1;",
    })
  ).toEqual(["phone.ts: exports both a read and a copy"]);
  expect(
    sourceFileProblemsOf({
      "phone-copy.ts": "export const readPhoneRows = () => [];",
    })
  ).toEqual(["phone-copy.ts: a copy file exports a read"]);
  const dir = join(import.meta.dir, "..");
  const files = Object.fromEntries(
    readdirSync(dir, { recursive: true })
      .map(String)
      .filter(
        (f) =>
          f.endsWith(".ts") &&
          !f.endsWith(".test.ts") &&
          !f.startsWith("formats/")
      )
      .map((f) => [basename(f), readFileSync(join(dir, f), "utf8")])
  );
  expect(sourceFileProblemsOf(files)).toEqual([]);
  expect(
    Object.keys(SHARED_SOURCE_FILES).filter((n) => !(`${n}.ts` in files))
  ).toEqual([]);
});
