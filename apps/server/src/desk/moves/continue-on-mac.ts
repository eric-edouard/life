import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { exec } from "../../core/proc";
import {
  type AgentRow,
  agentInRole,
  agentOf,
  openTurn,
} from "../../desk-store/desk-read";
import {
  hasLeftOf,
  readOpenSessionRecords,
  sessionOpenInOf,
  TERMINAL_ENTRYPOINT,
  TERMINAL_SESSIONS,
} from "../../host/open-session-records";
import { sessionAgentFor } from "../agent-turns/settle-agent-turn";
import type { Desk } from "../store/desk-writes";

// His word to continue an agent's session on his Mac (`continue_on_mac`, his app's tap; his decision of 22 Nov 2026):
// the desk opens it there through its runtime (`Runtime.continueOnMac`: pi in Terminal, Claude in his Claude app). While
// it is open there its runtime says `running`, so the desk's wakes wait (`wake`, `wakes/wake-due.ts`) and resume on their own
// once he leaves it: closed, or quiet when a wake is due (`takeBackIfLeft`). No button takes it back.

/**
 * The sessions open outside the desk, by agent and session: each opened here, or found open by a due wake (logged once),
 * until a wake finds it free and counts what it spent there (`wake-due.ts`). ponytail: per process, so a desk restart
 * forgets an opening and logs a hold once more.
 */
export const openSessions = new Set<string>();

/** His one refusal while a turn runs: the words his phone shows. */
export const BUSY = "Busy. Try in a moment";

/**
 * Opens agent `id`'s session on his Mac, before his ask's row is written (`applyAgentChanges`, which applies its result):
 * why not, or the agent once it opened. Refused while a desk turn runs, while the session is open elsewhere, before it has
 * a session, and on a runtime that can't (Codex); a stopped agent opens too (nothing wakes it).
 */
export async function continueOnMac(
  desk: Desk,
  id: string | undefined
): Promise<{ error: string } | { id: string }> {
  const a = id ? agentOf(desk.db, id) : null;
  if (!a) {
    return { error: `no registered agent ${id ?? "named"}` };
  }
  if (!["active", "stopped"].includes(a.status)) {
    return { error: `${a.id} is ${a.status}` };
  }
  if (a.role === "main") {
    // Ask Life is its door: it sits in his app's sidebar (`listInApp`), and his hold there is taken back once he left it.
    return { error: "the main session stays in Ask Life" };
  }
  const runtime = desk.runtimes[a.runtime];
  if (!runtime?.continueOnMac) {
    return { error: `not for ${a.runtime} yet` };
  }
  if (openTurn(desk.db, a.id)) {
    return { error: BUSY };
  }
  if (!a.session) {
    return { error: "it has no session yet" };
  }
  if ((await runtime.state(a.session)) === "running") {
    return { error: "its session is already open on your Mac" };
  }
  try {
    await runtime.continueOnMac(
      sessionAgentFor(desk.db, a, { session: a.session }),
      a.session
    );
    openSessions.add(`${a.id} ${a.session}`);
    return { id: a.id };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** Life's Terminal launcher's script, as its command line names it (`pi-terminal.ts`, or `.js` bundled). */
const TERMINAL_LAUNCHER = /\/pi-terminal\.[jt]s(?: |$)/;

/**
 * Whether record `r`'s pid still runs its holder, so a record outliving its process (its pid reused) never ends
 * another: Life's launcher by its script in the command line, Claude by its program's own name (`comm`), never words
 * anywhere in a command line. One `ps` read.
 */
async function isHolderOf(r: { entrypoint: string; pid: number }) {
  const isTerminal = r.entrypoint === TERMINAL_ENTRYPOINT;
  const { stdout } = await exec([
    "ps",
    "-o",
    isTerminal ? "command=" : "comm=",
    "-p",
    String(r.pid),
  ]);
  const line = stdout.trim();
  return isTerminal
    ? TERMINAL_LAUNCHER.test(line)
    : basename(line) === "claude";
}

/** The holders ended, each once: a holder still ending stays in its record a moment. ponytail: grows by one pid per take-back, for the helper's life. */
const takenBack = new Set<number>();

/**
 * Takes agent `a`'s session back from his Mac once he left it (`hasLeftOf`, his ruling of 22 Nov 2026: no button, Life
 * takes control back by itself): its holder (Life's Terminal launcher, or his Claude app's process for it, checked by
 * `isHolderOf`) is ended with SIGTERM, logged once, and the next tick wakes it. Never the desk's own runs (`sdk-*`).
 */
export async function takeBackIfLeft(a: AgentRow) {
  const r = a.session ? readOpenSessionRecords().get(a.session) : undefined;
  if (
    !(r && sessionOpenInOf(r) && hasLeftOf(r, clock().getTime())) ||
    takenBack.has(r.pid)
  ) {
    return;
  }
  if (!(await isHolderOf(r))) {
    // Life's own record outlived its launcher: dropped, so its pid's new owner never holds the agent's wakes.
    if (r.entrypoint === TERMINAL_ENTRYPOINT) {
      rmSync(join(TERMINAL_SESSIONS, `${r.pid}.json`), { force: true });
    }
    return;
  }
  try {
    process.kill(r.pid, "SIGTERM");
    takenBack.add(r.pid);
    log("desk.session_taken_back", { agent: a.id, runtime: a.runtime });
  } catch (e) {
    log("desk.session_taken_back", { agent: a.id, ok: false, ...errorOf(e) });
  }
}

/** `takeBackIfLeft` for the main session, which has no due wake: his app never holds Ask Life past `LEFT_AFTER_MS` quiet. */
export async function takeBackMainIfLeft(desk: Desk) {
  const main = agentInRole(desk.db, "main");
  if (main?.status === "active") {
    await takeBackIfLeft(main);
  }
}
