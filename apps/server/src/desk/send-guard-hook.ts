import { join } from "node:path";
import { DOOR_TOOL } from "./runtimes/tool-results";
import {
  SEND_FACTS_ENV,
  SPENDING_STOPS_ENV,
  sendRefusalOf,
} from "./send-guard";

// The send guard's hook (`SEND_GUARD_HOOK`): reads the tool call on stdin and the row's facts from `SEND_FACTS_ENV`;
// exits 2 with the refusal on stderr, which both runtimes show the agent. Any failure refuses (fails closed). Kept apart
// from Life's command line so a tool call waits for this file alone (`scripts/helper.ts` bundles it). A Codex helper's
// call is told by its session file (`transcript_path`), whose first line (`session_meta`) names its parent thread. A Codex
// turn past its spending stop (`turn_id` marked by `markTurnStopped`) has every call but the door's refused with its line.

/** The head of a Codex session file's first line: its parent comes before its long instructions. */
const HEAD_BYTES = 64 * 1024;
const PARENT = /"parent_thread_id":"/;

/** Whether the session file at `path` is a helper's (a thread with a parent); unreadable: not one. */
const isHelperSession = async (path: unknown) => {
  if (typeof path !== "string") {
    return false;
  }
  const head = await Bun.file(path)
    .slice(0, HEAD_BYTES)
    .text()
    .catch(() => "");
  return PARENT.test(head.split("\n")[0] ?? "");
};

const TURN_ID = /^[\w-]+$/;

/** The spending stop's line when the call's Codex turn is past it (its mark in `SPENDING_STOPS_ENV`'s folder); none for the door's call or an unmarked turn. */
const stoppedLineOf = async (call: {
  tool_name?: unknown;
  turn_id?: unknown;
}) => {
  const dir = process.env[SPENDING_STOPS_ENV];
  if (
    !(dir && typeof call.turn_id === "string" && TURN_ID.test(call.turn_id)) ||
    String(call.tool_name).startsWith(DOOR_TOOL)
  ) {
    return;
  }
  const mark = Bun.file(join(dir, call.turn_id));
  return (await mark.exists()) ? await mark.text() : undefined;
};

try {
  const call = JSON.parse(await Bun.stdin.text());
  const stopped = await stoppedLineOf(call);
  if (stopped) {
    console.error(stopped);
    process.exit(2);
  }
  const why = sendRefusalOf(
    { ...call, isHelper: await isHelperSession(call.transcript_path) },
    JSON.parse(process.env[SEND_FACTS_ENV] ?? "")
  );
  if (why) {
    console.error(why);
    process.exit(2);
  }
} catch (e) {
  console.error(`Life's send guard failed, so this call is refused: ${e}`);
  process.exit(2);
}
