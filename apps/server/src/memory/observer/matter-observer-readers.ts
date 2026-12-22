import { clock, daysBefore } from "../../core/clock";
import { payments } from "../../payments/backend";
import { paymentLineOf, sanitizePaymentAccount } from "../../payments/contract";
import type { MatterStepKind, RawRef } from "../../records/matter-event";
import type { ProjectShown } from "../../records/project";
import { projectsShownOf } from "../../records/project";
import { todoItemsOf } from "../../todo-list/todo-items-from-ledger";
import { readStoredAppointments } from "../appointments/appointments";
import { deletionsNow } from "../corrections/corrections";
import { deletedWordsOf } from "../corrections/deletions";
import { readLedger } from "../ledger/read-ledger";
import type { ChatState, MatterBatchItem } from "../matters/matter-candidates";
import type { FreshRead } from "../matters/matter-support";
import type { MatterView } from "../matters/matters";
import { readMatterBook } from "../matters/matters";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import { search } from "../search/search";
import { dayNow } from "../time/zone-store";
import type { ObserverReadResult, ReadRequest } from "./matter-reread";
import {
  readSourceAgain,
  readUnitForObserver,
  unavailable,
} from "./matter-reread";

// The matter observer's read-only lookups (`matter-observer.ts`): answered from Life's deletion-aware readers
// by default (offline-safe, no network).

const MOST_NOTE = 2000;

export interface ShownStep {
  due?: string;
  kind: MatterStepKind;
  /** The to-do item's own note (`todoNote`): what the step is really about, read before it ends. */
  note?: string;
  ref: string;
  text: string;
}

export interface ObserverReaders {
  appointments: () => Promise<ObserverReadResult>;
  /** Local chat state (muted, archived, silenced) for an arrival item, supplied as observer context. */
  chatState?: (
    item: Pick<MatterBatchItem, "channel" | "chat" | "people">
  ) => ChatState | undefined;
  /** Each matter's open steps as his card shows them (the matter book), by matter id: what an update may end. */
  openSteps: () => Promise<ReadonlyMap<string, readonly ShownStep[]>>;
  payments: (
    req: Extract<ReadRequest, { kind: "payments" }>
  ) => Promise<ObserverReadResult>;
  /** Each of `ids` as he wrote it in `truth/` (never Life's reading of it), those he wrote only. */
  projects: (ids: readonly string[]) => Promise<readonly ProjectShown[]>;
  search: (
    req: Extract<ReadRequest, { kind: "search" }>
  ) => Promise<ObserverReadResult>;
  /** One record a model cites, read again now, before a write may rest on it. */
  source: (cited: Pick<RawRef, "at" | "ref">) => Promise<FreshRead | undefined>;
  /** The note a to-do item holds now, by its ledger key; none for any other ref. */
  todoNote?: (ref: string) => string | undefined;
  unit: (
    req: Extract<ReadRequest, { kind: "unit" }>
  ) => Promise<ObserverReadResult>;
}

/** Each to-do item's own note by its key, words he deleted left out; the ledger is read once, at the first ask. */
const todoNoteReader = () => {
  let notes: Map<string, string> | undefined;
  return (ref: string) => {
    if (!notes) {
      const d = deletionsNow();
      notes = new Map(
        [...todoItemsOf(readLedger()).values()].flatMap((it) =>
          typeof it.fields.notes === "string"
            ? [[it.key, deletedWordsOf(it.key, it.fields.notes, d)] as const]
            : []
        )
      );
    }
    return notes.get(ref)?.slice(0, MOST_NOTE);
  };
};

const openStepsOf = (book: readonly MatterView[]) =>
  new Map(
    book.map((v) => [
      v.id,
      v.openSteps.map((s): ShownStep => ({
        kind: s.kind as MatterStepKind,
        ref: s.ref,
        text: s.text,
        ...(s.when ? { due: s.when } : {}),
      })),
    ])
  );

async function readBookNow(
  today: string
): Promise<{ book: MatterView[]; people: People } | undefined> {
  try {
    const people = await readPeople();
    return { book: await readMatterBook(people, today), people };
  } catch {
    return undefined; // unreadable: the look goes on without the book
  }
}

/** Default read-only lookups backed by Life's own deletion-aware readers (offline-safe, no network). */
export function defaultObserverReaders(
  now: Date = clock(),
  extraRefs: (ref: string) => readonly string[] = () => [],
  chatState?: ObserverReaders["chatState"]
): ObserverReaders {
  const today = dayNow(now);
  let read: ReturnType<typeof readBookNow> | undefined;
  const bookNow = () => {
    read ??= readBookNow(today);
    return read;
  };
  return {
    appointments: () => {
      try {
        const stored = readStoredAppointments();
        if (!stored) {
          return Promise.resolve(unavailable({ kind: "appointments" }));
        }
        const fresh: Record<string, FreshRead> = Object.fromEntries(
          stored.appointments.map((a) => [a.id, { record: "derived" }])
        );
        return Promise.resolve({
          fresh,
          payload: stored.appointments.slice(0, 50),
          request: { kind: "appointments" },
          status: "ok",
        });
      } catch {
        return Promise.resolve(unavailable({ kind: "appointments" }));
      }
    },
    ...(chatState ? { chatState } : {}),
    openSteps: async () => {
      const book = await bookNow();
      return book ? openStepsOf(book.book) : new Map<string, ShownStep[]>();
    },
    payments: async (req) => {
      try {
        const backend = payments();
        if (!backend) {
          return unavailable(req);
        }
        const list = await backend.between(
          req.from ?? daysBefore(today, 30),
          req.to ?? today
        );
        const q = req.query?.toLowerCase();
        const filtered = q
          ? list.filter((p) =>
              `${p.merchant} ${p.note ?? ""} ${p.category ?? ""}`
                .toLowerCase()
                .includes(q)
            )
          : list;
        const sliced = filtered.slice(0, 30).map(sanitizePaymentAccount);
        const fresh: Record<string, FreshRead> = Object.fromEntries(
          sliced.map((p) => [p.id, { record: "raw", text: paymentLineOf(p) }])
        );
        return { fresh, payload: sliced, request: req, status: "ok" };
      } catch {
        return unavailable(req);
      }
    },
    projects: async (ids) => {
      const book = await bookNow();
      return projectsShownOf(book?.people.truth.projects ?? [], ids);
    },
    search: async (req) => {
      try {
        const text = await search(req.query, req, extraRefs);
        const payload = text.slice(0, 12_000);
        return { fresh: {}, payload, request: req, status: "ok" };
      } catch {
        return unavailable(req);
      }
    },
    source: readSourceAgain,
    todoNote: todoNoteReader(),
    unit: readUnitForObserver,
  };
}

export async function runRead(
  req: Exclude<ReadRequest, { kind: "matter" }>,
  readers: ObserverReaders
): Promise<ObserverReadResult> {
  switch (req.kind) {
    case "unit":
      return await readers.unit(req);
    case "search":
      return await readers.search(req);
    case "payments":
      return await readers.payments(req);
    case "appointments":
      return await readers.appointments();
    default: {
      const exhaustive: never = req;
      return unavailable(exhaustive);
    }
  }
}
