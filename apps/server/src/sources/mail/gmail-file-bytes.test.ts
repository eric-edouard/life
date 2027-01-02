import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { GogRunner } from "../../core/gog";
import { readGmailFileBytes, readGmailIdOfSent } from "./gmail-archive";
import { gmailCopier } from "./gmail-copy";

const ME = "me@example.com";
const T0 = Date.parse("2026-11-19T10:00:00.000Z");

/** A made-up multipart mail: its text, a PDF and a logo, each a part. */
const RAW = [
  'Content-Type: multipart/mixed; boundary="b"',
  "",
  "--b",
  "Content-Type: text/plain",
  "",
  "See attached.",
  "--b",
  'Content-Type: application/pdf; name="letter.pdf"',
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("%PDF page one").toString("base64"),
  "--b",
  'Content-Type: image/png; name="logo.png"',
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("png").toString("base64"),
  "--b--",
  "",
].join("\r\n");

/** gog answering one live search with `g3`, and `g3`'s get (full or raw: the same answer). Every command line is kept. */
function fakeGog() {
  const calls: string[][] = [];
  const message = {
    headers: { from: "Ana <ana@example.com>", message_id: "<g3@x>", to: ME },
    message: {
      id: "g3",
      internalDate: String(T0),
      payload: {
        parts: [
          { mimeType: "text/plain", partId: "0" },
          { filename: "letter.pdf", mimeType: "application/pdf", partId: "1" },
          { filename: "logo.png", mimeType: "image/png", partId: "2" },
        ],
      },
      raw: Buffer.from(RAW).toString("base64url"),
      threadId: "th-g3",
    },
  };
  const run: GogRunner = (cmd) => {
    calls.push(cmd);
    const isLive = cmd.some((a) => a.startsWith("newer_than"));
    const page = { messages: isLive ? [{ id: "g3", threadId: "th-g3" }] : [] };
    const stdout = cmd[2] === "get" ? message : page;
    return Promise.resolve({
      code: 0,
      killed: null,
      stderr: "",
      stdout: JSON.stringify(stdout),
    });
  };
  return { calls, run };
}

test("a Gmail file's bytes come from its message's raw copy, read as the account that copied it, once for all its files", async () => {
  setSystemTime(new Date(T0));
  const g = fakeGog();
  const archive = mkdtempSync(join(tmpdir(), "gmail-file-"));
  await gmailCopier({ accounts: () => [ME], archive, run: g.run })();
  setSystemTime();
  const before = g.calls.length;
  const read = (ref: string) =>
    readGmailFileBytes(ref, { archive, run: g.run });
  // Gmail numbers parts from 0: its part 1 is the PDF.
  expect((await read("gmail:g3#1"))?.toString()).toBe("%PDF page one");
  expect((await read("gmail:g3#2"))?.toString()).toBe("png");
  const fetched = g.calls.slice(before);
  expect(fetched).toHaveLength(1);
  for (const arg of [
    "get",
    "g3",
    "--format=raw",
    "--readonly",
    `--account=${ME}`,
  ]) {
    expect(fetched[0]).toContain(arg);
  }
  // A message the archive never copied is asked of no one.
  expect(await read("gmail:nowhere#1")).toBeUndefined();
  expect(g.calls.length).toBe(before + 1);
  // A send's receipt names the message by Gmail's own id: its copy gives the id memory reads it under.
  expect(readGmailIdOfSent("gmail:g3", archive)).toBe("gmail:th-g3/g3@x");
  expect(readGmailIdOfSent("gmail:nowhere", archive)).toBe("gmail:nowhere");
});
