import type { Database } from "bun:sqlite";

import type {
  AssignmentRow,
  SelectedEvent,
} from "../../agent-service-reads/agent-service-read";
import {
  hasStandingAsk,
  isStandingAskEvent,
} from "../../agent-service-reads/requested-work";
import type { MessagePayload } from "../../events/events";
import { MESSAGE_RECEIVED } from "../../events/events";
import type { MatterWake } from "../../host/matters/matter-waits";
import { MATTER_WOKE } from "../../host/matters/matter-waits";
import { sourceRefOf } from "../../memory/corrections/deletions";
import { OWNER } from "../../memory/identity/read-truth";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { isMatterAuthorizedForUnattendedWork } from "../../memory/matters/matter-subject";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import { parseRef } from "../../memory/refs/refs";
import { isReplyMatterKeyOf } from "../../memory/replies/reply-matter";
import { messageSenderOf } from "../../memory/units/message-by-id";
import type { AgentPower } from "../runtimes/contract";

// An agent's power matches who started its work (SECURITY.md, "Agents"; the owner's yes of 17 Dec 2026): work he opened,
// a matter involving someone he knows or holding a step of his own, or one a message under his `direct` brought
// (`isStandingAskOf`: its sender is the known person), runs as one of his sessions in full; work an
// unknown sender's words alone started runs read-only (`reads`) on every runtime, as does a reply matter any unknown
// sender wrote in. Read per turn, never stored.

/** The message event `e` tells of, as a ref: the one that came, or the one that woke its matter; none otherwise. */
const messageRefOfEvent = (
  e: Pick<SelectedEvent, "name" | "payload">
): string | undefined => {
  if (e.name === MESSAGE_RECEIVED) {
    const { id, source } = JSON.parse(e.payload) as Partial<MessagePayload>;
    return sourceRefOf(source, id ?? "");
  }
  return e.name === MATTER_WOKE
    ? (JSON.parse(e.payload) as Partial<MatterWake>).source?.sourceRef
    : undefined;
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

/**
 * `powerOf` assignment `s`, its matter and the people read now; `reads` for no assignment or a read that fails. On an
 * inferred reply matter, `events` handed to it count too: a stranger's message is `reads` before the observer reads it.
 * On any other matter that only his standing ask vouches for, one event from anyone he doesn't know is `reads` again.
 */
export const readAssignmentPower = async (
  db: Database,
  s: Pick<AssignmentRow, "id" | "matter_id" | "opened_by"> | null | undefined,
  events: readonly Pick<SelectedEvent, "name" | "payload">[] = []
): Promise<AgentPower> => {
  if (s === null || s === undefined) {
    return "reads";
  }
  if (s.opened_by === "owner") {
    return "full";
  }
  const id = s.matter_id;
  try {
    const people = await readPeople();
    const matter =
      id === null ? undefined : readMatterById(readMergedInto()(id));
    const isKnown = (e: (typeof events)[number]) =>
      isStandingAskEvent(s, e) || isFromKnownWriter(e, people);
    if (
      matter?.origin === "inferred" &&
      isReplyMatterKeyOf(matter.matterKey) &&
      !events.every(isKnown)
    ) {
      return "reads";
    }
    return hasStandingAsk(db, s) && events.every(isKnown)
      ? "full"
      : powerOf(s, matter, people);
  } catch {
    return "reads";
  }
};
