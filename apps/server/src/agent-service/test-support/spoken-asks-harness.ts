import "../../test-data/only-in-tests";
import { existsSync, readFileSync } from "node:fs";

import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { setSettings } from "../../core/settings";
import { ask } from "../../host/owner-requests/asks";
import { LEDGER } from "../../memory/store/memory-paths";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import { saveSpokenAndForwardedOwnerAsksCursor } from "../store/agent-service-writes";
import { flush, setup } from "./test-agent-service";

let seq = 0;

/** Monotonic sequence shared across split spoken-ask test files so `LEDGER` refs never collide in one test process. */
export const nextSpokenSeq = (): number => {
  seq += 1;
  return seq;
};

/** His spoken ask, recorded now as the hearing records it. */
export const spokenAskFixture = (
  words = "add test milk to my list",
  confidence = "high",
  at = clock().toISOString()
) => {
  const n = nextSpokenSeq();
  return ask(
    {
      at,
      quote: `hey Life, ${words} ${n}`,
      ref: `job${n}:0@x`,
    },
    {
      agent: AGENT_SERVICE_ID,
      confidence,
      conversation: `conv_${n}`,
      turns: [0],
    },
    "watch",
    "heard its wake"
  ).id;
};

/** An agent service whose spoken-ask cursor starts past the ledger as it is (other tests' asks), the main session on the fake runtime. */
export function spokenAgentServiceOf() {
  const s = setup();
  s.agentService.runtimes = { pi: s.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  const lines = existsSync(LEDGER)
    ? readFileSync(LEDGER, "utf-8").split("\n").length - 1
    : 0;
  saveSpokenAndForwardedOwnerAsksCursor(s.agentService.db, {
    line: lines,
    waiting: [],
  });
  const receive = () => receiveSpokenAndForwardedOwnerAsks(s.agentService);
  /** Waits until the main session was given `count` messages; the last one's session. */
  const toldMain = async (count: number) => {
    for (let i = 0; i < 40 && s.fake.said.length < count; i += 1) {
      await flush();
    }
    return s.fake.said.at(-1)?.ref ?? "";
  };
  const entryOf = (id: string) =>
    s.agentService.db
      .query<
        {
          answer: string | null;
          answered_at: string | null;
          error: string | null;
          id: number;
          reactions: string;
          words: string;
        },
        [string]
      >(
        "select id, words, answer, error, answered_at, reactions from thread_entry where ask_key = ?"
      )
      .get(id);
  return { entryOf, receive, s, toldMain };
}

/** Lets the ask's end settle (its answer written after the run ends). */
export const settleSpokenAsks = async () => {
  for (let i = 0; i < 10; i += 1) {
    await flush();
  }
};
