import type { Database } from "bun:sqlite";

import { z } from "zod";

import { parseJsonWith } from "../core/json";
import { readCursor } from "./agent-service-read";

// Why a registered agent can't run, kept from its first refused start or failed turn until a turn of its runs to its
// end (`agent-service/agent-turns/cannot-run-notices.ts` writes it): what he is told once, and what its health reads.

/**
 * What the trouble is on: the whole AI (`ai`: signed out, over its limit), this agent's own model or account (`agent`),
 * or his computer (`computer`: its folder is gone), which a switch to another AI does not cure.
 */
const TroubleKind = z.enum(["agent", "ai", "computer"]);

/** Why an agent can't run: never raw error text (`reason` is what he reads). */
const CannotRun = z.object({
  /** Its notice spoke for every agent on its AI, and no turn there ended well since: theirs stay unsaid. */
  isForItsAi: z.literal(true).optional(),
  kind: TroubleKind,
  /** The last refused start or failed turn (to the minute). */
  last: z.string(),
  reason: z.string(),
  /** Since when every start is refused; none once one was let through. */
  since: z.string().optional(),
  /** When he was told. */
  toldAt: z.string().optional(),
});
export type CannotRun = z.infer<typeof CannotRun>;

const PREFIX = "cannot_run:";
export const cannotRunName = (agent: string): string => `${PREFIX}${agent}`;

const parse = (raw: string): CannotRun =>
  parseJsonWith(raw, CannotRun, "cannot-run record");

export const readCannotRun = (
  db: Database,
  agent: string
): CannotRun | undefined => {
  const raw = readCursor(db, cannotRunName(agent));
  return raw === null ? undefined : parse(raw);
};

/** Every agent that can't run, by its id: one read a tick, however many agents are due. */
export const readAllCannotRun = (db: Database): Map<string, CannotRun> =>
  new Map(
    db
      .query<{ name: string; value: string }, []>(
        // `;` follows `:`: a range of the primary key, never a scan.
        "select name, value from cursor where name >= 'cannot_run:' and name < 'cannot_run;'"
      )
      .all()
      .map(({ name, value }) => [name.slice(PREFIX.length), parse(value)])
  );
