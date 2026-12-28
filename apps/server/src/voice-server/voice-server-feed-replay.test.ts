import { describe, expect, it } from "bun:test";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readJson } from "../core/files";
import {
  pageFixture,
  turnFixture,
  voiceServer,
} from "../test-data/store-fixtures";
import { voiceDbOf } from "../test-data/voice-store-test-db";
import { apply, poll } from "./voice-server-feed";
import { openStore } from "./voice-store";

const ANNE = "person-anne";

const seedReplay = (dir: string): void => {
  const initial = openStore(dir);
  voiceDbOf(initial).run("update feed_state set refolding=1 where id=1");
  voiceDbOf(initial).run(
    "insert into refold_turn_seen values ('job-1',1,'2023-10-14T10:02:00.000Z')"
  );
  initial.close();
};

const replayServer = (): ReturnType<typeof voiceServer> =>
  voiceServer({
    "/changes": (_body, params) =>
      params.get("since") === "0"
        ? pageFixture({ more: true })
        : pageFixture({
            cursor: "2",
            turns: [
              turnFixture(0, "2023-10-14T10:00:00.000Z", ANNE, "Speaker"),
            ],
          }),
  });

const restartReplay = async (
  dir: string
): Promise<ReturnType<typeof openStore>> => {
  seedReplay(dir);
  const first = openStore(dir);
  try {
    await poll(first, 0);
  } finally {
    first.close();
  }
  return openStore(dir);
};

describe("voice-replay-preservation", (): void => {
  it("an explicit removal releases only its own replay timestamp", async (): Promise<void> => {
    await using folder = await mkdtempDisposable(
      join(tmpdir(), "removed-turn-")
    );
    seedReplay(folder.path);
    const projection = openStore(folder.path);
    using db = voiceDbOf(projection);
    db.run(
      "insert into refold_turn_seen values ('job-1',0,'2023-10-14T10:01:00.000Z')"
    );
    apply(
      projection,
      pageFixture({ more: true, removed: [{ kind: "turn", ref: "job-1:0" }] })
    );
    expect(
      db.query("select turn_index from refold_turn_seen").values()
    ).toStrictEqual([[1]]);
    apply(
      projection,
      pageFixture({
        turns: [turnFixture(1, "2023-10-14T10:00:00.000Z", ANNE, "Speaker")],
      })
    );
    expect(
      db.query("select turn_index,seen_at from turns").values()
    ).toStrictEqual([[1, "2023-10-14T10:02:00.000Z"]]);
  });
  it("keeps the previous cursor and missing timestamp across restart even when the final count matches", async (): Promise<void> => {
    await using folder = await mkdtempDisposable(
      join(tmpdir(), "voice-replay-")
    );
    const server = replayServer();
    try {
      const projection = await restartReplay(folder.path);
      using db = voiceDbOf(projection);
      await expect(poll(projection, 0)).rejects.toThrow(
        "Incomplete voice replay"
      );
      expect({
        cursor: readJson(projection.cursor),
        retained: db.query("select turn_index from refold_turn_seen").values(),
        turns: db.query("select turn_index from turns").values(),
      }).toStrictEqual({
        cursor: { cursor: "1", more: true },
        retained: [[1]],
        turns: [],
      });
    } finally {
      server.close();
    }
  });
});
