import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DAY } from "../core/clock";
import { readPeople } from "../memory/people/read-people";
import { openBridged } from "../sources/archive/archive-store";
import { readEndedBridgedCalls } from "../sources/bridges/bridged-reads";
import { NETWORKS } from "../sources/shared/networks";
import { readEndedCalls } from "./ended-calls";

test("Instagram call recovery keeps 24h participant context and walks ambiguity chains past the scan edge", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-ig-chain-"));
  try {
    const since = Date.parse("2026-10-08T10:00:00.000Z");
    const pollNow = since + 7 * DAY;
    const atOffset = (hoursFromSince: number) =>
      new Date(since + hoursFromSince * 3_600_000).toISOString();
    const db = openBridged("instagram", dir);
    // Chat 1: outgoing call whose only sender-identifying message is 18h before `since` (inside 24h context, outside 12h).
    db.run(
      "insert into messages values (1, '1', '!c1:life', 'Room', 'Test Ana', null, 0, ?, 'm.text', 'hi', 0, ?)",
      [atOffset(-18), atOffset(-18)]
    );
    db.run(
      "insert into messages values (2, '2', '!c1:life', 'Room', 'me', null, 1, ?, 'm.notice', 'You started an audio call', 0, ?)",
      [atOffset(-2), atOffset(-2)]
    );
    db.run(
      "insert into messages values (3, '3', '!c1:life', 'Room', 'me', null, 1, ?, 'm.notice', 'Audio call ended', 0, ?)",
      [atOffset(1), atOffset(1)]
    );
    // Chat 2: overlapping chain crossing the 24h scan edge stays ambiguous only if earlierCallNotices walks past -24h.
    db.run(
      "insert into messages values (4, '4', '!c2:life', 'Test Ben', 'ben', null, 0, ?, 'm.notice', 'Test Ben started an audio call', 0, ?)",
      [atOffset(-26), atOffset(-26)]
    );
    db.run(
      "insert into messages values (5, '5', '!c2:life', 'Test Ben', 'ben', null, 0, ?, 'm.notice', 'Test Ben started an audio call', 0, ?)",
      [atOffset(-18), atOffset(-18)]
    );
    db.run(
      "insert into messages values (6, '6', '!c2:life', 'Test Ben', 'ben', null, 0, ?, 'm.notice', 'Audio call ended', 0, ?)",
      [atOffset(-15), atOffset(-15)]
    );
    db.run(
      "insert into messages values (7, '7', '!c2:life', 'Test Ben', 'ben', null, 0, ?, 'm.notice', 'Test Ben started an audio call', 0, ?)",
      [atOffset(-10), atOffset(-10)]
    );
    db.run(
      "insert into messages values (8, '8', '!c2:life', 'Test Ben', 'ben', null, 0, ?, 'm.notice', 'Audio call ended', 0, ?)",
      [atOffset(-7), atOffset(-7)]
    );
    db.run(
      "insert into messages values (9, '9', '!c2:life', 'Test Ben', 'ben', null, 0, ?, 'm.notice', 'Test Ben started an audio call', 0, ?)",
      [atOffset(-2), atOffset(-2)]
    );
    db.run(
      "insert into messages values (10, '10', '!c2:life', 'Test Ben', 'ben', null, 0, ?, 'm.notice', 'Audio call ended', 0, ?)",
      [atOffset(1), atOffset(1)]
    );
    db.close();
    const ig = NETWORKS.find((net) => net.name === "instagram");
    if (!ig) {
      throw new Error("missing instagram network");
    }
    const calls = readEndedCalls(
      await readPeople(),
      [
        {
          name: "instagram",
          read: () => [],
          readEnded: (s: Date, t: Date) =>
            readEndedBridgedCalls(ig, s, t, dir, join(dir, "no-homeserver.db")),
        },
      ],
      pollNow
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      chat: "!c1:life",
      id: "instagram:!c1:life/2",
      people: ["person:test-ana"],
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
