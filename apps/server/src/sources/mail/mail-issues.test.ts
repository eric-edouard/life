import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import type { GogRunner, GoogleAccount } from "../../core/gog";
import { GMAIL_SCOPE } from "../../core/gog";
import { fakeGog, got, HOUR_MS, ME, ok, T0 } from "../../test-data/gmail-fake";
import { MAIL_STORE_SCHEMA } from "../../test-data/store-fixtures";
import {
  accountsGmailBackfilled,
  accountsGmailKnown,
  gmailMessageIds,
  readGmail,
  readSkippedGmail,
} from "./gmail-archive";
import { gmailCopier } from "./gmail-copy";
import { readMail } from "./mail";
import { gmailSource } from "./mail-sources";

const dirs: string[] = [];
const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

afterEach(() => {
  setSystemTime();
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const emlx = (message: string) => {
  const bytes = Buffer.from(message.replaceAll("\n", "\r\n"), "utf8");
  return Buffer.concat([
    Buffer.from(`${bytes.length}\n`),
    bytes,
    Buffer.from('<?xml version="1.0"?><plist><dict/></plist>'),
  ]);
};

const grant = (address: string): GoogleAccount => ({
  address,
  scopes: [GMAIL_SCOPE],
  valid: true,
});

function seedMailStore(opts: {
  accountId: string;
  login?: string;
  messages: {
    body?: string;
    globalId: number;
    header: string | null;
    mailboxId?: number;
    receivedS: number;
    rowid: number;
    senderId?: number;
    subject?: string;
  }[];
  sentFrom?: string;
}) {
  const base = tempDir("mail-issues-");
  const root = join(base, "V10");
  mkdirSync(join(root, "MailData"), { recursive: true });
  const db = new Database(join(root, "MailData", "Envelope Index"));
  db.run(MAIL_STORE_SCHEMA);
  db.run(
    `insert into mailboxes values
      (1, 'imap://${opts.accountId}/INBOX'),
      (2, 'imap://${opts.accountId}/Sent')`
  );
  db.run(
    `insert into addresses values
      (1, 'ana@example.test', 'Ana'),
      (2, '${opts.sentFrom ?? "alias@company.test"}', 'Owner')`
  );
  let subjectId = 1;
  for (const m of opts.messages) {
    db.run("insert into subjects values (?, ?)", [
      subjectId,
      m.subject ?? "The invoice",
    ]);
    db.run("insert into message_global_data values (?, ?, null)", [
      m.globalId,
      m.header,
    ]);
    db.run(
      `insert into messages
        (ROWID, global_message_id, sender, subject_prefix, subject, date_received, mailbox, deleted, conversation_id, list_id_hash, unsubscribe_type)
        values (?, ?, ?, null, ?, ?, ?, 0, ?, 0, null)`,
      [
        m.rowid,
        m.globalId,
        m.senderId ?? 1,
        subjectId,
        m.receivedS,
        m.mailboxId ?? 1,
        m.rowid,
      ]
    );
    if (m.body !== undefined) {
      const box = m.mailboxId === 2 ? "Sent.mbox" : "INBOX.mbox";
      const msgDir = join(
        root,
        opts.accountId,
        box,
        "STORE",
        "Data",
        "1",
        "Messages"
      );
      mkdirSync(msgDir, { recursive: true });
      writeFileSync(
        join(msgDir, `${m.rowid}.emlx`),
        emlx(
          `From: Ana <ana@example.test>\nSubject: ${m.subject ?? "The invoice"}\nContent-Type: text/plain; charset="utf-8"\n\n${m.body}`
        )
      );
    }
    subjectId += 1;
  }
  // Ensure the account has a Sent row so mailAccounts learns its Send-As address.
  db.run(
    `insert into messages
      (ROWID, global_message_id, sender, subject_prefix, subject, date_received, mailbox, deleted, conversation_id, list_id_hash, unsubscribe_type)
      values (9999, 9999, 2, null, 1, 100, 2, 0, 9999, 0, null)`
  );
  db.close();

  const accountsDb = join(base, "Accounts4.sqlite");
  if (opts.login !== undefined && opts.login !== "") {
    const adb = new Database(accountsDb);
    adb.run(
      "create table ZACCOUNT (Z_PK integer primary key, ZIDENTIFIER text, ZACCOUNTDESCRIPTION text, ZUSERNAME text, ZPARENTACCOUNT integer)"
    );
    adb.run("insert into ZACCOUNT values (1, ?, 'Account', ?, null)", [
      opts.accountId,
      opts.login,
    ]);
    adb.close();
  }
  return { accountsDb, root };
}

describe("#1661: cross-source mail deduplication and shared text normalization", () => {
  it("reads a Message-ID held by both Mail and Gmail once, and normalizes extra blank lines identically", async () => {
    const archive = tempDir("gmail-dedup-");
    const g = fakeGog();
    const sharedMid = "shared-1661@mail.example.test";
    const body = "Line one\n\n\n\nLine two   with spaces";
    g.live.set(ME, ["g1"]);
    g.messages.set(
      "g1",
      got("g1", {
        body,
        headers: {
          from: "ana@example.test",
          message_id: `<${sharedMid}>`,
          subject: "The invoice",
          to: ME,
        },
      })
    );
    setSystemTime(T0);
    await gmailCopier({ accounts: () => [ME], archive, run: g.run })();

    const receivedS = Math.floor((T0 - HOUR_MS) / 1000);
    const { accountsDb, root } = seedMailStore({
      accountId: "ICLOUD-1",
      messages: [
        {
          body,
          globalId: 10,
          header: `<${sharedMid}>`,
          receivedS,
          rowid: 1001,
          subject: "The invoice",
        },
        {
          body: "Only in Apple Mail.",
          globalId: 11,
          header: "<only-mail-1661@mail.example.test>",
          receivedS: receivedS + 60,
          rowid: 1002,
          subject: "Separate",
        },
      ],
      sentFrom: "me@icloud.com",
    });

    const since = new Date(T0 - 2 * HOUR_MS);
    const gmailEvents = readGmail(since, undefined, { archive });
    expect(gmailEvents).toHaveLength(1);

    // Without skipMessageIds, both sources normalize extra blank lines to the exact same text.
    const rawMail = readMail(since, undefined, { accountsDb, root });
    expect(rawMail[0]?.text).toBe(gmailEvents[0]?.text);

    // With gmailMessageIds, the shared Message-ID is skipped by Apple Mail; the unique Mail message stays.
    const skipMessageIds = gmailMessageIds(since, undefined, archive, true);
    const dedupedMail = readMail(since, undefined, {
      accountsDb,
      root,
      skipMessageIds,
    });
    expect(dedupedMail.map((e) => e.id)).toEqual([
      "mail:only-mail-1661@mail.example.test",
    ]);
  });
});

describe("#2138: Gmail-first backfill gap, Send-As-only accounts, and new accounts in waits", () => {
  it("leaves an account in Apple Mail while its Gmail backfill cursor is incomplete, then hands it off once done", async () => {
    const archive = tempDir("gmail-backfill-gap-");
    const g = fakeGog();
    g.pages.set(`${ME}|`, { ids: ["p1"], next: "page2" });
    g.pages.set(`${ME}|page2`, { ids: ["p2"] });
    g.messages.set("p1", got("p1")).set("p2", got("p2"));
    const copy = gmailCopier({ accounts: () => [ME], archive, run: g.run });

    setSystemTime(T0);
    await copy();
    // Backfill is still at page 1 (done = 0): accountsGmailBackfilled must not claim the whole account yet.
    expect(accountsGmailBackfilled(archive, true, [grant(ME)])).toEqual([]);

    setSystemTime(T0 + MIN);
    await copy();
    // Backfill finished (done = 1): now Mail can skip the whole account.
    expect(accountsGmailBackfilled(archive, true, [grant(ME)])).toEqual([ME]);
  });

  it("skips a Gmail Send-As-only account in Apple Mail by login, without skipping an iCloud account using that login as Apple ID", () => {
    const receivedS = Math.floor((T0 - HOUR_MS) / 1000);
    const sendAs = seedMailStore({
      accountId: "GMAIL-SENDAS",
      login: ME,
      messages: [
        {
          globalId: 20,
          header: "<sendas@mail.example.test>",
          receivedS,
          rowid: 2001,
        },
      ],
      sentFrom: "alias@company.test",
    });
    expect(
      readMail(new Date(T0 - 2 * HOUR_MS), undefined, {
        accountsDb: sendAs.accountsDb,
        gmailReads: [ME],
        root: sendAs.root,
      })
    ).toEqual([]);

    const icloud = seedMailStore({
      accountId: "ICLOUD-APPLEID",
      login: ME,
      messages: [
        {
          globalId: 21,
          header: "<icloud@mail.example.test>",
          receivedS,
          rowid: 2002,
        },
      ],
      sentFrom: "owner@icloud.com",
    });
    expect(
      readMail(new Date(T0 - 2 * HOUR_MS), undefined, {
        accountsDb: icloud.accountsDb,
        gmailReads: [ME],
        root: icloud.root,
      }).map((e) => e.id)
    ).toEqual(["mail:icloud@mail.example.test"]);
  });

  it("includes newly connected gog accounts in accountsGmailKnown before the archive copies any row", () => {
    const emptyArchive = tempDir("gmail-empty-");
    const newlyConnected = "brand-new@example.test";
    expect(
      accountsGmailKnown(emptyArchive, true, [grant(newlyConnected)])
    ).toEqual([newlyConnected]);
    expect(
      accountsGmailKnown(emptyArchive, false, [grant(newlyConnected)])
    ).toEqual([]);
  });
});

describe("#2588: Gmail junkMail marks messages moved to SPAM or TRASH", () => {
  it("reports Gmail messages labeled SPAM or TRASH as skipped and ignores inbox or errored messages", async () => {
    const archive = tempDir("gmail-junk-");
    const g = fakeGog();
    g.live.set(ME, ["spam1", "trash1", "inbox1", "err1"]);
    g.messages
      .set("spam1", got("spam1"))
      .set("trash1", got("trash1"))
      .set("inbox1", got("inbox1"))
      .set("err1", got("err1"));
    setSystemTime(T0);
    await gmailCopier({ accounts: () => [ME], archive, run: g.run })();

    const labelsById: Record<string, string[]> = {
      inbox1: ["INBOX"],
      spam1: ["SPAM"],
      trash1: ["TRASH"],
    };
    const run: GogRunner = (cmd) => {
      const id = cmd[3] ?? "";
      if (id === "err1") {
        return Promise.resolve({ ...ok, code: 1, stderr: "network error" });
      }
      return Promise.resolve({
        ...ok,
        stdout: JSON.stringify({
          message: { id, labelIds: labelsById[id] ?? [] },
        }),
      });
    };

    const spamId = "gmail:th-spam1/spam1.mid@mail.example.com";
    const trashId = "gmail:th-trash1/trash1.mid@mail.example.com";
    const inboxId = "gmail:th-inbox1/inbox1.mid@mail.example.com";
    const errId = "gmail:th-err1/err1.mid@mail.example.com";

    expect(gmailSource.junkMail?.idOfMessage(spamId)).toBe(spamId);
    const skipped = await readSkippedGmail(
      [spamId, trashId, inboxId, errId, "mail:ignored@example.test"],
      { archive, run }
    );
    expect([...skipped].sort()).toEqual([spamId, trashId].sort());
  });

  it("caps calls per run, bails out on consecutive failures, and stops when the wall-clock budget expires", async () => {
    const archive = tempDir("gmail-junk-bounds-");
    const g = fakeGog();
    const ids = Array.from({ length: 25 }, (_, i) => `m${i}`);
    g.live.set(ME, ids);
    for (const id of ids) {
      g.messages.set(id, got(id));
    }
    setSystemTime(T0);
    await gmailCopier({ accounts: () => [ME], archive, run: g.run })();
    const gmailIds = ids.map(
      (id) => `gmail:th-${id}/${id}.mid@mail.example.com`
    );

    // Per-run cap: 25 targets stops at 20 gog calls and passes --format=metadata.
    let capCalls = 0;
    const seenArgs: string[][] = [];
    const capSkipped = await readSkippedGmail(gmailIds, {
      archive,
      run: (cmd) => {
        capCalls += 1;
        seenArgs.push(cmd);
        return Promise.resolve({
          ...ok,
          stdout: JSON.stringify({ message: { labelIds: ["SPAM"] } }),
        });
      },
    });
    expect(capCalls).toBe(20);
    expect(capSkipped.size).toBe(20);
    expect(seenArgs[0]).toContain("--format=metadata");

    // Consecutive-failure bail-out: stops after 3 failures instead of trying all remaining messages.
    let failCalls = 0;
    const failSkipped = await readSkippedGmail(gmailIds.slice(0, 6), {
      archive,
      run: () => {
        failCalls += 1;
        return Promise.resolve({ ...ok, code: 1, stderr: "offline" });
      },
    });
    expect(failCalls).toBe(3);
    expect(failSkipped.size).toBe(0);

    // Wall-clock budget: once 15s elapses, no further gog calls run and each timeout is clamped to remaining budget.
    let budgetCalls = 0;
    const timeouts: number[] = [];
    setSystemTime(T0);
    await readSkippedGmail(gmailIds.slice(0, 5), {
      archive,
      run: (_cmd, o) => {
        budgetCalls += 1;
        timeouts.push(o.timeout);
        setSystemTime(T0 + 16_000);
        return Promise.resolve({
          ...ok,
          stdout: JSON.stringify({ message: { labelIds: ["INBOX"] } }),
        });
      },
    });
    expect(budgetCalls).toBe(1);
    expect(timeouts[0]).toBeLessThanOrEqual(15_000);
  });
});
