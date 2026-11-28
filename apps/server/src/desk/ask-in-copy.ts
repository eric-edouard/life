// One question case asked inside its frozen copy (`bun apps/server/src/desk/ask-in-copy.ts <question> <out file>`,
// started there by `scripts/question-cases.ts` as a second Life of its own): the copy's desk store and door, no tick (a
// tick would run his complaints, intentions and arrivals on the copy), the question asked as his words in the app, and
// the answer with the reads' `mcp.call` lines it made written to the out file. Refused anywhere but a frozen copy. Its
// desk drives Claude alone, the one runtime whose model requests go through the replay proxy: no fallback to pi.

import { join } from "node:path";
import { isFrozenCopy } from "../core/clock";
import { writeJson } from "../core/files";
import { recentEvents } from "../core/log";
import { LIFE_STATE_DIR } from "../core/paths";
import { askDesk } from "../host/http/mcp-main-session";
import { openDoor } from "./desk-door";
import { RUNTIMES } from "./desk-helper";
import { openDesk } from "./desk-store";

const [words, out] = process.argv.slice(2);
if (!(isFrozenCopy() && words && out)) {
  throw new Error(
    "usage, in a frozen copy only: ask-in-copy.ts <question> <out file>"
  );
}
// Its calls are the lines past the copied log's: the frozen clock writes every one in the snapshot day's file.
const callsSoFar = () =>
  recentEvents(1, "mcp.call", join(LIFE_STATE_DIR, "log"));
const before = (await callsSoFar()).length;
openDoor({ db: openDesk(), runtimes: { claude: RUNTIMES.claude } });
const answer = await askDesk({ words }, () => undefined);
writeJson(out, { answer, calls: (await callsSoFar()).slice(before) });
process.exit(0);
