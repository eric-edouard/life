import { afterAll, expect, spyOn, test } from "bun:test";

import { clock } from "../../core/clock";
import { logEvents, logFileOf } from "../../core/log";
import { readCorrections } from "../../memory/corrections/corrections";
import { correct } from "../../test-data/connector/correct-at-connector";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { voiceServer } from "../../test-data/store-fixtures";
import { forward } from "../../voice-server/voice-server-corrections";
import * as openRequests from "../open-requests/open-requests";

const server = voiceServer({
  "/conversations/c1/title": () => ({ id: "c1" }),
  "/people/p1": () => ({ id: "p1" }),
  "/people/p1/merge": () => ({ id: "p1" }),
});
afterAll(() => server.close());

test("forward sends the four corrections and nothing else", async () => {
  await expect(
    forward("rename_person", { id: "p1", name: "Ana" })
  ).resolves.toEqual({
    id: "p1",
  });
  await expect(forward("title", { id: "c1", title: null })).resolves.toEqual({
    id: "c1",
  });
  await expect(forward("delete_person", { id: "p1" })).rejects.toThrow(
    "not a forwardable correction"
  );
  // Each write is logged by its body's field names, never their values or the voice server's answer.
  const written = logEvents(logFileOf(clock().toISOString()), "voice.write")
    .filter((l) => l.path === "/people/p1")
    .slice(-2);
  expect(written).toMatchObject([
    { fields: ["aliases", "name"], phase: "before" },
    { fields: ["aliases", "name"], phase: "after" },
  ]);
  expect(JSON.stringify(written)).not.toContain("Ana");
});

test("correct names what is missing and sends a merge as lifelog takes it", async () => {
  await expect(correct({ kind: "title" })).rejects.toThrow(
    "title needs: id, title"
  );
  await expect(
    correct({ jobId: "j1", kind: "speaker", label: "speaker_0" })
  ).rejects.toThrow("speaker needs: to or newName");
  server.seen.length = 0;
  expect(
    await correct({ id: "p1", kind: "merge_people", personId: "p2" })
  ).toBe("Done: merge_people.");
  expect(server.seen.at(-1)).toMatchObject({
    body: { personId: "p2" },
    path: "/people/p1/merge",
  });
});

// Regression case connector-dismiss-check: his token's `correct_memory` writes what the main session's agent tool server writes for
// his "I don't care" (`owner-request-dismissed`), not "no matter undefined".
test("connector-dismiss-check: his token dismisses one of Life's own questions as Ask Life does; an agent may not", async () => {
  const open = spyOn(openRequests, "readOpenRequestForOwner").mockResolvedValue(
    {
      about: [],
      asker: "life",
      at: null,
      cardVersion: "v1",
      clips: [],
      confirm: [],
      context: null,
      deadline: null,
      draft: null,
      goal: null,
      group: "guessed person",
      isWaitingOnOwner: false,
      kind: "person",
      lifeLinks: [],
      likelyPeople: [],
      links: [],
      matter: null,
      notSent: null,
      onMatters: [],
      onSilence: null,
      options: [],
      pushId: "0".repeat(16),
      question: "Who is Kit?",
      ref: "person:inf_kit",
      ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
      said: null,
      since: null,
      subject: null,
      title: "Kit",
    }
  );
  try {
    const correction = {
      kind: "owner-request-dismissed",
      ref: "person:inf_kit",
    };
    await expect(
      correct({ correction, kind: "memory" }, "agt_000000000001")
    ).rejects.toThrow();
    await correct({ correction, kind: "memory" });
    expect(readCorrections().at(-1)).toMatchObject(correction);
  } finally {
    open.mockRestore();
  }
});

test("a memory correction answers the lines it wrote, as it does through the agent tool server; one with no `correction` is refused", async () => {
  const correction = { kind: "wrong", observations: ["obs_000000000001"] };
  const done = await correct({ correction, kind: "memory" });
  expectWire("correct_memory", done, true);
  expect(done).toMatchObject({ done: [correction] });
  await expect(correct({ kind: "memory" })).rejects.toThrow(
    "give the `correction`"
  );
});
