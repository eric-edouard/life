import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import type { SourceEvent } from "../../records/source";
import { openStore, storeFiles } from "../../sources/voice-server/voice-store";
import { readWakingSender } from "./read-waking-sender";

// Who sent what woke a matter: only someone he knows, read from the message or the settled turn. Made-up people.

const messageById = await import("../units/message-by-id");

afterEach(() => {
  mock.restore();
  for (const x of ["", "-wal", "-shm"]) {
    rmSync(`${storeFiles().file}${x}`, { force: true });
  }
});

const KNOWN = "person:test-ana";
const GUESS = "person:test-guess";
const PHONE = "+15550100";
const at = "2026-12-20T10:00:00.000Z";

/** A phone number is hers only as WhatsApp wrote it, as his directory resolves handles. */
const people = {
  isGuess: (ref: string) => ref === GUESS,
  isKnownWriter: (ref: string) => ref.startsWith("person:"),
  refOf: (ref: string, from?: string) => {
    if (ref === `unknown:${PHONE}`) {
      return from === "whatsapp" ? KNOWN : ref;
    }
    return ref === "unknown:Guess" ? GUESS : ref;
  },
  resolve: (name: string) => (name === "test-ana" ? KNOWN : null),
} as unknown as Parameters<typeof readWakingSender>[1];

const messageFrom = (over: Partial<SourceEvent>) =>
  spyOn(messageById, "readMessageById").mockReturnValue({
    event: {
      at,
      chat: "chat-1",
      fromMe: false,
      id: "m1",
      sender: PHONE,
      source: "whatsapp",
      text: "Call the lawyer",
      ...over,
    },
    found: true,
    kind: "message",
  });

test("waking-sender-phone: a phone number resolves with the source it was written in, with its chat and stored time", () => {
  messageFrom({});
  expect(readWakingSender("msg:whatsapp|m1", people)).toEqual({
    at,
    chat: "chat-1",
    sender: KNOWN,
  });
});

for (const [who, over] of [
  ["a stranger", { sender: "Leo" }],
  ["someone Life only guesses", { sender: "Guess" }],
  ["his own message", { fromMe: true }],
] as const) {
  test(`waking-sender-none: ${who} gives none`, () => {
    messageFrom(over);
    expect(readWakingSender("msg:whatsapp|m1", people)).toBeUndefined();
  });
}

test("waking-sender-unread: a message or turn Life can't open gives none", () => {
  spyOn(messageById, "readMessageById").mockReturnValue({
    found: false,
    why: "gone",
  });
  for (const ref of ["msg:whatsapp|m1", `job-1:9@${at}`, "obs_0123456789ab"]) {
    expect(readWakingSender(ref, people)).toBeUndefined();
  }
});

for (const [n, who, person, isOwner, basis, sender] of [
  [1, "a settled speaker", "test-ana", 0, "recognized", KNOWN],
  [2, "a guessed speaker", "test-ana", 0, null, undefined],
  [3, "a voice with no name", null, 0, "recognized", undefined],
  [4, "his own voice", "me", 1, "owner", undefined],
] as const) {
  test(`waking-sender-voice: ${who} gives ${sender ?? "none"}`, () => {
    const store = openStore();
    store.db.run(
      `insert into turns (job_id, turn_index, conversation_id, start_at, end_at, person_id, person_name, is_owner, speaker_basis)
       values ('job-1', ?, 'c1', ?, ?, ?, null, ?, ?)`,
      [n, at, at, person, isOwner, basis]
    );
    store.db.close();
    expect(readWakingSender(`job-1:${n}@${at}`, people)?.sender).toBe(sender);
  });
}
