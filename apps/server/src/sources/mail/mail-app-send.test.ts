import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { GoogleAccount } from "../../core/gog";
import { MAIL_STORE_SCHEMA } from "../../test-data/store-fixtures";
import type { Outgoing, SendPath } from "../shared/chat-contract";
import { NO_MESSAGE_ACTS } from "../shared/chat-takes";
import { eitherMailSend, mailAppSend } from "./mail-app-send";

const ME = "sam@outlook.example";
const SENT = "imap://ACC-1/Sent%20Messages";
const mail = {
  chat: "ana@example.com",
  from: ME,
  subject: "Friday",
  text: "Can you come?\n*Really*",
  to: "ana@example.com, leo@example.com",
};

const dbs: Database[] = [];

afterEach(() => {
  while (dbs.length > 0) {
    dbs.pop()?.close();
  }
});

/** A made-up Mail: its store, and an osascript that files each mail it is given in `box` (none: it files nothing). */
function mailApp({
  answer = {},
  box = SENT,
  refiles = false,
  to = ["ana@example.com", "leo@example.com"],
}: {
  answer?: {
    code?: number;
    killed?: unknown;
    stderr?: string;
    stdout?: string;
  };
  box?: string | null;
  /** Mail gives the older mail a new row, as a move does. */
  refiles?: boolean;
  to?: string[];
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "mail-app-"));
  mkdirSync(join(root, "MailData"));
  const db = new Database(join(root, "MailData", "Envelope Index"));
  dbs.push(db);
  db.exec(MAIL_STORE_SCHEMA);
  const file = (
    url: string,
    from: string,
    subject: string,
    header: string | null,
    people: string[]
  ) => {
    const idOf = (sql: string, v: string | null) =>
      Number(db.query(sql).run(v).lastInsertRowid);
    const id = Number(
      db
        .query(
          "insert into messages (global_message_id, sender, subject, date_received, mailbox) values (?, ?, ?, 1, ?)"
        )
        .run(
          idOf(
            "insert into message_global_data (message_id_header) values (?)",
            header
          ),
          idOf("insert into addresses (address) values (?)", from),
          idOf("insert into subjects (subject) values (?)", subject),
          idOf("insert into mailboxes (url) values (?)", url)
        ).lastInsertRowid
    );
    for (const p of people) {
      db.query("insert into recipients (message, address) values (?, ?)").run(
        id,
        idOf("insert into addresses (address) values (?)", p)
      );
    }
  };
  // An older mail like the one sent, which never stands for it.
  file(SENT, ME, "Friday", "<old@x>", to);
  file("imap://ACC-1/Work/Clients", "ana@example.com", "Plan", "<plan@x>", [
    ME,
  ]);
  const calls: string[][] = [];
  const read: string[] = [];
  const staging = join(root, "staging");
  const path = mailAppSend({
    addresses: () => [ME],
    confirmMs: 30,
    pollMs: 5,
    root: () => root,
    run: (cmd) => {
      calls.push(cmd.slice(3));
      read.push(...cmd.slice(12).map((p) => readFileSync(p, "utf8")));
      if (box !== null) {
        file(box, ME, "Friday", "<new@x>", to);
      }
      if (refiles) {
        db.run(
          "insert into messages (global_message_id, sender, subject, date_received, mailbox) select global_message_id, sender, subject, 1, mailbox from messages where ROWID = 1"
        );
        db.run(
          "insert into recipients (message, address) select (select max(ROWID) from messages), address from recipients where message = 1"
        );
      }
      return Promise.resolve({
        code: 0,
        killed: null,
        stderr: "",
        stdout: "sent\n",
        ...answer,
      });
    },
    staging,
  });
  return { calls, path, read, staging };
}

test("a new mail goes by Mail with what the card shows, and is named by the copy Mail filed", async () => {
  const m = mailApp();
  expect(await m.path.refusal(mail)).toBeUndefined();
  let handed = 0;
  let body = "";
  expect(
    await m.path
      .send(
        { ...mail, cc: "bo@example.com" },
        "t",
        () => {
          handed += 1;
        },
        (b) => {
          body = b;
        }
      )
      .catch(String)
  ).toContain("may have gone");
  // Bo isn't on the copy Mail filed: a mail to fewer people is not this one.
  expect(handed).toBe(1);
  expect(body).toBe(mail.text);
  expect(m.calls[0]).toEqual([
    ME,
    "Friday",
    mail.text,
    "ana@example.com\nleo@example.com",
    "bo@example.com",
    "",
    "",
    "",
    "",
  ]);
  expect(await mailApp().path.send(mail, "t")).toEqual(["mail:new@x"]);
});

test("a reply names the message Mail holds; one it doesn't hold is refused", async () => {
  const m = mailApp();
  const reply = { ...mail, onMessage: "mail:plan@x" };
  expect(await m.path.refusal(reply)).toBeUndefined();
  await m.path.send(reply, "t");
  expect(m.calls[0]?.slice(5)).toEqual([
    "ACC-1",
    "Work/Clients",
    "2",
    "plan@x",
  ]);
  for (const onMessage of ["mail:gone@x", "mail:42", "whatsapp:x"]) {
    expect(await m.path.refusal({ ...mail, onMessage })).toContain(
      "Mail has no message"
    );
  }
});

test("files keep their names, two of one name included, and are gone after", async () => {
  const m = mailApp();
  const dir = mkdtempSync(join(tmpdir(), "mail-app-file-"));
  const files = ["one", "two"].map((text, i) => {
    const path = join(dir, String(i));
    writeFileSync(path, text);
    return { mime: "application/pdf", name: "Invoice.pdf", path, size: 3 };
  });
  await m.path.send({ ...mail, files }, "t");
  expect(m.read).toEqual(["one", "two"]);
  expect(m.calls[0]?.slice(9).every((p) => p.endsWith("/Invoice.pdf"))).toBe(
    true
  );
  expect(existsSync(m.staging) && readdirSync(m.staging)).toEqual([]);
});

test("what Mail didn't take is not sent; what it can't show as sent may have gone", async () => {
  const failed = async (o: Parameters<typeof mailApp>[0]) =>
    await mailApp(o)
      .path.send(mail, "t")
      .then(
        () => "sent",
        (e: unknown) => (e instanceof Error ? e.message : String(e))
      );
  const denied = mailApp({
    answer: { stdout: "automation_refused\n" },
    box: null,
  });
  let handed = 0;
  await expect(
    denied.path.send(mail, "t", () => {
      handed += 1;
    })
  ).rejects.toMatchObject({
    kind: "not_sent",
    message: "not sent: Life isn’t allowed to use Mail on your computer",
    reason: "mail_automation",
  });
  expect(handed).toBe(0);
  expect(denied.calls).toHaveLength(1);
  expect(
    await failed({
      answer: { stdout: "preparation_failed:unrelated (-1743)" },
      box: null,
    })
  ).toBe("not sent: unrelated (-1743)");
  for (const answer of [
    { code: 1, stderr: "Not authorized. (-1743)" },
    { code: 1, stdout: "automation_refused" },
    { killed: "SIGTERM", stdout: "automation_refused" },
    { stdout: "Not authorized. (-1743)" },
  ]) {
    expect(await failed({ answer, box: null })).toMatch(/^may have gone:/u);
  }
  expect(await failed({ answer: { killed: "SIGTERM" } })).toContain(
    "may have gone"
  );
  expect(await failed({ answer: { stdout: "refused\n" } })).toContain(
    "may have gone"
  );
  // Waiting in the Outbox, or kept as a draft, is not sent.
  for (const box of [
    null,
    "local:///Outbox",
    "imap://ACC-1/Drafts",
    "ews://ACC-1/Outbox",
    "imap://ACC-1/Entw%C3%BCrfe",
  ]) {
    expect(await failed({ box })).toContain("may have gone");
  }
  // Another mail of the same subject, to one person more, is not this one.
  expect(
    await failed({
      to: ["ana@example.com", "leo@example.com", "bo@example.com"],
    })
  ).toContain("may have gone");
});

test("a mail Mail only files again never stands for the one sent", async () => {
  const m = mailApp({ box: null, refiles: true });
  expect(await m.path.send(mail, "t").catch(String)).toContain("may have gone");
});

test("a file that can't be read is not sent, and Mail is never told", async () => {
  const m = mailApp();
  const files = [
    { mime: "application/pdf", name: "a.pdf", path: "/nowhere/a.pdf", size: 3 },
  ];
  expect(await m.path.send({ ...mail, files }, "t").catch(String)).toContain(
    "not sent"
  );
  expect(m.calls).toEqual([]);
  expect(readdirSync(m.staging)).toEqual([]);
});

test("an address Mail doesn't have, a reaction and a malformed address are refused", async () => {
  const { path } = mailApp();
  expect(await path.refusal({ ...mail, from: "x@example.com" })).toContain(
    "isn't one of his"
  );
  expect(await path.refusal({ ...mail, reaction: "👍" })).toBeDefined();
  expect(await path.refusal({ ...mail, to: "Ana" })).toContain("addresses");
});

test("a Google address goes by Gmail, another by Mail; a formatted card never goes by Mail", async () => {
  const went: string[] = [];
  const pathOf = (name: string): SendPath => ({
    block: () => Promise.resolve(undefined),
    holds: () => [],
    limitMs: () => 1,
    refusal: () => Promise.resolve(name),
    send: () => {
      went.push(name);
      return Promise.resolve([name]);
    },
    takes: () => ({
      ...NO_MESSAGE_ACTS,
      file: true,
      ...(name === "gmail" ? { formatting: ["bold"] as const } : {}),
      mentions: false,
      reaction: false,
      reply: true,
    }),
  });
  const google: GoogleAccount[] = [
    { address: "sam@gmail.example", scopes: [], valid: true },
    { address: "out@gmail.example", scopes: [], valid: false },
  ];
  const either = eitherMailSend(pathOf("gmail"), pathOf("mail"), {
    google: () => Promise.resolve(google),
    latestGoogle: () => google,
    mailAddresses: () => [ME, "sam@gmail.example", "out@gmail.example"],
  });
  const routes: [Partial<Outgoing>, string][] = [
    [{ from: "Sam@gmail.example" }, "gmail"],
    [{ from: ME }, "mail"],
    // Signed out of Google, still in Mail.
    [{ from: "out@gmail.example" }, "mail"],
    [{ from: "nobody@example.com" }, "gmail"],
    [{ formatting: ["bold"], from: ME }, "gmail"],
  ];
  for (const [d, by] of routes) {
    expect(await either.refusal({ ...mail, ...d })).toBe(by);
    await either.send({ ...mail, ...d }, "t");
    expect(went.pop()).toBe(by);
  }
  expect(either.takes("ana@example.com", ME).formatting).toBeUndefined();
  expect(
    either.takes("ana@example.com", "sam@gmail.example").formatting
  ).toEqual(["bold"]);
});
