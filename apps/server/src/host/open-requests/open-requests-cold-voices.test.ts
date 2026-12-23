import { expect, test } from "bun:test";

import { readPeople } from "../../memory/people/read-people";
import { voiceConfirmationRefOf } from "../../memory/people/voice-guesses";
import { voiceServer } from "../../test-data/store-fixtures";
import { readLifeConversation } from "../life-thread/life-thread";
import {
  readOpenRequestForOwner,
  readPendingOwnerRequests,
  SHOWN_NAMING_WAIT_MS,
} from "./open-requests";

// The first naming queue of a process is cold: the voice server can take many seconds to build it. Made-up voices.

const item = {
  clips: [],
  conversations: 2,
  evidence: [],
  id: "job-cold:A",
  isLikely: false,
  kind: "new_person",
  likely: [],
  name: null,
  personId: null,
  voices: [{ conversationId: "c1", jobId: "job-cold", speakerLabel: "A" }],
  words: 400,
};

test("open-requests-cold-voices: a screen shows without the voices after its wait and with them once read; answering a voice waits for them", async () => {
  const queue = Promise.withResolvers<unknown>();
  const server = voiceServer({ "/naming-queue": () => queue.promise });
  try {
    const ref = voiceConfirmationRefOf(await readPeople(), item);
    const voicesIn = (read: unknown): boolean =>
      JSON.stringify(read).includes(item.id);
    const began = performance.now();
    let isAnswerable = false;
    const answering = readOpenRequestForOwner(ref).then((c) => {
      isAnswerable = true;
      return c;
    });
    const [pending, thread] = await Promise.all([
      readPendingOwnerRequests(50),
      readLifeConversation(),
    ]);
    const waited = performance.now() - began;
    expect(waited).toBeGreaterThanOrEqual(SHOWN_NAMING_WAIT_MS - 50);
    expect([voicesIn(pending), voicesIn(thread), isAnswerable]).toEqual([
      false,
      false,
      false,
    ]);
    // The voice he is answering is found past the screens' wait, never refused as no longer open.
    queue.resolve([item]);
    expect((await answering).ref).toBe(ref);
    // The version he holds is stale now, so his next read brings the voice.
    expect(
      voicesIn(await readPendingOwnerRequests(50, { ifNot: pending.version }))
    ).toBe(true);
    expect(
      voicesIn(await readLifeConversation({ ifNot: thread.version }))
    ).toBe(true);
  } finally {
    queue.resolve([]);
    server.close();
  }
}, 20_000);
