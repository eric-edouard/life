import { describe, expect, it, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gmailSend } from "./gmail-send";
import { readOwnMailAddressesNow } from "./mail";

const ME = "me@example.com";
const FOUND = JSON.stringify({ messages: [{ id: "g1", threadId: "t1" }] });

/** A made-up gog: a search finds `found`; the send answers `send`. Every command line is kept. */
function gog(
  found = FOUND,
  send: {
    code?: number;
    killed?: unknown;
    stderr?: string;
    stdout?: string;
  } = {
    stdout: '{"messageId":"g2"}',
  },
  searchError?: string
) {
  const calls: string[][] = [];
  const files: boolean[] = [];
  const run = (cmd: string[]) => {
    calls.push(cmd);
    for (const attach of cmd.filter((a) => a.startsWith("--attach="))) {
      files.push(existsSync(attach.slice(9)));
    }
    const ok = { code: 0, killed: null, stderr: "", stdout: "" };
    if (cmd[2] === "messages") {
      return Promise.resolve(
        searchError
          ? { ...ok, code: 1, stderr: searchError }
          : { ...ok, stdout: found }
      );
    }
    return Promise.resolve({ ...ok, ...send });
  };
  const path = gmailSend({
    addresses: () => Promise.resolve([ME]),
    run,
    staging: mkdtempSync(join(tmpdir(), "gmail-test-")),
  });
  return { calls, files, path };
}

/** A made-up file holding `text`: its path. */
function fileOf(text: string) {
  const path = join(mkdtempSync(join(tmpdir(), "gmail-file-")), "file");
  writeFileSync(path, text);
  return path;
}

const mail = {
  chat: "ana@example.com",
  from: ME,
  subject: "Friday",
  text: "Can you come?",
  to: "ana@example.com",
};

test("a new mail: exact argv, never reply-all, quote, signature or tracking", async () => {
  const g = gog();
  expect(await g.path.refusal(mail)).toBeUndefined();
  let handed = 0;
  expect(
    await g.path.send({ ...mail, cc: "bo@example.com" }, "t", () => {
      handed += 1;
    })
  ).toEqual(["gmail:g2"]);
  expect(handed).toBe(1);
  const send = g.calls.at(-1) as string[];
  expect(send).toEqual([
    "gog",
    "gmail",
    "send",
    "--to=ana@example.com",
    "--cc=bo@example.com",
    `--from=${ME}`,
    "--subject=Friday",
    "--body=Can you come?",
    `--account=${ME}`,
    "--json",
    "--no-input",
  ]);
});

test("a reply carries the Gmail id the search found, for the Message-ID", async () => {
  const g = gog();
  await g.path.send({ ...mail, onMessage: "mail:abc@mail.example.com" }, "t");
  expect(g.calls[0]).toContain("rfc822msgid:abc@mail.example.com");
  expect(g.calls.at(-1)).toContain("--reply-to-message-id=g1");
});

test("a message the Gmail source read replies by its Message-ID, its thread's id aside", async () => {
  const g = gog();
  await g.path.send(
    { ...mail, onMessage: "gmail:th-1/abc@mail.example.com" },
    "t"
  );
  expect(g.calls[0]).toContain("rfc822msgid:abc@mail.example.com");
  // Another network's id names no mail.
  expect(
    await g.path.refusal({ ...mail, onMessage: "slack:C1/1.2" })
  ).toContain("isn't a mail's id");
});

test("files are staged for gog, each apart (two of one name never overwrite each other), in one mail, then removed", async () => {
  const g = gog();
  const file = {
    mime: "application/pdf",
    name: "a.pdf",
    path: fileOf("1"),
    size: 1,
  };
  const other = { ...file, path: fileOf("2") };
  await g.path.send({ ...mail, files: [file, other] }, "t");
  expect(g.files).toEqual([true, true]);
  const staged = (g.calls.at(-1) as string[])
    .filter((a) => a.startsWith("--attach="))
    .map((a) => a.slice(9));
  expect(staged).toHaveLength(2);
  expect(new Set(staged).size).toBe(2);
  expect(staged.every((p) => p.endsWith("/a.pdf"))).toBe(true);
  expect(staged.some(existsSync)).toBe(false);
});

test("refused: an address that isn't his, a bad address, a search miss, an account gog lacks, a reaction", async () => {
  const g = gog();
  expect(
    await g.path.refusal({ ...mail, from: "other@example.com" })
  ).toContain("isn't one of his");
  expect(
    await g.path.refusal({ ...mail, to: "ana@example.com, nobody" })
  ).toContain("addresses");
  expect(await g.path.refusal({ ...mail, cc: "x y@example.com" })).toContain(
    "addresses"
  );
  expect(await g.path.refusal({ ...mail, reaction: "👍" })).toContain(
    "takes no reactions"
  );
  expect(g.path.takes(mail.chat)).toMatchObject({ file: true, reply: true });
  expect(
    await gog('{"messages":[]}').path.refusal({
      ...mail,
      onMessage: "mail:x@y",
    })
  ).toContain("has no message");
  const nogmail = gog(FOUND, undefined, "no token for me@example.com");
  expect(await nogmail.path.refusal(mail)).toContain(
    "Sign in with Google again: `bun life connect-google me@example.com`"
  );
});

test("a failure after gog started may have gone; a missing gog or a scope error did not send", async () => {
  const after = gog(FOUND, { code: 1, stderr: "boom" });
  await expect(after.path.send(mail, "t")).rejects.toThrow("may have gone");
  const killed = gog(FOUND, { code: 1, killed: "SIGTERM" });
  await expect(killed.path.send(mail, "t")).rejects.toThrow("may have gone");
  const none = gog(FOUND, { code: -1, stderr: "not found" });
  await expect(none.path.send(mail, "t")).rejects.toThrow(
    "not sent: gog didn't start"
  );
  const scope = gog(FOUND, {
    code: 1,
    stderr: "insufficient authentication scopes",
  });
  await expect(scope.path.send(mail, "t")).rejects.toThrow(
    "not sent: Sign in with Google again: `bun life connect-google me@example.com`"
  );
});

test("a Message-ID that could widen the search is refused before it", async () => {
  const g = gog();
  expect(await g.path.refusal({ ...mail, onMessage: "mail:a b@x" })).toContain(
    "isn't a mail's id"
  );
  expect(
    await g.path.refusal({ ...mail, onMessage: 'mail:a"@x OR in:anywhere' })
  ).toContain("isn't a mail's id");
  expect(g.calls).toEqual([]);
});

test("an answer that isn't JSON still counts as sent; a comma in a file name and a file over 25 MB do not reach gog", async () => {
  const g = gog(FOUND, { stdout: "Sent." });
  const file = {
    mime: "text/plain",
    name: "a,b.txt",
    path: fileOf("1"),
    size: 1,
  };
  expect(await g.path.send({ ...mail, files: [file] }, "t")).toEqual([
    "gmail: no id came back",
  ]);
  const staged = (g.calls.at(-1) as string[]).find((a) =>
    a.startsWith("--attach=")
  );
  expect(staged).toEndWith("a_b.txt");
  // By its size alone: its bytes are not read to refuse it.
  const big = { ...file, size: 25_000_001 };
  expect(await g.path.refusal({ ...mail, files: [big] })).toContain(
    "at most 25 MB"
  );
});

test("an address only his Google account holds is his on a cold process: its accounts are read first", async () => {
  const account = {
    address: "Only@Example.com",
    scopes: [],
    valid: true,
  };
  const path = gmailSend({
    addresses: () => readOwnMailAddressesNow(() => Promise.resolve([account])),
    run: () =>
      Promise.resolve({ code: 0, killed: null, stderr: "", stdout: FOUND }),
  });
  expect(
    await path.refusal({ ...mail, from: "only@example.com" })
  ).toBeUndefined();
});

describe("gmail-reply-without-message-id", (): void => {
  const internalId = "gmail-internal-1";
  const mailRef = `mail:${internalId}`;

  it("gmail-reply-without-message-id: replies to a Gmail internal id when rfc822msgid search misses and get confirms it", async (): Promise<void> => {
    const calls: string[][] = [];
    const ok = { code: 0, killed: undefined, stderr: "", stdout: "" };
    const path = gmailSend({
      addresses: () => Promise.resolve([ME]),
      run: (cmd) => {
        calls.push(cmd);
        if (cmd[2] === "messages") {
          return Promise.resolve({ ...ok, stdout: "{}" });
        }
        if (cmd[2] === "get") {
          return Promise.resolve({
            ...ok,
            stdout: JSON.stringify({ id: internalId }),
          });
        }
        return Promise.resolve({ ...ok, stdout: '{"id":"sent-1"}' });
      },
      staging: await mkdtemp(join(tmpdir(), "gmail-no-mid-")),
    });
    const sent = await path.send({ ...mail, onMessage: mailRef }, "reply");
    expect([
      sent,
      calls.map((c) => c[2]),
      calls.at(-1)?.includes(`--reply-to-message-id=${internalId}`),
    ]).toStrictEqual([["gmail:sent-1"], ["messages", "get", "send"], true]);
  });

  it("refuses missing internal ids and avoids get fallback for RFC Message-IDs", async (): Promise<void> => {
    const missing = gog("{}", { code: 1, stderr: "notFound", stdout: "" });
    expect(
      await missing.path.refusal({ ...mail, onMessage: mailRef })
    ).toContain(`has no message ${mailRef}`);
    const rfcMissing = gog("{}");
    expect(
      await rfcMissing.path.refusal({ ...mail, onMessage: "mail:missing@x" })
    ).toContain("has no message mail:missing@x");
    expect(rfcMissing.calls).toHaveLength(1);
  });
});

test("gmail-send formatting: passes --body and --body-html for formatted mail with reply/cc/attachments, and --body alone for plain mail", async () => {
  const g = gog(FOUND, { stdout: '{"id":"m-fmt"}' });
  const bodies: string[] = [];
  await g.path.send(
    {
      ...mail,
      cc: "cc@example.com",
      preserveLiteral: false,
      text: "## Summary\n\n- **Total:** 42\n- See [invoice](https://example.com/inv)",
    },
    "t-fmt",
    undefined,
    (b) => {
      bodies.push(b);
    }
  );
  const sendCmd = g.calls.at(-1) ?? [];
  const bodyArg = sendCmd.find((a) => a.startsWith("--body="));
  const htmlArg = sendCmd.find((a) => a.startsWith("--body-html="));
  expect(bodyArg).toBe(
    "--body=Summary\n\n- Total: 42\n- See invoice (https://example.com/inv)"
  );
  expect(htmlArg).toContain("<h2>Summary</h2>");
  expect(htmlArg).toContain("<strong>Total:</strong> 42");
  expect(htmlArg).toContain('<a href="https://example.com/inv">invoice</a>');
  expect(bodies).toEqual([
    "Summary\n\n- Total: 42\n- See invoice (https://example.com/inv)",
  ]);

  // Plain email sends --body alone (no --body-html)
  const plain = gog(FOUND, { stdout: '{"id":"m-plain"}' });
  await plain.path.send({ ...mail, text: "Just plain words" }, "t-plain");
  const plainCmd = plain.calls.at(-1) ?? [];
  expect(plainCmd).toContain("--body=Just plain words");
  expect(plainCmd.some((a) => a.startsWith("--body-html="))).toBe(false);
});
