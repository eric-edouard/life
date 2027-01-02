import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import { z } from "zod";

import type { AgentPower } from "../core/agent-role";
import { parseJsonWith } from "../core/json";
import { AGENT_SERVICE_STORE } from "../core/paths";
import { requestedWorkSince } from "../core/settings";
import { openReadOnly } from "../core/sqlite";
import { MESSAGE_RECEIVED } from "../events/events";
import { sourceRefOf } from "../memory/corrections/deletions";
import { OWNER } from "../memory/identity/read-truth";
import { isStandingAskOf } from "../memory/matters/matter-direct";
import {
  readMatterById,
  readMergedInto,
} from "../memory/matters/matter-index-reads";
import { isMatterAuthorizedForUnattendedWork } from "../memory/matters/matter-subject";
import type { People } from "../memory/people/read-people";
import { readPeople, withWakingSenders } from "../memory/people/read-people";
import { parseRef } from "../memory/refs/refs";
import { isReplyMatterKeyOf } from "../memory/replies/reply-matter";
import { messageSenderOf } from "../memory/units/message-by-id";
import { rolePolicyOf } from "./agent-role-policy";
import type { AgentRow, AssignmentRow } from "./agent-service-read";
import { agentOf, assignmentOf } from "./agent-service-read";
import {
  isStandingAskEvent,
  readHandedByTurn,
  readStandingAskOf,
} from "./requested-work";
import type { SelectedEvent } from "./turn-event-reads";
import { isHisOwn, MATTER_WOKE_EVENT } from "./wake-policy";

// An agent's power matches who started its work (SECURITY.md, "Agents"; the owner's yes of 17 Dec 2026): work he opened,
// or a matter involving someone he knows or holding a step of his own, runs as one of his sessions in full; work an
// unknown sender's words alone started runs read-only (`reads`) on every runtime, as does a reply matter any unknown
// sender wrote in. Work his standing ask alone lets run (`readStandingAskOf`) is full only until a stranger's message
// reaches it (`isLastWordStrangers`). Read per turn, never stored.

/** What a matter's watch hears that no one wrote him: a payment, his arrival, a recorded conversation he was in. */
const NO_MESSAGE = new Set(["payments", "places", "voice"]);

const MessageEventRef = z.object({
  id: z.string().optional(),
  source: z.string().optional(),
});

const MatterWokeEventRef = z.object({
  source: z
    .object({
      channel: z.string().optional(),
      sourceRef: z.string().optional(),
    })
    .optional(),
  why: z.string().optional(),
});

/**
 * The message event `e` tells of, as a ref: the one that came, or the one that woke its matter; none otherwise. Observer
 * news of a recorded turn is someone's words, so it counts as one, as does anything from a channel not named above.
 */
export const messageRefOfEvent = (
  e: Pick<SelectedEvent, "name" | "payload">
): string | undefined => {
  if (e.name === MESSAGE_RECEIVED) {
    const { id, source } = parseJsonWith(e.payload, MessageEventRef, e.name);
    return sourceRefOf(source, id ?? "");
  }
  if (e.name !== MATTER_WOKE_EVENT) {
    return undefined;
  }
  const { source, why } = parseJsonWith(e.payload, MatterWokeEventRef, e.name);
  return why === "watch" && NO_MESSAGE.has(source?.channel ?? "")
    ? undefined
    : source?.sourceRef;
};

/** Whether event `e` tells of no message, or of one he or someone he knows wrote; a message Life can't open is neither. */
const isFromKnownWriter = (
  e: Pick<SelectedEvent, "name" | "payload">,
  people: Pick<People, "isKnownWriter">
): boolean => {
  const ref = messageRefOfEvent(e);
  if (ref === undefined) {
    return true;
  }
  const by = messageSenderOf(ref);
  const read = parseRef(ref);
  return (
    by === OWNER ||
    (by !== undefined &&
      people.isKnownWriter(by, "source" in read ? read.source : undefined))
  );
};

/**
 * What assignment `s`'s turn may do: `full` when he opened it, or its matter passes the trust boundary
 * (`isMatterAuthorizedForUnattendedWork`); `reads` otherwise, a matter not read (none, or its index unavailable) included.
 */
export const powerOf = (
  s: Pick<AssignmentRow, "opened_by">,
  matter:
    | Parameters<typeof isMatterAuthorizedForUnattendedWork>[0]
    | null
    | undefined,
  people: Pick<People, "isKnownToHim" | "isKnownWriter">
): AgentPower =>
  s.opened_by === "owner" ||
  (matter && isMatterAuthorizedForUnattendedWork(matter, people))
    ? "full"
    : "reads";

type MatterRead = NonNullable<ReturnType<typeof readMatterById>>;

/**
 * Whether, on work a standing ask authorizes, a stranger's message is newer than anything that could clear it. `turns` are
 * the events of the turn about to run, then those each earlier turn was handed, newest first. The first to decide does: a
 * message of no one he knows (a guess or one Life can't open included) makes its turn and every later one read-only, until
 * a turn brings his own words (`isHisOwn`) or a message under his `direct` (`isStandingAskOf`) and no stranger's beside it.
 */
const isLastWordStrangers = (
  turns: readonly (readonly Pick<SelectedEvent, "name" | "payload">[])[],
  s: Pick<AssignmentRow, "matter_id">,
  matter: MatterRead,
  people: People
): boolean =>
  withWakingSenders(people, (senderOfRef) => {
    for (const events of turns) {
      let isCleared = false;
      for (const e of events) {
        const ref = messageRefOfEvent(e);
        if (isHisOwn(e) || isStandingAskEvent(s, e)) {
          isCleared = true;
        } else if (ref !== undefined) {
          const sent = senderOfRef(ref);
          if (sent === undefined) {
            return true;
          }
          // Her words heard by its worker's own wait are as new as those the observer brings.
          isCleared ||= isStandingAskOf(matter, {
            source: { ...sent, sourceRef: ref },
            why: "news",
          });
        }
      }
      if (isCleared) {
        return false;
      }
    }
    return false;
  });

/**
 * Synchronous power decision when it needs no disk read: `reads` for no assignment, a judged reminder, or a read-only
 * role (`peers`, `plugin_chat`, `host_update`); `full` for ordinary work the owner opened; `undefined` when
 * `readAssignmentPower` must read the matter and people.
 */
export const knownAssignmentPowerOf = (
  db: Database,
  s:
    | (Pick<AssignmentRow, "opened_by"> &
        Partial<Pick<AssignmentRow, "agent_id" | "reminder_id">>)
    | null
    | undefined,
  knownRole?: AgentRow["role"]
): AgentPower | undefined => {
  if (s === null || s === undefined || typeof s.reminder_id === "string") {
    return "reads";
  }
  const agentRole =
    knownRole !== undefined
      ? knownRole
      : typeof s.agent_id === "string"
        ? agentOf(db, s.agent_id)?.role
        : undefined;
  const fixedPower = rolePolicyOf(agentRole)?.fixedPower;
  if (fixedPower !== undefined) {
    return fixedPower;
  }
  return s.opened_by === "owner" ? "full" : undefined;
};

/**
 * Reads an assignment's matter and people to decide power after `knownAssignmentPowerOf(db, s)` returned `undefined`.
 */
export const readMatterAssignmentPower = async (
  db: Database,
  s: Pick<AssignmentRow, "id" | "matter_id" | "opened_by">,
  events: readonly Pick<SelectedEvent, "name" | "payload">[] = []
): Promise<AgentPower> => {
  const id = s.matter_id;
  try {
    const people = await readPeople();
    const matter =
      id === null ? undefined : readMatterById(readMergedInto()(id));
    if (
      matter?.origin === "inferred" &&
      isReplyMatterKeyOf(matter.matterKey) &&
      !events.every((e) => isFromKnownWriter(e, people))
    ) {
      return "reads";
    }
    const power = powerOf(s, matter, people);
    const ask =
      matter?.origin === "inferred" &&
      (power === "reads" || requestedWorkSince() !== undefined)
        ? readStandingAskOf(db, s)
        : undefined;
    if (!matter || ask === undefined) {
      return power;
    }
    return (ask === "inForce" || power === "full") &&
      !isLastWordStrangers(
        [events, ...readHandedByTurn(db, s)],
        s,
        matter,
        people
      )
      ? "full"
      : "reads";
  } catch {
    return "reads";
  }
};

/**
 * `powerOf` assignment `s`, its matter and the people read now; `reads` for no assignment or a read that fails. On an
 * inferred reply matter, `events` handed to it count too: a stranger's message is `reads` before the observer reads it.
 * Where only his standing ask authorizes the work (under requests-only, or on a matter `powerOf` would not trust), it is
 * `full` until a stranger's message reaches it (`isLastWordStrangers`); an ask since withdrawn grants nothing more.
 */
export const readAssignmentPower = (
  db: Database,
  s:
    | (Pick<AssignmentRow, "id" | "matter_id" | "opened_by"> &
        Partial<Pick<AssignmentRow, "agent_id" | "reminder_id">>)
    | null
    | undefined,
  events: readonly Pick<SelectedEvent, "name" | "payload">[] = []
): Promise<AgentPower> => {
  const known = knownAssignmentPowerOf(db, s);
  if (known !== undefined) {
    return Promise.resolve(known);
  }
  return s
    ? readMatterAssignmentPower(db, s, events)
    : Promise.resolve("reads");
};

/**
 * Open assignment `id`'s matter and power, read now from the agent service's store, for a reader outside it (an admin
 * command's last look, `host/acts/`; a kept sign-in's use): undefined for no store, no such assignment or a closed one.
 */
export const readOpenAssignmentWork = async (
  id: string
): Promise<{ matter: string | undefined; power: AgentPower } | undefined> => {
  if (!existsSync(AGENT_SERVICE_STORE)) {
    return undefined;
  }
  const db = openReadOnly(AGENT_SERVICE_STORE);
  try {
    const s = assignmentOf(db, id);
    return s?.closed_at === null
      ? {
          matter: s.matter_id ?? undefined,
          power: await readAssignmentPower(db, s),
        }
      : undefined;
  } finally {
    db.close();
  }
};
