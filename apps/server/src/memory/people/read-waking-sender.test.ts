import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";

import type { InferredPerson } from "../../records/inferred-person";
import { Person } from "../../records/people-file";
import type { SourceEvent } from "../../records/source";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { openStore, storeFiles } from "../../voice-server/voice-store";
import { OWNER } from "../identity/read-truth";
import { knownTestOf } from "../refs/ref-kinds";
import { withWakingSenders } from "./read-waking-sender";
import { foldsOf } from "./who";

// Who sent what woke a matter: him or someone he knows, read from the message or the settled turn. Made-up people, read
// through the folds every reader uses.

const messageById = await import("../units/message-by-id");

afterEach(() => {
  mock.restore();
  for (const x of ["", "-wal", "-shm"]) {
    rmSync(`${storeFiles().file}${x}`, { force: true });
  }
});

const KNOWN = "person:test-ana";
const PHONE = "+33611111111";
const at = "2026-12-20T10:00:00.000Z";

/** Life's guess, sure of itself, that `name` is Ana, or someone new (`person` null). */
const guess = (
  id: string,
  name: string,
  person: string | null
): InferredPerson => ({
  area: null,
  at,
  confidence: 0.95,
  evidence: [{ quote: "it's me", unit: "unit_test" }],
  id,
  madeBy: { engine: "claude", model: "test", prompt: "test", run: "test" },
  name,
  namesAndHandles: [name],
  person,
  project: null,
  relation: "friend",
  schemaVersion: 1,
});
const { canon, readingNow } = foldsOf(
  [
    Person.parse({
      handles: { email: [], phone: [PHONE], whatsapp: [] },
      id: "test-ana",
      name: "Test Ana",
    }),
  ],
  [
    guess("inf_linked", "+33622222222", KNOWN),
    guess("inf_voice", "voice-7", KNOWN),
    guess("inf_kit", "Kit", null),
  ],
  [],
  []
);
const isKnown = knownTestOf([]);
const people = {
  isGuess: () => false,
  isKnownWriter: (ref: string) =>
    ref.startsWith("person:") && isKnown(canon(ref)),
  readingNow,
};

const senderOf = (ref: string) =>
  withWakingSenders(people, (senderOfRef) => senderOfRef(ref));

const messageFrom = (over: Partial<SourceEvent>) =>
  spyOn(messageById, "readMessageById").mockReturnValue({
    event: {
      at,
      chat: "chat-1",
      files: [],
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
  expect(senderOf("msg:whatsapp|m1")).toEqual({
    at,
    chat: "chat-1",
    sender: KNOWN,
  });
});

for (const [who, over, sender] of [
  ["a stranger", { sender: "Leo" }, undefined],
  ["someone Life only guesses", { sender: "Kit" }, undefined],
  [
    "an unknown number Life guesses is Ana's",
    { sender: "+33622222222" },
    undefined,
  ],
  ["his own message", { fromMe: true }, OWNER],
] as const) {
  test(`waking-sender-message: ${who} gives ${sender ?? "none"}`, () => {
    messageFrom(over);
    expect(senderOf("msg:whatsapp|m1")?.sender).toBe(sender);
  });
}

test("waking-sender-unread: a message or turn Life can't open gives none", () => {
  spyOn(messageById, "readMessageById").mockReturnValue({
    found: false,
    why: "gone",
  });
  for (const ref of ["msg:whatsapp|m1", `job-1:9@${at}`, "obs_0123456789ab"]) {
    expect(senderOf(ref)).toBeUndefined();
  }
});

for (const [n, who, person, name, isOwner, basis, sender] of [
  [1, "a settled speaker", "test-ana", null, 0, "recognized", KNOWN],
  [2, "a speaker known by name", "v9", "Test Ana", 0, "recognized", KNOWN],
  [3, "an unsettled speaker", "test-ana", null, 0, null, undefined],
  [4, "a voice with no name", null, null, 0, "recognized", undefined],
  [5, "a guessed voice", "voice-7", "Test Ana", 0, "recognized", undefined],
  [6, "his own voice", "me", null, 1, "owner", OWNER],
] as const) {
  test(`waking-sender-voice: ${who} gives ${sender ?? "none"}`, () => {
    const store = openStore();
    voiceDbOf(store).run(
      `insert into turns (job_id, turn_index, conversation_id, start_at, end_at, person_id, person_name, is_owner, speaker_basis)
       values ('job-1', ?, 'c1', ?, ?, ?, ?, ?, ?)`,
      [n, at, at, person, name, isOwner, basis]
    );
    store.close();
    expect(senderOf(`job-1:${n}@${at}`)?.sender).toBe(sender);
  });
}

test("waking-sender-broken-voice-store: turns read as unknown, and the messages beside them still read", () => {
  writeFileSync(storeFiles().file, "not a database, nor anything like one");
  messageFrom({});
  expect(
    withWakingSenders(people, (senderOfRef) =>
      [`job-1:1@${at}`, `job-2:1@${at}`, "msg:whatsapp|m1"].map(
        (ref) => senderOfRef(ref)?.sender
      )
    )
  ).toEqual([undefined, undefined, KNOWN]);
});
