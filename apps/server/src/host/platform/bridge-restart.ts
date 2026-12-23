import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { isThere, writeWhole } from "../../core/files";
import { untilAnswers } from "../../core/proc";
import { notDone } from "../../core/refused";
import { matrixService } from "../../sources/matrix/matrix-service";

// How Windows restarts its messaging server and bridges, which launchd does on a Mac: whoever changed them writes a new
// restart stamp, the supervisor sees it differ from the one its runner (`life bridge run`) was started with and starts
// another, and that one writes the stamp back once its programs are started.

const { BRIDGES } = matrixService;
const ASKED = join(BRIDGES, "restart.asked");
const RUNNING = join(BRIDGES, "restart.running");
/** No restart asked yet. A value like any other, so the first one asked is a change. */
const NEVER = "never";
/** How long the supervisor has to see a stamp and its new runner to start the programs. */
const RESTART_MS = 60_000;

/** The restart last asked for; undefined when it can't be read now, which is no change. */
export function readRestartAsked(): string | undefined {
  try {
    return isThere(ASKED) ? readFileSync(ASKED, "utf-8") : NEVER;
  } catch {
    return undefined;
  }
}

/** The runner's own line: the programs it started are those of `stamp`. */
export const writeRestartRunning = (stamp: string) =>
  writeWhole(RUNNING, stamp);

/** Asks for a restart and waits for the runner it starts. A runner that comes later still picks the stamp up. */
export async function restartBridgeRunner({
  every = 500,
  ms = RESTART_MS,
} = {}): Promise<void> {
  const stamp = crypto.randomUUID();
  mkdirSync(BRIDGES, { recursive: true });
  writeWhole(ASKED, stamp);
  try {
    await untilAnswers(
      () =>
        Promise.try(
          () => readFileSync(RUNNING, "utf-8") === stamp || undefined
        ),
      "Life",
      ms,
      every
    );
  } catch {
    throw notDone(
      "Life isn't running its messaging server. Open Life and try again."
    );
  }
}
