import { join } from "node:path";

import { z } from "zod";

import { clock, MIN } from "../../core/clock";
import { readJsonIfThere } from "../../core/files";
import { newId } from "../../core/hash";
import { OWNER_ASKER } from "../../core/life-names";
import { withSyncLock } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone } from "../../core/refused";
import { writePrivate } from "../../core/secret";
import type { DeletionThreadReads } from "../../memory/delete-from-memory";
import { DeletionRequest } from "../../memory/delete-from-memory";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { deleteFromMemoryAndTodoItems } from "./deletion-door";

// Card-bound memory deletions asked by a connected assistant (`delete_from_memory` with `confirm` from a non-owner
// OAuth app): persisted under 0600 with a 10-minute expiry, guarded by a cross-process lock for both reads and writes,
// never writing `said` or raw `cuts` phrases into append-only `requests-for-owner.jsonl`, and executed strictly once
// when the owner taps Delete in his own Life app.

export const PENDING_DELETION_TTL_MS = 10 * MIN;

let registeredThreadReads: DeletionThreadReads | null = null;

/** Registers `deletionThreadReads` from the connector surface without creating a `host-acts -> host-life-thread` cycle. */
export function setPendingDeletionThreadReads(
  thread: DeletionThreadReads
): void {
  registeredThreadReads = thread;
}

const PendingDeletionEntrySchema = z
  .object({
    expiresAt: z.string().min(1),
    request: DeletionRequest,
    requestedAt: z.string().min(1),
  })
  .strict();

const PendingDeletionsMapSchema = z.record(
  z.string().min(1),
  PendingDeletionEntrySchema
);

type PendingDeletionEntry = z.infer<typeof PendingDeletionEntrySchema>;

const pendingDeletionsPathOf = (dir: string) =>
  join(dir, "pending-deletions.json");
const pendingDeletionsLockOf = (dir: string) =>
  join(dir, "pending-deletions.lock");

function pruneExpired(
  entries: Readonly<Record<string, PendingDeletionEntry>>,
  nowMs: number
): {
  changed: boolean;
  kept: Record<string, PendingDeletionEntry>;
} {
  const kept: Record<string, PendingDeletionEntry> = {};
  let changed = false;
  for (const [id, entry] of Object.entries(entries)) {
    const exp = Date.parse(entry.expiresAt);
    if (Number.isFinite(exp) && exp > nowMs) {
      kept[id] = entry;
    } else {
      changed = true;
    }
  }
  return { changed, kept };
}

function readPendingDeletionsUnlocked(
  dir: string,
  nowMs: number
): { changed: boolean; entries: Record<string, PendingDeletionEntry> } {
  const raw = readJsonIfThere<unknown>(pendingDeletionsPathOf(dir));
  if (raw === undefined) {
    return { changed: false, entries: {} };
  }
  const parsed = PendingDeletionsMapSchema.safeParse(raw);
  if (!parsed.success) {
    return { changed: false, entries: {} };
  }
  const { changed, kept } = pruneExpired(parsed.data, nowMs);
  return { changed, entries: kept };
}

function writePendingDeletionsUnlocked(
  dir: string,
  entries: Readonly<Record<string, PendingDeletionEntry>>
): void {
  const sorted = Object.entries(entries).toSorted(([a], [b]) =>
    a.localeCompare(b)
  );
  writePrivate(
    pendingDeletionsPathOf(dir),
    `${JSON.stringify(Object.fromEntries(sorted), null, 2)}\n`
  );
}

/** Whether `ref` is an unexpired pending memory deletion card waiting for owner confirmation. */
export function isPendingDeletion(
  ref: string,
  dir = LIFE_STATE_DIR,
  nowMs = clock().getTime()
): boolean {
  return withSyncLock(pendingDeletionsLockOf(dir), () => {
    const { entries } = readPendingDeletionsUnlocked(dir, nowMs);
    return Object.hasOwn(entries, ref);
  });
}

/**
 * Builds the plain request card for confirming a connected assistant's deletion request.
 * Never includes `said` or raw `cuts` phrases so deleted words never enter append-only `requests-for-owner.jsonl`;
 * `cardLines` is what the preview says it does to his cards.
 */
export function pendingDeletionAskOf(
  request: DeletionRequest,
  cardLines: readonly string[],
  now: Date
) {
  const refCount = request.refs.length;
  const cutCount = request.cuts.length;
  const parts: string[] = [];
  if (refCount > 0) {
    parts.push(`${refCount} ${refCount === 1 ? "item" : "items"}`);
  }
  if (cutCount > 0) {
    parts.push(`${cutCount} ${cutCount === 1 ? "text cut" : "text cuts"}`);
  }
  const summaryLines = [
    "A connected assistant asked to delete from your memory.",
    ...(parts.length > 0 ? [`Scope: ${parts.join(" and ")}.`] : []),
    ...cardLines,
    "Originals in your apps and backups are not affected.",
  ];
  return {
    ask: "Confirm memory deletion",
    context: summaryLines.join("\n"),
    deadline: new Date(now.getTime() + PENDING_DELETION_TTL_MS).toISOString(),
    onSilence: null,
    options: [
      { id: "allow", label: "Delete" },
      { icon: "no" as const, id: "deny", label: "Keep" },
    ],
    push: "now" as const,
    question: "Delete these items from your memory?",
    recommended: "deny",
    title: "Delete from memory",
  };
}

/**
 * Reserves a card id, persists the deletion request under 0600, and submits the confirmation card to his phone and Mac.
 */
export async function submitPendingDeletion(
  request: DeletionRequest,
  cardLines: readonly string[],
  dir = LIFE_STATE_DIR
): Promise<{
  confirm: string;
  message: string;
  pendingApproval: true;
  ref: string;
}> {
  const now = clock();
  const id = newId("dec");
  const entry: PendingDeletionEntry = {
    expiresAt: new Date(now.getTime() + PENDING_DELETION_TTL_MS).toISOString(),
    request,
    requestedAt: now.toISOString(),
  };
  withSyncLock(pendingDeletionsLockOf(dir), () => {
    const { entries } = readPendingDeletionsUnlocked(dir, now.getTime());
    writePendingDeletionsUnlocked(dir, { ...entries, [id]: entry });
  });
  const submitted = await submitOwnerRequest(
    OWNER_ASKER,
    pendingDeletionAskOf(request, cardLines, now),
    now,
    undefined,
    { requestId: id }
  );
  if (submitted.id !== id) {
    await settlePendingDeletion(id, [], dir);
  }
  return {
    confirm: request.confirm ?? "",
    message:
      "Waiting for confirmation in Life on your phone or Mac before deleting from memory.",
    pendingApproval: true,
    ref: submitted.id,
  };
}

const NOTHING_DELETED =
  "What this would delete has changed since Life asked you, so nothing was deleted. Ask the assistant again.";

/**
 * Refuses his Delete on card `requestId`, before his answer is written, when the deletion now reaches something else than
 * he was shown: the card stays open and says so under its buttons.
 */
export async function refuseChangedPendingDeletion(
  requestId: string,
  chosenOptions: readonly string[],
  dir = LIFE_STATE_DIR,
  nowMs = clock().getTime(),
  thread: DeletionThreadReads | null = registeredThreadReads
): Promise<void> {
  if (!chosenOptions.includes("allow") || thread === null) {
    return;
  }
  const entry = withSyncLock(
    pendingDeletionsLockOf(dir),
    () => readPendingDeletionsUnlocked(dir, nowMs).entries[requestId]
  );
  if (entry === undefined) {
    return;
  }
  const now = await deleteFromMemoryAndTodoItems(
    { ...entry.request, confirm: undefined },
    thread,
    { mayRemoveSavedLine: false }
  );
  if (!("confirm" in now) || now.confirm !== entry.request.confirm) {
    throw notDone(NOTHING_DELETED);
  }
}

/**
 * Settles a card-bound pending memory deletion strictly once on owner answer from his own Life app.
 * Deletes the persisted entry before executing so a failed or repeated call never retries, and enforces expiry. Throws
 * when nothing was deleted because the set changed since `refuseChangedPendingDeletion` read it.
 */
export async function settlePendingDeletion(
  requestId: string,
  chosenOptions: readonly string[],
  dir = LIFE_STATE_DIR,
  nowMs = clock().getTime(),
  thread: DeletionThreadReads | null = registeredThreadReads
): Promise<{ deleted: boolean; result?: unknown } | null> {
  const entry = withSyncLock(
    pendingDeletionsLockOf(dir),
    (): PendingDeletionEntry | null => {
      const { changed, entries } = readPendingDeletionsUnlocked(dir, nowMs);
      const match = entries[requestId];
      if (match === undefined) {
        if (changed) {
          writePendingDeletionsUnlocked(dir, entries);
        }
        return null;
      }
      const { [requestId]: _gone, ...remaining } = entries;
      writePendingDeletionsUnlocked(dir, remaining);
      return match;
    }
  );
  if (entry === null) {
    return null;
  }
  if (!chosenOptions.includes("allow")) {
    return { deleted: false };
  }
  if (thread === null) {
    throw new Error("Pending deletion thread reads are not configured.");
  }
  const result = await deleteFromMemoryAndTodoItems(entry.request, thread, {
    mayRemoveSavedLine: false,
  });
  if (!("reindexed" in result)) {
    throw notDone(NOTHING_DELETED);
  }
  return { deleted: true, result };
}
