import { afterEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";
import { INSTRUCTIONS, recordInstruction } from "../memory/instructions";
import { register } from "./assignments/assignment-writes";
import { setup } from "./test-support/test-desk";
import { openIntentions } from "./wakes/hand-out-tick";

// His standing intentions open their assignment (`openIntentions`), over a fake runtime and made-up people.

afterEach(() => {
  rmSync(INSTRUCTIONS, { force: true });
  setSystemTime();
});

test("his standing intention opens one assignment of the worker, anchored on it, once; it closes when the intention is replaced", async () => {
  const t = setup();
  t.desk.runtimes = { claude: t.fake.runtime };
  const worker = register(t.desk, {
    brief: "Test: a worker",
    folder: t.dir,
    runtime: "claude",
  });
  const said = "remind me to call Test Ana on her birthday";
  const i = recordInstruction({
    effect: "intention",
    said,
    scope: "person:test-ana",
    text: "Call Test Ana on her birthday",
  });
  const intentions = () =>
    t.desk.db
      .query<
        {
          agent_id: string;
          closed_at: string | null;
          opened_by: string;
          said: string;
        },
        [string]
      >(
        "select s.agent_id, s.closed_at, s.opened_by, s.said from assignment s join anchor n on n.assignment_id = s.id where n.step = ?"
      )
      .all(i.id);
  await openIntentions(t.desk);
  await openIntentions(t.desk);
  expect(intentions()).toEqual([
    { agent_id: worker, closed_at: null, opened_by: "owner", said },
  ]);
  recordInstruction({
    replaces: i.id,
    said,
    scope: "person:test-ana",
    text: "Nothing more about Test Ana's birthday",
  });
  await openIntentions(t.desk);
  expect(intentions()[0]?.closed_at).not.toBeNull();
  await openIntentions(t.desk);
  expect(intentions()).toHaveLength(1);
});
