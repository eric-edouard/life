import "../../test-data/only-in-tests";
import type { TurnRow } from "../../agent-service-reads/agent-service-read";
import { openTurn } from "../../agent-service-reads/agent-service-read";
import { HOUR } from "../../core/clock";
import { endTurnsCutByRestart } from "../agent-turns/recover-agent-turns";
import { settleAgentTurn } from "../agent-turns/settle-agent-turn";
import { register, setWait } from "../assignments/assignment-writes";
import type { RunEnd, Runtime } from "../runtimes/contract";
import { wakeDue } from "../wakes/wake-due";
import { ANA, ahead, on, setup } from "./test-agent-service";

// The spend every runtime reports (`desk-spend-every-end-per-runtime`): a runtime's end, or its session file read after
// a restart cut its turn, lands on the turn's row. One assertion for every runtime and every way a turn ends.

/** A turn row's outcome and tokens: none when its end recorded no usage. */
interface SpendRow {
  outcome?: string;
  tokensIn?: number;
  tokensOut?: number;
}

/** A made-up agent's first turn, claimed on the fake runtime, the agent service it runs on, and a read of its row. */
const claimTurn = async (): Promise<
  ReturnType<typeof setup> & { id: string; read: () => SpendRow; turn: TurnRow }
> => {
  const t = setup();
  const id = register(t.agentService, { brief: "Test brief", runtime: "fake" });
  await wakeDue(t.agentService);
  const turn = openTurn(t.agentService.db, id);
  if (!turn) {
    throw new Error("no turn claimed");
  }
  const read = (): SpendRow =>
    t.agentService.db
      .query<
        { outcome: string; tokensIn: number; tokensOut: number },
        [number]
      >(
        "select outcome, tokens_in as tokensIn, tokens_out as tokensOut from turn where id = ?"
      )
      .get(turn.id) ?? {};
  return { ...t, id, read, turn };
};

/** Throws unless turn row `row` recorded what its turn spent (its tokens, zero or more). */
export const expectSpendRecorded = (row: SpendRow): SpendRow => {
  if (
    !(typeof row.tokensIn === "number" && typeof row.tokensOut === "number")
  ) {
    throw new Error(
      `a turn ended ${row.outcome ?? "unknown"} with no usage on its row`
    );
  }
  return row;
};

/** A turn that ends as `end` (a runtime's own end): its row. A completed one set its wait first, as the agent tool server does. */
export const readRecordedSpend = async (end: RunEnd): Promise<SpendRow> => {
  const { agentService, id, read, turn } = await claimTurn();
  await setWait(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(HOUR),
  });
  await settleAgentTurn(agentService, turn.id, end);
  return read();
};

/**
 * A turn a restart cut, its session's spend read by the runtime's own reader `readSpent` from the file `write` puts
 * down for its session (`after`: when the turn started): its row.
 */
export const readCutSpend = async (
  readSpent: NonNullable<Runtime["readSpentSince"]>,
  write: (ref: string, after: string) => Promise<unknown>
): Promise<SpendRow> => {
  const { agentService, fake, read, turn } = await claimTurn();
  await write(
    openTurn(agentService.db, turn.agent_id)?.session ?? "",
    turn.started_at
  );
  agentService.runtimes.fake = { ...fake.runtime, readSpentSince: readSpent };
  endTurnsCutByRestart(agentService);
  return read();
};
