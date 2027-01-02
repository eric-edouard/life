import { digest } from "../../core/hash";
import { readAppended } from "../../core/jsonl";
import { normalize } from "../../memory/identity/party";
import { LEDGER } from "../../memory/store/memory-paths";
import { LedgerEntry, stands } from "../../records/ledger-entry";
import type { Snapshot } from "../../todo-list/backend";
import { openOf } from "../../todo-list/backend";
import type { TodoItem } from "../../todo-list/contract";
import type {
  Field,
  Fields,
  LedgerTodoItem,
} from "../../todo-list/todo-items-from-ledger";
import {
  COMPARED,
  norm,
  pickCompared,
  todoItemsOf,
} from "../../todo-list/todo-items-from-ledger";

// His changes in the actions backend (Reminders, Google Tasks) come back as state, never authority (decision 15, 21 Oct): each linked to-do item is compared
// with what the ledger says Life left there, and a field Life tried to write and could not confirm is learned, never his (#69).
// They may close, reopen, reschedule, re-rank, rename, drop or add an item, never ask, send or change the auto-add permission. Section, order and
// a repeating to-do item's due are Apple's own, never compared; a shared list is never read.

/** A live to-do item's fields, as a change writes them: the compared ones (`pickCompared`). */
const fieldsNow = (r: TodoItem) =>
  pickCompared({
    ...r,
    deleted: false,
    due: openOf(r).due,
    lost: false,
  });
const deepLinkIdOf = (r: TodoItem) => r.deepLink?.split("/").at(-1);

/** One line of his, read from Reminders: never his words (no `instruction`), so nothing can take it for a request. */
const his = (
  prefix: string,
  kind: LedgerEntry["kind"],
  id: string,
  at: string,
  after: Partial<Record<Field, unknown>> & {
    created?: string;
    deepLinkId?: string;
  },
  before?: Record<string, unknown>
): LedgerEntry => ({
  after,
  at,
  before,
  id: `entry_${digest("sha1", `reminders:${id}|${kind}|${at}`, 12)}`,
  kind,
  result: "ok",
  schemaVersion: 1,
  target: `${prefix}:${id}`,
  via: "todo_list",
  why: kind === "import" ? "linked, no change" : "changed on the to-do list",
});

/** A linked item's id in its backend. */
const itemId = (it: LedgerTodoItem) =>
  it.target.slice(it.target.indexOf(":") + 1);

const of = (o: Fields, fs: readonly Field[]) =>
  Object.fromEntries(fs.map((f) => [f, o[f]]));

/** The kinds of a line of his, by the field that names it (else an edit): set, cleared. */
const NAMED = [
  ["deleted", "remove", "restore"],
  ["completed", "done", "undone"],
] as const;

/** How long after Life's write to a to-do item it is left alone: reads lag writes about 2 s, and a pass reads for seconds. */
const LAG_MS = 30_000;

/**
 * A linked to-do item's lines this pass. An `import` (no change of his) records what Life does not know yet: every field
 * on the first pass (a baseline), a field it never wrote, a new id (a move whose answer was lost). Then his changes.
 */
const linesOf = (
  prefix: string,
  it: LedgerTodoItem,
  r: TodoItem | undefined,
  gone: boolean,
  first: boolean,
  at: string
) => {
  const now = r ? fieldsNow(r) : pickCompared({ deleted: gone, lost: !gone });
  // A field Life tried and could not confirm is learned as it is now (an import), never his change.
  const known = (f: Field) =>
    !(first || it.tried.has(f)) &&
    (f in it.fields || f === "deleted" || f === "lost");
  const changed = COMPARED.filter(
    (f) =>
      f in now &&
      known(f) &&
      now[f] !== norm(it.fields[f]) &&
      !(f === "due" && Boolean(r?.recurrence))
  );
  const unknown = COMPARED.filter((f) => f in now && !known(f));
  const id = r?.id ?? itemId(it);
  const rekey = id === itemId(it) ? undefined : { id: itemId(it) };
  // One line of his per pass, named by what matters most in it: a removal or restore, a tick, else an edit.
  const named = NAMED.find(([f]) => changed.includes(f));
  const kind = named ? named[now[named[0]] === true ? 1 : 2] : "edit";
  return [
    // First, so a line after it finds the to-do item by its new id.
    ...(unknown.length > 0 || rekey
      ? [
          his(
            prefix,
            "import",
            id,
            at,
            { ...of(now, unknown), deepLinkId: r && deepLinkIdOf(r) },
            rekey
          ),
        ]
      : []),
    ...(changed.length > 0
      ? [his(prefix, kind, id, at, of(now, changed), of(it.fields, changed))]
      : []),
  ];
};

/**
 * How long until Life's newest write to this backend leaves the lag window (the items a pass leaves alone), for one
 * more pass then; none when no write is in it.
 */
export const lagLeftOf = (prefix: string, ledger: TodoLedger, at: string) => {
  const newest = ledger.get(prefix)?.wrote;
  const left =
    newest !== undefined && newest !== ""
      ? Date.parse(newest) + LAG_MS - Date.parse(at)
      : 0;
  return left > 0 ? left : undefined;
};

interface BackendLedger {
  imported: Set<string>;
  items: Map<string, LedgerTodoItem>;
  pending: Map<string, LedgerEntry>;
  settled: Set<string>;
  wrote?: string;
}
type TodoLedger = Map<string, BackendLedger>;

const addTodoLine = (all: TodoLedger, a: LedgerEntry) => {
  const colon = a.target.indexOf(":");
  if (colon === -1) {
    return;
  }
  const prefix = a.target.slice(0, colon);
  const b = all.get(prefix) ?? emptyBackend();
  all.set(prefix, b);
  todoItemsOf([a], b.items);
  if (a.via !== "todo_list") {
    b.wrote = a.at;
  }
  if (stands(a)) {
    b.settled.add(a.id);
    b.pending.delete(a.id);
  }
  if (a.kind === "import") {
    b.imported.add(normalize(titleOf(a.after.title)));
  }
  if (a.kind === "add" && !b.settled.has(a.id)) {
    b.pending.delete(a.id);
    b.pending.set(a.id, a);
  }
};
const emptyBackend = (): BackendLedger => ({
  imported: new Set(),
  items: new Map(),
  pending: new Map(),
  settled: new Set(),
});
/** The to-do projection of ledger lines, also used for in-memory comparisons. */
export const todoLedgerOf = (lines: readonly LedgerEntry[]) => {
  const all: TodoLedger = new Map();
  for (const a of lines) {
    addTodoLine(all, a);
  }
  return all;
};
/** Only new complete lines are parsed and folded, in place (callers only read it); a replacement starts again. */
export const readTodoLedger = (path = LEDGER) =>
  readAppended(path, LedgerEntry, (): TodoLedger => new Map(), addTodoLine);

/** The lines this pass adds: his changes and his new to-do items (`add`), and imports, which change nothing. */
export const inbound = (s: Snapshot, ledger: TodoLedger, at: string) => {
  // Only this backend's lines: another backend's items (before a switch) are never read here, never marked lost.
  const backend = backendOf(ledger, s.prefix);
  const first = backend.imported.size === 0;
  const byId = new Map(s.live.map((r) => [r.id, r]));
  const byLink = new Map(s.live.map((r) => [deepLinkIdOf(r), r]));
  const lines: LedgerEntry[] = [];
  for (const it of backend.items.values()) {
    const r =
      byId.get(itemId(it)) ??
      (it.deepLinkId !== undefined && it.deepLinkId !== ""
        ? byLink.get(it.deepLinkId)
        : undefined);
    if (r) {
      byId.delete(r.id);
    }
    const gone = s.deleted.some((d) => matchesTodoItem(it, d));
    // Left alone: one Life wrote to moments ago (reads lag writes, and a write may land during the read), one on a
    // shared list (never read), one removed and then purged.
    const listName = typeof it.fields.list === "string" ? it.fields.list : "";
    const alone =
      Date.parse(at) - Date.parse(it.wrote ?? "") < LAG_MS ||
      s.shared.includes(listName) ||
      !(Boolean(r) || gone || it.fields.deleted !== true);
    lines.push(...(alone ? [] : linesOf(s.prefix, it, r, gone, first, at)));
  }
  // Left, linked to nothing: his new to-do item, or Life's add whose answer was lost (or is still coming: it waits).
  const lost = lostAdds(backend);
  for (const r of byId.values()) {
    const tried = lost.get(normalize(r.title));
    if (
      !(
        r.completed ||
        (tried !== undefined &&
          tried !== "" &&
          Date.parse(at) - Date.parse(tried) < LAG_MS)
      )
    ) {
      const after = {
        ...fieldsNow(r),
        created: r.createdDate,
        deepLinkId: deepLinkIdOf(r),
      };
      lines.push(
        his(
          s.prefix,
          first || (tried !== undefined && tried !== "") ? "import" : "add",
          r.id,
          at,
          after
        )
      );
    }
  }
  return lines;
};

const titleOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

const lostAdds = (backend: BackendLedger) =>
  new Map(
    [...backend.pending.values()]
      .filter((a) => !backend.imported.has(normalize(titleOf(a.after.title))))
      .map((a) => [normalize(titleOf(a.after.title)), a.at])
  );

const matchesTodoItem = (it: LedgerTodoItem, d: TodoItem) =>
  d.id === itemId(it) ||
  (it.deepLinkId !== undefined && deepLinkIdOf(d) === it.deepLinkId);

const backendOf = (ledger: TodoLedger, prefix: string) =>
  ledger.get(prefix) ?? emptyBackend();
