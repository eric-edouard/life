import type { LedgerEntry } from "../records/ledger-entry";
import { stands } from "../records/ledger-entry";

// His items (to-do items, Google tasks) as the ledger holds them: what Life wrote (`changeTodoItem`, its intents too) and what it read
// back as his (`via: "todo_list"`, apps/server/src/host/watcher/inbound.ts), walked in order. An item's target is `<prefix>:<id>`.

/** What `inbound` compares with the backend. `lost`: neither in his lists nor in Recently Deleted. */
export const COMPARED = [
  "completed",
  "deleted",
  "due",
  "flagged",
  "list",
  "lost",
  "notes",
  "priority",
  "title",
  "urgent",
] as const;
/**
 * What the fold keeps of an item (life#242: Life's record is the one source): the compared fields, and what only Life
 * writes, never compared (Life owns recurrence; Apple re-sorts sections; subtasks are write-only): step 2's reflector
 * writes them all from here.
 */
export const KEPT = [...COMPARED, "recurrence", "section", "subtasks"] as const;
export type Fields = Partial<Record<(typeof KEPT)[number], unknown>>;
/** One value per meaning: undefined, null, false, "" and "none" all mean not set, kept as null (JSON keeps a null key). */
export const norm = (v: unknown) =>
  v === undefined || v === null || v === false || v === "" || v === "none"
    ? null
    : v;
/** These of a line's fields, normalised ("clear" on a recurrence stops it: none). */
const pickFrom = (
  fields: readonly (typeof KEPT)[number][],
  o: Record<string, unknown>
): Fields =>
  Object.fromEntries(
    fields.flatMap((f) =>
      f in o
        ? [[f, f === "recurrence" && o[f] === "clear" ? null : norm(o[f])]]
        : []
    )
  );
/** A backend item's fields as `inbound` compares them. */
export const pickCompared = (o: Record<string, unknown>) =>
  pickFrom(COMPARED, o);

export type Field = (typeof COMPARED)[number];

/** An item Life links: `key`, Life's id for it (the line that opened it); its target now (`<prefix>:<id>`, one backend's); what Life left on it; when it was last removed and when Life last wrote to it. */
export interface LedgerTodoItem {
  /** When it was made, and the observation or words it came from (open items' age and merge). */
  at: string;
  /** When it last turned closed (ticked, removed or lost); none while it is open. */
  closedAt?: string;
  deepLinkId?: string;
  fields: Fields;
  key: string;
  /** When he last ticked or removed it (never when a list lost it), kept through a reopen: only moves forward (a record's own instant, `recordInstantsNow`). */
  lastClosedAt?: string;
  ref?: string;
  removedAt?: string;
  target: string;
  tried: Set<string>;
  wrote?: string;
}

const isUnknownArray = (v: unknown): v is unknown[] => Array.isArray(v);

/** One line's mark on a linked to-do item: a try or a partial leaves its fields unsettled (`tried`: the next pass imports what Reminders shows); anything else settles them. */
function apply(it: LedgerTodoItem, a: LedgerEntry) {
  const after = pickFrom(KEPT, a.after);
  const tried = !stands(a);
  const unsure = tried || Boolean(a.error?.startsWith("partial"));
  it.wrote = a.via === "todo_list" ? it.wrote : a.at;
  for (const f of KEPT) {
    if (!(f in after)) {
      continue;
    }
    const v = after[f];
    if (unsure) {
      it.tried.add(f);
    } else {
      // Reminders adds steps, never replaces them: the fold keeps every step written.
      it.fields[f] =
        f === "subtasks" && isUnknownArray(v)
          ? [
              ...(isUnknownArray(it.fields.subtasks) ? it.fields.subtasks : []),
              ...v,
            ]
          : v;
      it.tried.delete(f);
    }
  }
  if (!tried) {
    it.deepLinkId =
      typeof a.after.deepLinkId === "string"
        ? a.after.deepLinkId
        : it.deepLinkId;
    it.removedAt =
      after.deleted !== undefined && after.deleted !== null
        ? a.at
        : it.removedAt;
    const closed = !isOpenTodoItem(it);
    it.closedAt = closed ? (it.closedAt ?? a.at) : undefined;
    it.lastClosedAt = isTickedOrRemoved(it) ? it.closedAt : it.lastClosedAt;
  }
  return tried;
}

/** Every item Life links, by its target now: what the ledger says Life left on it, and the fields it tried to write that are not settled. */
export function todoItemsOf(
  actions: readonly LedgerEntry[],
  items = new Map<string, LedgerTodoItem>()
) {
  for (const a of actions) {
    const n = a.target;
    // A move can give a new id: the line's `before` has the old one (in the same backend).
    const beforeId = a.before?.id;
    const from =
      beforeId === undefined
        ? n
        : `${n.slice(0, n.indexOf(":"))}:${
            typeof beforeId === "string" ||
            typeof beforeId === "number" ||
            typeof beforeId === "boolean"
              ? `${beforeId}`
              : JSON.stringify(beforeId)
          }`;
    const opens =
      (a.kind === "add" || a.kind === "import") && a.result === "ok";
    const previous = items.get(from);
    const it: LedgerTodoItem | undefined =
      (previous
        ? {
            ...previous,
            fields: { ...previous.fields },
            tried: new Set(previous.tried),
          }
        : undefined) ??
      (opens
        ? {
            at: a.at,
            fields: {},
            key: a.id,
            ref: a.instruction?.ref,
            target: n,
            tried: new Set(),
          }
        : undefined);
    if (previous && it) {
      items.set(from, it);
    }
    if (
      it &&
      a.target.includes(":") &&
      a.result !== "duplicate" &&
      !apply(it, a)
    ) {
      items.delete(from);
      items.set(n, it);
      it.target = n;
    }
  }
  return items;
}

/** Whether ledger line `l` ticked or removed an item (one that stands): his act on it, never a list that lost it. */
export const isTickOrRemoval = (l: LedgerEntry) =>
  stands(l) &&
  l.target.includes(":") &&
  Boolean(norm(l.after.completed) ?? norm(l.after.deleted));

/** Whether an item stands ticked or removed: ended by him. One his lists only lost is neither this nor open. */
export const isTickedOrRemoved = ({
  fields: f,
}: Pick<LedgerTodoItem, "fields">) => Boolean(f.completed ?? f.deleted);

/** Whether an item is still open: not ticked, not removed, not lost. */
export const isOpenTodoItem = ({ fields: f }: Pick<LedgerTodoItem, "fields">) =>
  !(Boolean(f.completed) || Boolean(f.deleted) || Boolean(f.lost));

/** His items still open, as the ledger holds them: of one backend (`prefix`) or all. */
export const openTodoItemsOf = (
  actions: readonly LedgerEntry[],
  prefix?: string
) =>
  [...todoItemsOf(actions).values()].filter(
    (it) =>
      isOpenTodoItem(it) &&
      (prefix === undefined || it.target.startsWith(`${prefix}:`))
  );
