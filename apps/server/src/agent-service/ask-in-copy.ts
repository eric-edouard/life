// One question case asked inside its frozen copy (`bun apps/server/src/agent-service/ask-in-copy.ts <out file>`, the question on
// stdin, never a command line; started there by `scripts/evals/question-cases.ts` as a second Life of its own, which it never
// outlives: `LIFE_DRIVER_PID`): the copy's agent service store and agent tool server, no tick (a
// tick would run his complaints, intentions and arrivals on the copy), the question asked as his words in the app, and
// the answer with the reads' `mcp.call` lines it made written to the out file. Refused anywhere but a frozen copy. Its
// agent service drives Claude alone, the one runtime whose model requests go through the replay proxy: no fallback to pi.

import { clock, isMeasuredCopy } from "../core/clock";
import { writeJson } from "../core/files";
import { logEvents, logFileOf } from "../core/log";
import { endWithDriver } from "../core/proc";
import { askLifeMainSession } from "../host/http/tools/agent-tools";
import { replayRuntimes } from "./agent-service";
import { startAgentToolServer } from "./registered-agent-tools/agent-tool-server";
import { openAgentServiceStore } from "./store/agent-service-writes";

endWithDriver(Number(process.env.LIFE_DRIVER_PID));
const [out] = process.argv.slice(2);
const words = await Bun.stdin.text();
if (!(isMeasuredCopy() && words && out)) {
  throw new Error(
    "usage, in a frozen copy only: ask-in-copy.ts <out file>, the question on stdin"
  );
}
// Its calls are the lines past the copied log's in the frozen instant's file, where the frozen clock writes every one.
const day = logFileOf(clock().toISOString());
const callsSoFar = () => logEvents(day, "mcp.call");
const before = callsSoFar().length;
startAgentToolServer({
  db: openAgentServiceStore(),
  runtimes: replayRuntimes(),
});
const answer = await askLifeMainSession({ words }, () => undefined);
writeJson(out, { answer, calls: callsSoFar().slice(before) });
process.exit(0);
