import { expect, mock, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";

import { clock } from "../../core/clock";
import { logEvents, logFileOf } from "../../core/log";
import { notDeleted } from "../../core/refused";
import type { SourceEvent } from "../../records/source";
import type { Descriptor, SendPath } from "../../sources/shared/contract";
import {
  ana,
  draftSourceLine,
  fileWith,
  hi,
  NOW,
  SINCE,
  source,
  useSendnetBridge,
} from "../../test-data/draft-sources";
import type { StoredDraft } from "../asks/draft";
import { cursorAt } from "../asks/draft";
import { resolveDraft } from "./draft-ask";
import { sendDraft } from "./draft-send";
import { unsendDraft, unsendLineOf } from "./draft-unsend";

useSendnetBridge();

test("a draft to copy is never sent, even once its bridge is back", async () => {
  const sent: unknown[] = [];
  const back = source(
    "elsewhere",
    [draftSourceLine("!ana:life.local", "Test Ana")],
    false,
    async () => undefined,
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
  const online = {
    ...back,
    send: { ...back.send, block: async () => undefined },
  } as Descriptor;
  await expect(
    sendDraft(stored, "dec_000000000009", { since: SINCE }, [online])
  ).rejects.toThrow("his to copy");
  expect(sent).toHaveLength(0);
});

test("the send reads the file again, and sends only the bytes he saw: a file changed since, or gone, sends nothing", async () => {
  const sent: Parameters<SendPath["send"]>[] = [];
  const net = source(
    "sendnet",
    [ana()],
    false,
    async () => undefined,
    (...a) => {
      sent.push(a);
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
    await sendDraft(stored, "dec_000000000001", { since: SINCE }, [net])
  ).toEqual(["$sent"]);
  expect(sent[0]?.[0]).toMatchObject({
    chat: "!ana:life.local",
    files: [
      { mime: "text/plain", name: "menu.txt" },
      { mime: "text/plain", name: "bill.txt" },
    ],
    text: hi,
  });
  expect(new TextDecoder().decode(sent[0]?.[0].files?.[1]?.bytes)).toBe(
    "the bill"
  );
  expect(sent[0]?.[1]).toBe("dec_000000000001");
  // Either file changed sends nothing: the second here.
  writeFileSync(second.path, "another bill");
  await expect(
    sendDraft(stored, "dec_000000000002", { since: SINCE }, [net])
  ).rejects.toThrow("not sent: the file changed since the card was asked");
  rmSync(second.path);
  await expect(
    sendDraft(stored, "dec_000000000003", { since: SINCE }, [net])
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
    async () => refuse,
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
    sendDraft(stored, "dec_000000000004", { since: SINCE }, [net])
  ).rejects.toThrow("not sent: this chat takes no replies");
  // A card asked before a reaction had to be one emoji reads, and sends nothing.
  refuse = undefined;
  await expect(
    sendDraft(
      { ...stored, onMessage: ana().id, reaction: "OK", text: undefined },
      "dec_000000000006",
      { since: SINCE },
      [net]
    )
  ).rejects.toThrow("not sent: a reaction is one emoji");
  expect(sends).toBe(0);
  const { chat: _, ...asked } = stored;
  await expect(
    sendDraft(asked, "dec_000000000005", { since: SINCE }, [net])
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
      async () => undefined,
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
  const opts = { onStep: (x: string) => steps.push(x), since: cursorAt(asked) };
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
    message: "not sent: someone wrote in Test Ana since this card was asked",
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
      { since: cursorAt("2026-11-18T09:10:00.000Z") },
      [net([at("2026-11-18T09:05:00.000Z")])]
    )
  ).toEqual(["$ev"]);
});

test("a send that can never go says so: the file gone, the chat's refusal, a channel that is off", async () => {
  const net = source("sendnet", [ana()], false, async () => undefined);
  const stored = await resolveDraft(
    { channel: "sendnet", text: hi, to: "Test Ana" },
    NOW,
    [net]
  );
  const off = await sendDraft(stored, "t", { since: SINCE }, []).catch(
    (e: unknown) => e
  );
  expect(off).toMatchObject({ canRetry: false });
  const blocked = source("sendnet", [ana()], false);
  blocked.send = {
    ...(blocked.send as SendPath),
    block: async () => "the bridge is down",
  };
  const later = await sendDraft(stored, "t", { since: SINCE }, [blocked]).catch(
    (e: unknown) => e
  );
  expect(later).toMatchObject({
    canRetry: undefined,
    message: "not sent: the bridge is down",
  });
});

// 19 Nov 2026 (review A, B4): the archive read throwing (busy) was stored as a raw error, read as "may have gone".
test("a failure before the hand-off is not sent, whatever it says: the archive's read throwing sends nothing", async () => {
  const send = mock(async () => ["$ev"]);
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
  const failed = (await sendDraft(stored, "t", { since: SINCE }, [net]).catch(
    (e: unknown) => e
  )) as Error;
  expect(failed.message).toContain("not sent: sendnet can't be read now");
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
  await sendDraft(stored, "dec_a", { since: SINCE }, [sent]);
  const lost = source("sendnet", [ana()], false, undefined, () =>
    Promise.reject(new Error("bridge went quiet"))
  );
  await sendDraft(stored, "dec_b", { since: SINCE }, [lost]).catch(() => null);
  await sendDraft(stored, "dec_c", { since: SINCE }, []).catch(() => null);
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
  const deleting = {
    ...base,
    send: {
      ...base.send,
      unsend: (_chat: string, id: string) => {
        deleted.push(id);
        return Promise.resolve();
      },
      unsendLine: (_chat: string, sentAt: string, now: Date) =>
        now.getTime() - Date.parse(sentAt) < 60_000
          ? "Deleted for both"
          : undefined,
    } as SendPath,
  } as Descriptor;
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
  const partly = {
    ...deleting,
    send: {
      ...deleting.send,
      unsend: (_chat: string, id: string) =>
        id === "ev4"
          ? Promise.reject(notDeleted("too old"))
          : Promise.resolve(),
    } as SendPath,
  } as Descriptor;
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
  const again = {
    ...deleting,
    send: {
      ...deleting.send,
      unsend: (_chat: string, id: string) => {
        retried.push(id);
        return Promise.resolve();
      },
    } as SendPath,
  } as Descriptor;
  await unsendDraft(d, { ...parts, deleted: recorded[0] }, [again]);
  expect(retried).toEqual(["ev4"]);
  // Done, every part is recorded too: an Undo failing after the delete never deletes them again.
  expect(recorded.at(-1)?.toSorted()).toEqual(["ev4", "ev5", "ev6"]);
});
