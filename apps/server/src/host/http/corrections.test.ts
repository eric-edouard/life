import { afterAll, expect, spyOn, test } from "bun:test";
import { clock } from "../../core/clock";
import { logEvents, logFileOf } from "../../core/log";
import { readCorrections } from "../../memory/memory-files";
import { voiceServer } from "../../sources/store-fixtures";
import { forward } from "../../sources/voice-server";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as inbox from "../inbox";
import { correct } from "./mcp";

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

// Regression case connector-dismiss-check: his token's `correct_memory` writes what the main session's door writes for
// his "I don't care" (`check-dismissed`), not "no matter undefined".
test("connector-dismiss-check: his token dismisses one of Life's own questions as Ask Life does; an agent may not", async () => {
  const open = spyOn(inbox, "openCheckOf").mockResolvedValue({
    group: "guessed person",
    kind: "guessed person",
    ref: "person:inf_kit",
  } as never);
  try {
    const correction = { kind: "check-dismissed", ref: "person:inf_kit" };
    await expect(
      correct({ correction, kind: "memory" }, "agt_000000000001")
    ).rejects.toThrow();
    await correct({ correction, kind: "memory" });
    expect(readCorrections().at(-1)).toMatchObject(correction);
  } finally {
    open.mockRestore();
  }
});

// The retired "I don't care" on a name is read until its migration, never written again: through the connector, an
// agent's or his own, it would skip his one dismissal (`check-dismissed`).
test("a not-worth-naming correction is refused on every write", async () => {
  const said = { kind: "not-worth-naming", nameOrHandle: "Bastien" };
  await expect(correct({ correction: said, kind: "memory" })).rejects.toThrow(
    "no longer written"
  );
  await expect(
    correct({ correction: said, kind: "memory" }, "agt_main")
  ).rejects.toThrow("no longer written");
  expect(readCorrections().some((c) => c.kind === "not-worth-naming")).toBe(
    false
  );
});
