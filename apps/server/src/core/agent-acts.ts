import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import { clock } from "./clock";

// Agents' acts (`AGENT_ACTS`, `core/paths.ts`): what an agent of his did on his Mac beyond reading, one short line per
// call: a shell's programs, the files it wrote, an outside tool it called. Never a command's arguments, a file's contents
// or a tool's input. Written beside the send guard, which sees every call (`agentActOf`,
// `agent-service/runtimes/send-guard.ts`): the guard's hook run again after the call (T3's `postToolUse`), once it ran;
// read by the action log, which finds the call's assignment by its session and instant. This file stays off
// `core/paths.ts` and `core/files.ts`, so the hook's bundle stays small: the file is named by the caller or `AGENT_ACTS_ENV`.

/** The environment variable naming the acts' file to the guard outside the agent service's process (the send guard's hook). */
export const AGENT_ACTS_ENV = "LIFE_AGENT_ACTS";

/**
 * The environment variable naming the file of delegated tasks' threads and the turn session each counts under
 * (`{<child thread>: <root session>}`), kept by the runtime while it follows them (`linkRootSession`): T3's hook names
 * only the thread a call ran in, so a child's act goes to its root turn's session, the one the action log joins on.
 */
export const ROOT_SESSIONS_ENV = "LIFE_ROOT_SESSIONS";

/** `file`'s map of sessions, by `value`'s shape; empty when absent or unreadable. */
const sessionMapIn = <T>(file: string, value: z.ZodType<T>) => {
  try {
    return z
      .record(z.string(), value)
      .parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return {} as Record<string, T>;
  }
};

/** Writes `sessions` to `file`, whole; whether it was written. Never throws. */
function writeSessionMap(file: string, sessions: Record<string, unknown>) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(sessions));
    renameSync(`${file}.tmp`, file);
    return true;
  } catch {
    return false;
  }
}

const rootSessionsIn = (file: string) => sessionMapIn(file, z.string());

/** The key in `ROOT_SESSIONS` for a local delegated task id so scoped turns can verify local `task_status`/`task_cancel`. */
export const localTaskSessionKey = (taskId: string) => `task:${taskId}`;

/** Whether `taskId` is registered in `ROOT_SESSIONS` as a local delegated task of `root`. Never throws. */
export const isLocalTaskOf = (
  taskId: string,
  root: string,
  file = process.env[ROOT_SESSIONS_ENV]
) =>
  file !== undefined &&
  file !== "" &&
  rootSessionsIn(file)[localTaskSessionKey(taskId)] === root;

/** The session an act in `session` counts under: its root turn's when it is a followed child's thread, else its own. Never throws. */
export const rootSessionOf = (
  session: string,
  file = process.env[ROOT_SESSIONS_ENV]
) =>
  file !== undefined && file !== ""
    ? (rootSessionsIn(file)[session] ?? session)
    : session;

/** Forgets every pair in `file`. Never throws. */
export function clearRootSessions(file: string) {
  rmSync(file, { force: true });
}

/**
 * Links thread `child` to root session `root` in `file`, or unlinks it (no `root`). One process writes it, whole.
 * Never throws: a lost link loses only the child's acts' attribution.
 */
export function linkRootSession(file: string, child: string, root?: string) {
  const sessions = rootSessionsIn(file);
  if (root === undefined) {
    Reflect.deleteProperty(sessions, child);
  } else {
    sessions[child] = root;
  }
  writeSessionMap(file, sessions);
}

/**
 * The environment variable naming the file of each turn session's allowed recipients (`{<session>: [<instance>…] | null}`):
 * the T3 instances its matter's scope lets see its work (`scopeRecipientsOf`), `null` when none limits it, written by the
 * runtime for every turn as it starts and read by the send guard's hook for a task the turn delegates.
 */
export const TURN_RECIPIENTS_ENV = "LIFE_TURN_RECIPIENTS";

/** A thread no turn named and no turn linked (a child before the runtime follows it, or after its turn ended): its root is unknown. */
export const UNLINKED = "unlinked";

/**
 * The instances session `session`'s turn may hand work to; undefined when none limits it; `UNLINKED` for a session no
 * turn named (not yet linked, or its turn ended) while some limit holds; none at all (`[]`) when the file is there but can't be read (fails closed).
 * Never throws.
 */
export function turnRecipientsOf(
  session: string,
  file = process.env[TURN_RECIPIENTS_ENV]
): readonly string[] | typeof UNLINKED | undefined {
  if (file === undefined || file === "" || !existsSync(file)) {
    return undefined;
  }
  try {
    const sessions = z
      .record(z.string(), z.array(z.string()).nullable())
      .parse(JSON.parse(readFileSync(file, "utf8")));
    if (session in sessions) {
      return sessions[session] ?? undefined;
    }
    return Object.values(sessions).some((r) => r !== null)
      ? UNLINKED
      : undefined;
  } catch {
    return [];
  }
}

/** `file`'s turn recipients to rewrite: empty when absent, undefined when it is there but can't be read. */
function recipientsToRewrite(file: string) {
  if (!existsSync(file)) {
    return {};
  }
  try {
    return z
      .record(z.string(), z.array(z.string()).nullable())
      .parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return undefined;
  }
}

/**
 * Names session `session`'s allowed recipients in `file`, `null` that none limits it, or forgets it (`undefined`, its
 * turn ended); whether it was written. A file that can't be read is left as is, refusing every delegation, never
 * rewritten without the limits it held. One process writes it, whole. Never throws.
 */
export function setTurnRecipients(
  file: string,
  session: string,
  recipients: readonly string[] | null | undefined
) {
  const sessions = recipientsToRewrite(file);
  if (sessions === undefined) {
    return false;
  }
  if (recipients === undefined) {
    Reflect.deleteProperty(sessions, session);
  } else {
    sessions[session] = recipients && [...recipients];
  }
  return writeSessionMap(file, sessions);
}

export const AgentAct = z
  .object({
    at: z.iso.datetime({ offset: true }),
    schemaVersion: z.literal(1),
    /** The session the call ran in: T3's thread (its tool hook's `threadId`), the turn's own session ref. */
    session: z.string().min(1),
    /** What it acted on: the programs a shell ran, the files written; none for an outside tool. */
    target: z.string(),
    tool: z.string().min(1),
  })
  .strict();
export type AgentAct = z.infer<typeof AgentAct>;

/** Appends one act, stamped now, to `file` (none: nowhere). Never throws: a lost line must not fail the agent's call. */
export function recordAgentAct(
  act: Omit<AgentAct, "at" | "schemaVersion">,
  file = process.env[AGENT_ACTS_ENV]
) {
  if (file === undefined || file === "") {
    return;
  }
  try {
    const line = AgentAct.parse({
      ...act,
      at: clock().toISOString(),
      schemaVersion: 1,
    });
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(line)}\n`);
  } catch {
    // best effort
  }
}
