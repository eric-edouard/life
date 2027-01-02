import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

// What a Life.app swap waits on (`tools/swap-wait.sql`), on a made-up store: turns really running, his asks' included.

const WAIT = readFileSync(join(LIFE_CODE_DIR, "tools/swap-wait.sql"), "utf8");
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

test("a swap waits on a turn running and on his ask however long it works, never on one ended, not begun, of a stopped agent or long gone", () => {
  // Only the columns the query reads, as the agent service's store has them.
  const db = new Database(":memory:");
  db.run("create table agent (id text primary key, status text)");
  db.run(
    "create table turn (agent_id text, started_at text, begun_at text, ended_at text, cause text)"
  );
  db.run(
    "insert into agent values ('agt_on', 'active'), ('agt_off', 'stopped')"
  );
  const waits = () =>
    Object.values(db.query<Record<string, number>, []>(WAIT).get() ?? {})[0];
  const turn = (
    agent: string,
    at: string,
    begun: string | null,
    ended: string | null,
    cause = "event"
  ) =>
    db.run("insert into turn values (?, ?, ?, ?, ?)", [
      agent,
      at,
      begun,
      ended,
      cause,
    ]);
  turn("agt_on", ago(5000), ago(4000), ago(1000));
  turn("agt_on", ago(5000), null, null);
  turn("agt_off", ago(5000), ago(4000), null);
  turn("agt_on", ago(2 * 3_600_000), ago(2 * 3_600_000), null);
  expect(waits()).toBe(0);
  turn("agt_on", ago(5000), ago(4000), null);
  expect(waits()).toBe(1);
  const long = ago(3 * 3_600_000);
  turn("agt_on", long, long, null, "main_ask");
  expect(waits()).toBe(2);
  turn("agt_on", long, long, ago(1000), "main_ask");
  expect(waits()).toBe(2);
  db.close();
});
