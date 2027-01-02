// Titles the owner gives, from the phone or through a reader. Each edit carries the time it
// was made and the latest one wins. A phone edit made offline keeps its own time; a time in the
// future is clamped to now. An edit without a time is stamped now.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import {
  inTransaction,
  logChange,
  readConversation,
  updateTitle,
} from "../store/index";

// Drizzle's `.update().returning().get()` omits `| undefined` from its static return type.
const hasRow = (row: unknown): boolean => row !== undefined && row !== null;

// When an edit counts as made: its own time, never later than now.
const editTime = (editedAt: string | null | undefined, now = clock()) =>
  editedAt !== undefined && editedAt !== null && editedAt !== ""
    ? new Date(Math.min(Date.parse(editedAt), now.getTime()))
    : now;

// The owner's title, set (or cleared, with null) unless a later edit is already stored. Two
// edits in the same millisecond: the one that arrives last wins.
// Returns the row as it stands after, or undefined for an unknown conversation.
export function setOwnerTitle(
  db: Db,
  id: string,
  title: string | null,
  editedAt?: string
) {
  const at = editTime(editedAt);
  return inTransaction(db, (tx) => {
    const row = updateTitle(tx, id, title, at);
    if (hasRow(row)) {
      logChange(tx, "conversation", id);
      return row;
    }
    return readConversation(tx, id);
  });
}
