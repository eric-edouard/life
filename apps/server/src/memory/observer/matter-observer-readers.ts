import { clock, daysBefore } from "../../core/clock";
import { payments } from "../../payments/backend";
import { paymentLineOf, sanitizePaymentAccount } from "../../payments/contract";
import type { MatterStepKind, RawRef } from "../../records/matter-event";
import type { ProjectShown } from "../../records/project";
import { projectsShownOf } from "../../records/project";
import type { LedgerTodoItem } from "../../todo-list/todo-items-from-ledger";
import { readStoredAppointments } from "../appointments/appointments";
import { deletionsNow } from "../corrections/corrections";
import { deletedWordsOf } from "../corrections/deletions";
import type { ChatState, MatterBatchItem } from "../matters/matter-candidates";
import type { FreshRead } from "../matters/matter-support";
import type { MatterView } from "../matters/matters";
import { readMatterBookAndTodoItems } from "../matters/matters";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import { search } from "../search/search";
import { dayNow } from "../time/zone-store";
import type {
  ObserverReadResult,
  ReadRequest,
  SpokenTurn,
} from "./matter-reread";
import {
  readSourceAgain,
  readTurnsNear,
  readUnitForObserver,
  unavailable,
} from "./matter-reread";

// The matter observer's read-only lookups (`matter-observer.ts`): answered from Life's deletion-aware readers
// by default (offline-safe, no network).

const MOST_NOTE = 2000;

export interface ShownStep {
  due?: string;
  kind: MatterStepKind;
  /** The to-do item's own note (`todoNotes`): what the step is really about, read before it ends. */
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
  /** Each to-do item's own note, by its ledger key. */
  todoNotes?: () => Promise<ReadonlyMap<string, string>>;
  /** The spoken turns around a cited one, to find which hold the words quoted from it. */
  turnsNear: (ref: string) => Promise<readonly SpokenTurn[]>;
  unit: (
    req: Extract<ReadRequest, { kind: "unit" }>
  ) => Promise<ObserverReadResult>;
}

/** Each to-do item's own note by its key, words he deleted left out. */
const todoNotesOf = (
  items: readonly Pick<LedgerTodoItem, "fields" | "key">[]
) => {
  const d = deletionsNow();
  return new Map(
    items.flatMap((it) =>
      typeof it.fields.notes === "string"
        ? [
            [
              it.key,
              deletedWordsOf(it.key, it.fields.notes, d).slice(0, MOST_NOTE),
            ] as const,
          ]
        : []
    )
  );
};

const isMatterStepKind = (k: string): k is MatterStepKind =>
  k === "episode" ||
  k === "news" ||
  k === "promise" ||
  k === "to_do" ||
  k === "todo_item" ||
  k === "waiting_on_someone";

const openStepsOf = (book: readonly MatterView[]) =>
  new Map(
    book.map((v) => [
      v.id,
      v.openSteps.flatMap((s): ShownStep[] =>
        isMatterStepKind(s.kind)
          ? [
              {
                kind: s.kind,
                ref: s.ref,
                text: s.text,
                ...(typeof s.when === "string" && s.when !== ""
                  ? { due: s.when }
                  : {}),
              },
            ]
          : []
      ),
    ])
  );

async function readBookNow(today: string): Promise<
  | (Awaited<ReturnType<typeof readMatterBookAndTodoItems>> & {
      people: People;
    })
  | undefined
> {
  try {
    const people = await readPeople();
    return { ...(await readMatterBookAndTodoItems(people, today)), people };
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
        const filtered =
          typeof q === "string" && q !== ""
            ? list.filter((p) =>
                `${p.merchant} ${p.note ?? ""} ${p.category ?? ""}`
                  .toLowerCase()
                  .includes(q)
              )
            : list;
        const sliced = filtered.slice(0, 30).map(sanitizePaymentAccount);
        const fresh: Record<string, FreshRead> = Object.fromEntries(
          sliced.map((p) => [
            p.id,
            { at: p.paidAt ?? p.date, record: "raw", text: paymentLineOf(p) },
          ])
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
    todoNotes: async () => todoNotesOf((await bookNow())?.todoItems ?? []),
    turnsNear: readTurnsNear,
    unit: readUnitForObserver,
  };
}

export async function runRead(
  req: Exclude<ReadRequest, { kind: "matter" }>,
  readers: ObserverReaders,
  skill?: (id: string) => unknown
): Promise<ObserverReadResult> {
  switch (req.kind) {
    case "skill": {
      const payload = skill?.(req.id);
      return payload !== undefined
        ? { request: req, status: "ok", payload, fresh: {} }
        : unavailable(req);
    }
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
