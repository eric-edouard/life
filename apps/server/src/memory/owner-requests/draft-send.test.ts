import { describe, expect, mock, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { logEvents, logFileOf } from "../../core/log";
import { notDeleted, notSent } from "../../core/refused";
import type { SourceEvent } from "../../records/source";
import type { Outgoing, SendPath } from "../../sources/shared/chat-contract";
import { NO_MESSAGE_ACTS } from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import {
  ana,
  draftSourceLine,
  fileWith,
  hi,
  NOW,
  SINCE,
  source,
  useSendnetBridge as setupSendnetBridge,
} from "../../test-data/draft-sources";
import type { StoredDraft } from "../asks/draft";
import { cursorAt } from "../asks/draft";
import { resolveDraft } from "./draft-ask";
import { sendDraft } from "./draft-send";
import { unsendDraft, unsendLineOf } from "./draft-unsend";
import { SEND_FILES_DIR, sweepSendFiles } from "./send-files";

setupSendnetBridge();

const mustSend = (d: Descriptor): SendPath => {
  if (!d.send) {
    throw new Error("missing send path");
  }
  return d.send;
};

test("a draft to copy is never sent, even once its bridge is back", async () => {
  const sent: unknown[] = [];
  const back = source(
    "elsewhere",
    [draftSourceLine("!ana:life.local", "Test Ana")],
    false,
    () => Promise.resolve(undefined),
    (...a) => {
      sent.push(a);
      return Promise.resolve(["$sent"]);
    }
  );
  const stored = await resolveDraft(
    { channel: "elsewhere", text: hi, to: "Test Ana" },
    NOW,
    [back]
  );
  const online: Descriptor = {
    ...back,
    send: { ...mustSend(back), block: () => Promise.resolve(undefined) },
  };
  await expect(
    sendDraft(
      stored,
      "dec_000000000009",
      { isChatChecked: true, since: SINCE },
      [online]
    )
  ).rejects.toThrow("his to copy");
  expect(sent).toHaveLength(0);
});

test("the send reads the file again, and sends only the bytes he saw: a file changed since, or gone, sends nothing", async () => {
  const sent: Parameters<SendPath["send"]>[] = [];
  const texts: string[] = [];
  const net = source(
    "sendnet",
    [ana()],
    false,
    () => Promise.resolve(undefined),
    (...a) => {
      sent.push(a);
      texts.push(
        ...(a[0].files ?? []).map((f) => readFileSync(f.path, "utf-8"))
      );
      return Promise.resolve(["$sent"]);
    }
  );
  const { dir, path } = fileWith("lunch menu");
  const second = fileWith("the bill", "bill.txt");
  const stored = await resolveDraft(
    {
      channel: "sendnet",
      files: [path, second.path],
      text: hi,
      to: "Test Ana",
    },
    NOW,
    [net]
  );
  expect(
    await sendDraft(
      stored,
      "dec_000000000001",
      { isChatChecked: true, since: SINCE },
      [net]
    )
  ).toEqual(["$sent"]);
  expect(sent[0]?.[0]).toMatchObject({
    chat: "!ana:life.local",
    files: [
      { mime: "text/plain", name: "menu.txt" },
      { mime: "text/plain", name: "bill.txt" },
    ],
    text: hi,
  });
  expect(texts).toEqual(["lunch menu", "the bill"]);
  expect(sent[0]?.[1]).toBe("dec_000000000001");
  // Either file changed sends nothing: the second here.
  writeFileSync(second.path, "another bill");
  await expect(
    sendDraft(
      stored,
      "dec_000000000002",
      { isChatChecked: true, since: SINCE },
      [net]
    )
  ).rejects.toThrow("not sent: the file changed since the card was asked");
  rmSync(second.path);
  await expect(
    sendDraft(
      stored,
      "dec_000000000003",
      { isChatChecked: true, since: SINCE },
      [net]
    )
  ).rejects.toThrow("not sent: the file is gone");
  expect(sent).toHaveLength(1);
  rmSync(dir, { force: true, recursive: true });
  rmSync(second.dir, { force: true, recursive: true });
});

test("the chat's refusal is asked again at the send; a stored draft without a chat sends nothing", async () => {
  let refuse: string | undefined;
  let sends = 0;
  const net = source(
    "sendnet",
    [ana()],
    false,
    () => Promise.resolve(refuse),
    () => {
      sends += 1;
      return Promise.resolve(["$ev"]);
    }
  );
  const stored = await resolveDraft(
    { channel: "sendnet", text: hi, to: "Test Ana" },
    NOW,
    [net]
  );
  refuse = "this chat takes no replies";
  await expect(
    sendDraft(
      stored,
      "dec_000000000004",
      { isChatChecked: true, since: SINCE },
      [net]
    )
  ).rejects.toThrow("not sent: this chat takes no replies");
  // A card asked before a reaction had to be one emoji reads, and sends nothing.
  refuse = undefined;
  await expect(
    sendDraft(
      { ...stored, onMessage: ana().id, reaction: "OK", text: undefined },
      "dec_000000000006",
      { isChatChecked: true, since: SINCE },
      [net]
    )
  ).rejects.toThrow("not sent: a reaction is one emoji");
  expect(sends).toBe(0);
  const { chat: _, ...asked } = stored;
  await expect(
    sendDraft(
      asked,
      "dec_000000000005",
      { isChatChecked: true, since: SINCE },
      [net]
    )
  ).rejects.toThrow("no chat to send into");
});

test("a message in the chat since the card (theirs or his own) sends nothing; one before it does not; steps come in order; mail skips the check", async () => {
  const asked = new Date("2026-11-18T09:00:00.000Z");
  const at = (iso: string, fromMe = false): SourceEvent => ({
    ...ana(),
    at: iso,
    fromMe,
    id: iso,
  });
  const steps: string[] = [];
  const sent: string[] = [];
  const net = (events: SourceEvent[]) =>
    source(
      "sendnet",
      events,
      false,
      () => Promise.resolve(undefined),
      (_d, _txn, handed) => {
        handed?.();
        sent.push("went");
        return Promise.resolve(["$ev"]);
      }
    );
  const stored = await resolveDraft(
    { channel: "sendnet", text: hi, to: "Test Ana" },
    NOW,
    [net([ana()])]
  );
  const opts = {
    isChatChecked: true,
    onStep: (x: string) => steps.push(x),
    since: cursorAt(asked),
  };
  for (const late of [
    at("2026-11-18T09:05:00.000Z"),
    at("2026-11-18T09:05:00.000Z", true),
  ]) {
    await expect(sendDraft(stored, "t1", opts, [net([late])])).rejects.toThrow(
      "not sent: someone wrote in"
    );
  }
  expect(sent).toEqual([]);
  expect(steps).toEqual([]);
  const old = { ...stored, to: "Test Ana (WA) (1@s.whatsapp.net)" }; // Regression case recipient-cleaned-everywhere: the refusal carries the message it found, by its chat's name even from a draft stored with a bridge tag and account id.
  const refusal = await sendDraft(old, "t3", opts, [
    net([at("2026-11-18T09:05:00.000Z")]),
  ]).catch((e: unknown) => e);
  expect(refusal).toMatchObject({
    message: "not sent: someone wrote in Test Ana since this draft was written",
    wrote: { at: "2026-11-18T09:05:00.000Z", by: "Test Ana" },
  });
  expect(
    await sendDraft(stored, "t2", opts, [net([at("2026-11-18T08:59:00.000Z")])])
  ).toEqual(["$ev"]);
  expect(steps).toEqual(["chat_checked", "handed", "confirmed"]);
  // After his last attempt that went nowhere, only what is newer blocks.
  expect(
    await sendDraft(
      stored,
      "t3",
      { isChatChecked: true, since: cursorAt("2026-11-18T09:10:00.000Z") },
      [net([at("2026-11-18T09:05:00.000Z")])]
    )
  ).toEqual(["$ev"]);
});

test.each(["before the first check", "between two bubbles"] as const)(
  "own-file-lands-mid-send: his earlier file, known by its network id at the start, lands in the chat %s: it is still his own, and every bubble goes; someone else's message there still stops the send",
  async (when) => {
    const run = async (lands: SourceEvent) => {
      const events: SourceEvent[] = [];
      const sent: string[] = [];
      const land = () => {
        if (events.length === 0) {
          events.push(lands);
        }
      };
      const net = source(
        "sendnet",
        events,
        false,
        () => {
          if (when === "before the first check") {
            land();
          }
          return Promise.resolve(undefined);
        },
        (d, txn, handed) => {
          handed?.([txn], true);
          sent.push(d.text ?? "");
          land();
          return Promise.resolve([txn]);
        }
      );
      // The bridge names the file's message only once it is uploaded.
      Object.assign(net.send ?? {}, {
        messageIdOf: (_chat: string, id: string) =>
          id === "$film" && events.length > 0 ? "sendnet:film" : id,
      });
      const stored = await resolveDraft(
        { bubbles: ["One", "Two"], channel: "sendnet", to: "Test Ana" },
        NOW,
        [source("sendnet", [ana()])]
      );
      const done = await sendDraft(
        stored,
        "t1",
        { isChatChecked: true, ownIds: new Set(["$film"]), since: SINCE },
        [net]
      ).catch(String);
      return { done, sent };
    };
    const late = { ...ana(), at: "2026-11-18T10:00:00.000Z" };
    expect(await run({ ...late, fromMe: true, id: "sendnet:film" })).toEqual({
      done: ["t1.b0", "t1.b1"],
      sent: ["One", "Two"],
    });
    const theirs = await run({ ...late, fromMe: false, id: "sendnet:other" });
    expect(theirs.done).toContain("not sent");
    expect(theirs.done).toContain("Test Ana");
    expect(theirs.sent).toEqual(when === "between two bubbles" ? ["One"] : []);
  },
  20_000
);

test("a send that can never go says so: the file gone, the chat's refusal, a channel that is off", async () => {
  const net = source("sendnet", [ana()], false, () =>
    Promise.resolve(undefined)
  );
  const stored = await resolveDraft(
    { channel: "sendnet", text: hi, to: "Test Ana" },
    NOW,
    [net]
  );
  const off = await sendDraft(
    stored,
    "t",
    { isChatChecked: true, since: SINCE },
    []
  ).catch((e: unknown) => e);
  expect(off).toMatchObject({ canRetry: false });
  const blocked = source("sendnet", [ana()], false);
  blocked.send = {
    ...mustSend(blocked),
    block: () => Promise.resolve("the bridge is down"),
  };
  const later = await sendDraft(
    stored,
    "t",
    { isChatChecked: true, since: SINCE },
    [blocked]
  ).catch((e: unknown) => e);
  expect(later).toMatchObject({
    canRetry: undefined,
    message: "not sent: the bridge is down",
  });
});

// 19 Nov 2026 (review A, B4): the archive read throwing (busy) was stored as a raw error, read as "may have gone".
test("a failure before the hand-off is not sent, whatever it says: the archive's read throwing sends nothing", async () => {
  const send = mock(() => Promise.resolve(["$ev"]));
  const net = source("sendnet", [ana()], false, undefined, send);
  const stored = await resolveDraft(
    { channel: "sendnet", text: hi, to: "Test Ana" },
    NOW,
    [net]
  );
  Object.assign(net, {
    read: () => {
      throw new Error("database is locked");
    },
  });
  const failed = await sendDraft(
    stored,
    "t",
    { isChatChecked: true, since: SINCE },
    [net]
  ).catch((e: unknown) => e);
  expect(failed instanceof Error ? failed.message : "").toContain(
    "not sent: sendnet can't be read now"
  );
  expect(send).not.toHaveBeenCalled();
});

test("each try of a send is one `draft.send` line: its outcome and channel, never the chat or the error's words", async () => {
  const day = logFileOf(clock().toISOString());
  const before = logEvents(day, "draft.send").length;
  const sent = source("sendnet", [ana()], false);
  const stored = await resolveDraft(
    { channel: "sendnet", text: hi, to: "Test Ana" },
    NOW,
    [sent]
  );
  await sendDraft(stored, "dec_a", { isChatChecked: true, since: SINCE }, [
    sent,
  ]);
  const lost = source("sendnet", [ana()], false, undefined, () =>
    Promise.reject(new Error("bridge went quiet"))
  );
  await sendDraft(stored, "dec_b", { isChatChecked: true, since: SINCE }, [
    lost,
  ]).catch(() => null);
  await sendDraft(
    stored,
    "dec_c",
    { isChatChecked: true, since: SINCE },
    []
  ).catch(() => null);
  const lines = logEvents(day, "draft.send").slice(before);
  expect(lines).toMatchObject([
    { channel: "sendnet", id: "dec_a", ok: true, outcome: "sent" },
    { id: "dec_b", ok: false, outcome: "may have gone" },
    { id: "dec_c", ok: false, outcome: "not sent" },
  ]);
  expect(JSON.stringify(lines)).not.toContain("Ana");
});

test("Undo of a send: only a path that deletes, inside the window it says; a path that can't (iMessage, mail) offers none and nothing is tried", async () => {
  const deleted: string[] = [];
  const base = source("telegram", []);
  const deleting: Descriptor = {
    ...base,
    send: {
      ...mustSend(base),
      unsend: (_chat: string, id: string) => {
        deleted.push(id);
        return Promise.resolve();
      },
      unsendLine: (_chat: string, sentAt: string, now: Date) =>
        now.getTime() - Date.parse(sentAt) < 60_000
          ? "Deleted for both"
          : undefined,
    },
  };
  const d = {
    channel: "telegram",
    chat: "!ana",
    text: "hi",
    to: "Ana",
  } as StoredDraft;
  const at = clock().toISOString();
  expect(unsendLineOf(d, at, clock(), [deleting])).toBe("Deleted for both");
  expect(unsendLineOf(d, at, clock(), [base])).toBeUndefined();
  const old = new Date(clock().getTime() - 120_000).toISOString();
  expect(unsendLineOf(d, old, clock(), [deleting])).toBeUndefined();
  await expect(
    unsendDraft(d, { eventIds: ["ev1"], sentAt: old }, [deleting])
  ).rejects.toThrow("not deleted");
  await expect(
    unsendDraft(d, { eventIds: ["ev1"], sentAt: at }, [base])
  ).rejects.toThrow("not deleted");
  expect(deleted).toEqual([]);
  await unsendDraft(d, { eventIds: ["ev1"], sentAt: at }, [deleting]);
  expect(deleted).toEqual(["ev1"]);
  // A draft sent as several messages: each deleted, the last first.
  await unsendDraft(d, { eventIds: ["ev2", "ev3"], sentAt: at }, [deleting]);
  expect(deleted).toEqual(["ev1", "ev3", "ev2"]);
  // A delete failing partway says how many parts went: the first, the card's message, stays.
  const partly: Descriptor = {
    ...deleting,
    send: {
      ...mustSend(deleting),
      unsend: (_chat: string, id: string) =>
        id === "ev4"
          ? Promise.reject(notDeleted("too old"))
          : Promise.resolve(),
    },
  };
  const recorded: string[][] = [];
  const parts = {
    eventIds: ["ev4", "ev5", "ev6"],
    onDeleted: (ids: string[]) => {
      recorded.push(ids);
      return Promise.resolve();
    },
    sentAt: at,
  };
  await expect(unsendDraft(d, parts, [partly])).rejects.toThrow(
    "not deleted: too old (2 of its 3 parts were deleted)"
  );
  // Every part deleted so far is handed back to be recorded, and a retry deletes only what is left.
  expect(recorded).toEqual([["ev6", "ev5"]]);
  const retried: string[] = [];
  const again: Descriptor = {
    ...deleting,
    send: {
      ...mustSend(deleting),
      unsend: (_chat: string, id: string) => {
        retried.push(id);
        return Promise.resolve();
      },
    },
  };
  await unsendDraft(d, { ...parts, deleted: recorded[0] }, [again]);
  expect(retried).toEqual(["ev4"]);
  // Done, every part is recorded too: an Undo failing after the delete never deletes them again.
  expect(recorded.at(-1)?.toSorted()).toEqual(["ev4", "ev5", "ev6"]);
});

const sendFolders = () =>
  existsSync(SEND_FILES_DIR) ? readdirSync(SEND_FILES_DIR) : [];

test("send-clones: what goes is a private copy, checked: the file changing mid-send changes nothing, and no copy outlives the send, sent, failed or refused", async () => {
  const { dir, path } = fileWith("lunch menu");
  let outcome: () => Promise<string[]> = () => Promise.resolve(["$sent"]);
  const read: string[] = [];
  const net = source(
    "sendnet",
    [ana()],
    false,
    () => Promise.resolve(undefined),
    (d) => {
      writeFileSync(path, "swapped mid-send");
      const [f] = d.files ?? [];
      read.push(readFileSync(f?.path ?? "", "utf-8"));
      expect(f?.path).not.toBe(path);
      expect(sendFolders()).toHaveLength(1);
      return outcome();
    }
  );
  const stored = await resolveDraft(
    { channel: "sendnet", files: [path], to: "Test Ana" },
    NOW,
    [net]
  );
  const go = () => {
    writeFileSync(path, "lunch menu");
    return sendDraft(
      stored,
      "dec_000000000040",
      { isChatChecked: true, since: SINCE },
      [net]
    );
  };
  await go();
  expect(sendFolders()).toEqual([]);
  outcome = () => Promise.reject(new Error("may have gone: read the chat"));
  await expect(go()).rejects.toThrow("may have gone");
  expect(sendFolders()).toEqual([]);
  expect(read).toEqual(["lunch menu", "lunch menu"]);
  // Refused before the hand-over: someone wrote since.
  await expect(
    sendDraft(
      stored,
      "dec_000000000041",
      { isChatChecked: true, since: cursorAt("2020-01-01T00:00:00.000Z") },
      [net]
    )
  ).rejects.toThrow("not sent");
  expect(sendFolders()).toEqual([]);
  rmSync(dir, { force: true, recursive: true });
});

test("a file that can't be read is never called gone, and he may try again", async () => {
  const { dir, path } = fileWith("lunch menu");
  const net = source("sendnet", [ana()], false, () =>
    Promise.resolve(undefined)
  );
  const stored = await resolveDraft(
    { channel: "sendnet", files: [path], to: "Test Ana" },
    NOW,
    [net]
  );
  chmodSync(path, 0o000);
  const e = await sendDraft(
    stored,
    "dec_000000000042",
    { isChatChecked: true, since: SINCE },
    [net]
  ).catch((error: unknown) => error);
  expect(e).toMatchObject({
    canRetry: undefined,
    message: "not sent: the file couldn't be read (EACCES)",
  });
  expect(sendFolders()).toEqual([]);
  chmodSync(path, 0o600);
  rmSync(dir, { force: true, recursive: true });
});

test("a crashed send's copies are swept; a running send's stay", () => {
  // No process has this id.
  const crashed = join(SEND_FILES_DIR, "99999999-crashed");
  const running = join(SEND_FILES_DIR, `${process.pid}-running`);
  const ancient = join(SEND_FILES_DIR, `${process.pid}-ancient`);
  for (const folder of [crashed, running, ancient]) {
    mkdirSync(join(folder, "0"), { recursive: true });
    writeFileSync(join(folder, "0", "film.mp4"), "film");
  }
  // Older than any send: its process id is another program's now.
  const old = new Date(clock().getTime() - 8 * 86_400_000);
  utimesSync(ancient, old, old);
  expect(sweepSendFiles()).toBe(2);
  expect(sendFolders()).toEqual([`${process.pid}-running`]);
  rmSync(SEND_FILES_DIR, { recursive: true });
  expect(sweepSendFiles()).toBe(0);
});

describe("email thread pre-send check (someone wrote since)", () => {
  const mailEvent = (overrides: Partial<SourceEvent>): SourceEvent => ({
    at: "2026-11-18T08:00:00.000Z",
    chat: "thread-1",
    chatName: "Project plan",
    fromMe: false,
    id: "mail:orig@example.com",
    sender: "ana@example.com",
    source: "gmail",
    text: "Project plan\nCan we meet Friday?",
    ...overrides,
  });

  const mailSourceOf = (
    events: SourceEvent[],
    sent: Outgoing[],
    opts?: { failRead?: boolean; useMessageAt?: boolean }
  ): Descriptor => ({
    ...source("gmail", events),
    kind: "mail",
    label: "Gmail",
    ...(opts?.useMessageAt === true
      ? {
          messageAt: (id: string) => {
            const e = events.find((x) => x.id === id);
            return e ? { first: e.at, last: e.at } : undefined;
          },
        }
      : {}),
    name: "gmail",
    read: (since: Date, before?: Date) => {
      if (opts?.failRead === true) {
        throw new Error("gmail archive unavailable");
      }
      return events.filter(
        (e) =>
          Date.parse(e.at) >= since.getTime() &&
          (before === undefined || Date.parse(e.at) <= before.getTime())
      );
    },
    send: {
      block: () => Promise.resolve(undefined),
      holds: () => [],
      limitMs: () => 45_000,
      refusal: () => Promise.resolve(undefined),
      send: (d: Outgoing) => {
        sent.push(d);
        return Promise.resolve(["gmail:sent-1"]);
      },
      takes: () => ({
        ...NO_MESSAGE_ACTS,
        file: true,
        mentions: false,
        reaction: false,
        reply: true,
      }),
    },
  });

  const replyDraft: StoredDraft = {
    channel: "gmail",
    from: "me@example.com",
    onMessage: "mail:orig@example.com",
    subject: "Re: Project plan",
    text: "Friday works.",
    to: "ana@example.com",
  };

  test("a refused Gmail lookup keeps the draft retryable and never reaches the handoff", async () => {
    const sent: Outgoing[] = [];
    const mail = mailSourceOf([], sent);
    const refusal = notSent("Sign in with Google again for me@example.com", {
      reason: "google_sign_in",
    });
    if (!mail.send) throw new Error("Missing test send path");
    mail.send.refusal = () => Promise.resolve(refusal);
    await expect(
      sendDraft(
        replyDraft,
        "dec_mail_refused",
        { isChatChecked: false, since: SINCE },
        [mail]
      )
    ).rejects.toBe(refusal);
    expect(sent).toEqual([]);
  });

  test("refuses a checked mail reply when someone wrote in the same thread since", async () => {
    const sent: Outgoing[] = [];
    const mail = mailSourceOf(
      [
        mailEvent({}),
        mailEvent({
          at: "2026-11-18T09:05:00.000Z",
          id: "mail:newer@example.com",
          text: "Project plan\nActually let's move to Monday.",
        }),
      ],
      sent,
      { useMessageAt: true }
    );
    const err = await sendDraft(
      replyDraft,
      "dec_mail_1",
      { isChatChecked: true, since: SINCE },
      [mail]
    ).catch((e: unknown) => e);
    expect(err instanceof Error ? err.message : "").toContain(
      "not sent: someone wrote in ana@example.com"
    );
    expect(err).toMatchObject({
      wrote: {
        at: "2026-11-18T09:05:00.000Z",
        id: "mail:newer@example.com",
      },
    });
    expect(sent).toEqual([]);
  });

  test("fails closed when the mail source cannot be read or onMessage is missing", async () => {
    const sent: Outgoing[] = [];
    const unreadable = mailSourceOf([mailEvent({})], sent, { failRead: true });
    await expect(
      sendDraft(
        replyDraft,
        "dec_mail_2",
        { isChatChecked: true, since: SINCE },
        [unreadable]
      )
    ).rejects.toThrow("not sent: Gmail can't be read now");

    const missing = mailSourceOf([], sent, { useMessageAt: true });
    await expect(
      sendDraft(
        replyDraft,
        "dec_mail_3",
        { isChatChecked: true, since: SINCE },
        [missing]
      )
    ).rejects.toThrow("not sent: Gmail can't be read now");
    expect(sent).toEqual([]);
  });

  test("allows a mail reply when only another thread has newer mail, when unchecked (owner's words), or for a new email without onMessage", async () => {
    const sent: Outgoing[] = [];
    const otherThread = mailSourceOf(
      [
        mailEvent({}),
        mailEvent({
          at: "2026-11-18T09:05:00.000Z",
          chat: "thread-2",
          id: "mail:other-thread@example.com",
          text: "Unrelated\nHello",
        }),
      ],
      sent,
      { useMessageAt: true }
    );
    await expect(
      sendDraft(
        replyDraft,
        "dec_mail_4",
        { isChatChecked: true, since: SINCE },
        [otherThread]
      )
    ).resolves.toEqual(["gmail:sent-1"]);

    // Owner's own words (isChatChecked: false) send even when someone wrote in the same thread.
    const sameThreadNewer = mailSourceOf(
      [
        mailEvent({}),
        mailEvent({
          at: "2026-11-18T09:05:00.000Z",
          id: "mail:newer2@example.com",
          text: "Project plan\nNewer message",
        }),
      ],
      sent,
      { useMessageAt: true }
    );
    await expect(
      sendDraft(
        replyDraft,
        "dec_mail_5",
        { isChatChecked: false, since: SINCE },
        [sameThreadNewer]
      )
    ).resolves.toEqual(["gmail:sent-1"]);

    // Brand-new email (no onMessage) sends without thread check.
    const newMail: StoredDraft = {
      channel: "gmail",
      from: "me@example.com",
      subject: "Fresh topic",
      text: "Hello Ana",
      to: "ana@example.com",
    };
    await expect(
      sendDraft(newMail, "dec_mail_6", { isChatChecked: true, since: SINCE }, [
        sameThreadNewer,
      ])
    ).resolves.toEqual(["gmail:sent-1"]);
    expect(sent).toHaveLength(3);
  });
});
