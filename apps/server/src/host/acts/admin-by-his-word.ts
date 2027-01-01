import { isDeepStrictEqual } from "node:util";

import { readOpenAssignmentWork } from "../../agent-service-reads/assignment-power";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import { adminCommandProblemOf, readAdminUses } from "../../memory/asks/access";
import { adminNeedOf } from "../../memory/asks/needs";
import { answerRequestForOwner } from "../../memory/needs-owner/answer-owner-request";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
import type { AdminHost } from "./admin-readiness";
import { adminRunProblem } from "./admin-readiness";
import type { SudoOptions } from "./run-admin-command";
import {
  checkAdminPassword,
  passwordProblemOf,
  runAdminCommand,
} from "./run-admin-command";

// His approval of a card's admin command from his phone (the Vault plan's section 4): his password comes over the Mac
// link to `POST /admin/run`, macOS checks it alone, then the card is answered and the command runs once. A refusal
// before the answer leaves the card as it was. The password is held in this process until the command ends, and is in
// no record, log or model.

/** His phone's approval: the card, its version as his phone showed it, and his computer's password. */
export interface AdminByHisWord {
  cardVersion: string;
  password: string;
  ref: string;
}

/** What a test replaces: where sudo is, and what Life reads of the computer. */
export interface AdminOptions {
  host?: AdminHost;
  sudo?: SudoOptions;
}

/** One admin command at a time on this computer, from its password's check to its end. */
let isRunning = false;

export async function withAdminLock<T>(run: () => Promise<T>): Promise<T> {
  if (isRunning) throw notDone("Another administrator command is running.");
  isRunning = true;
  try {
    return await run();
  } finally {
    isRunning = false;
  }
}

/** Why card `ref`'s command no longer runs, read again now; false when it still does. */
const staleProblemOf = async (
  ref: string,
  { host }: AdminOptions
): Promise<string | false> => {
  const d = readAll().get(ref);
  const need = adminNeedOf(d?.needs);
  if (d === undefined || need === undefined) {
    return "this card asks no administrator command";
  }
  if (Date.parse(d.deadline) <= clock().getTime()) {
    return "its deadline passed";
  }
  if (
    d.assignment === undefined ||
    (await readOpenAssignmentWork(d.assignment))?.power !== "full"
  ) {
    return "the task that asked this ended, or may no longer act";
  }
  const unfit = adminCommandProblemOf(need.command);
  const problem = unfit === false ? await adminRunProblem(host) : unfit;
  if (problem !== false) {
    return problem;
  }
  return (
    !isDeepStrictEqual(await readAdminUses(need.command), need.uses ?? []) &&
    "a file it uses changed since the card was asked"
  );
};

/**
 * Checks his password, and when macOS takes it answers card `ref` and starts its command: `accepted` once started,
 * `refused` for a wrong password and `notAsked` when macOS never asked for it, both leaving the card open. Throws, with
 * nothing run, when the card or anything it names changed.
 */
export const runAdminByHisWord = async (
  { cardVersion, password, ref }: AdminByHisWord,
  options: AdminOptions = {}
): Promise<{ outcome: "accepted" | "notAsked" | "refused" }> => {
  const unusable = passwordProblemOf(password);
  if (unusable !== false) {
    throw notDone(`${unusable}.`);
  }
  const card = await readOpenRequestForOwner(ref);
  const stored = readAll().get(ref);
  const command = adminNeedOf(stored?.needs)?.command;
  const option = stored?.options.find((o) => o.runsAdmin === true);
  if (command === undefined || option === undefined) {
    throw notDone("this card asks no administrator command.");
  }
  if (cardVersion !== card.cardVersion) {
    throw notDone(
      "the card changed since your phone showed it: open it again."
    );
  }
  if (isRunning) {
    throw notDone("another administrator command is running on this computer.");
  }
  isRunning = true;
  const started = { isRunning: false };
  try {
    const stale = await staleProblemOf(ref, options);
    if (stale !== false) {
      throw notDone(`${stale}. Nothing ran.`);
    }
    const outcome = await checkAdminPassword(password, options.sudo);
    if (outcome !== "accepted") {
      return { outcome };
    }
    await answerRequestForOwner(
      card,
      { cardVersion, options: [option.id] },
      "connector",
      {
        isAdminApproved: true,
        run: async () => {
          started.isRunning = true;
          try {
            // The last look, after his answer: from here the card says what happened, whatever it was.
            const why = await staleProblemOf(ref, options).catch(
              (error: unknown) => errorOf(error).error
            );
            return why === false
              ? await runAdminCommand(command, password, options.sudo)
              : { error: String(why), result: "nothing" as const };
          } catch (error: unknown) {
            log("run.error", { ...errorOf(error), id: ref, step: "admin.run" });
            throw error;
          } finally {
            isRunning = false;
          }
        },
      }
    );
    return { outcome };
  } finally {
    if (!started.isRunning) {
      isRunning = false;
    }
  }
};
