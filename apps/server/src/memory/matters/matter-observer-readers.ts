import { clock, daysBefore } from "../../core/clock";
import { payments } from "../../payments/backend";
import { paymentLineOf } from "../../payments/contract";
import type { MatterSource, MatterStep } from "../../records/matter-version";
import { type ProjectShown, projectsShownOf } from "../../records/truth";
import { readAppointments } from "../appointments";
import { search } from "../search";
import { readPeople } from "../who";
import { dayNow } from "../zones";
import {
  type ObserverReadResult,
  type ReadRequest,
  readSourceAgain,
  readUnitForObserver,
  unavailable,
} from "./matter-reread";
import type { FreshRead } from "./matter-support";
import { type MatterView, readMatterBook } from "./matters";

// The matter observer's read-only lookups (`matter-observer.ts`): what each read request it may make is answered from,
// Life's own deletion-aware readers by default (offline-safe, no network).

export interface ObserverReaders {
  appointments: () => Promise<ObserverReadResult>;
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
  /** One record a model cites, read again now (a message, a voice turn, an observation's or an episode), before a write may rest on it. */
  source: (
    cited: Pick<MatterSource, "at" | "sourceRef">
  ) => Promise<FreshRead | undefined>;
  unit: (
    req: Extract<ReadRequest, { kind: "unit" }>
  ) => Promise<ObserverReadResult>;
}

/** An open step as his card shows it, with its words: the model ends it by its `ref`. */
export type ShownStep = MatterStep & { text: string };

/** Each matter's open steps as the book reads them now, by matter id. */
const openStepsOf = (book: readonly MatterView[]) =>
  new Map(
    book.map((v) => [
      v.id,
      v.openSteps.map(
        (s): ShownStep => ({
          kind: s.kind as MatterStep["kind"],
          ref: s.ref,
          text: s.text,
          ...(s.when ? { due: s.when } : {}),
        })
      ),
    ])
  );

/** The matter book now and the people it was read with; none when it can't be read. */
async function readBookNow(today: string) {
  try {
    const people = await readPeople();
    return { book: await readMatterBook(people, today), people };
  } catch {
    // unreadable: the look goes on without the book
  }
}

/** Default read-only lookups backed by Life's own deletion-aware readers (offline-safe, no network). */
export function defaultObserverReaders(now: Date = clock()): ObserverReaders {
  const today = dayNow(now);
  // The book is read once per set of readers (one look, or a whole sweep), and only when a matter is shown.
  let read: ReturnType<typeof readBookNow> | undefined;
  const bookNow = () => {
    read ??= readBookNow(today);
    return read;
  };
  return {
    appointments: () => {
      try {
        const stored = readAppointments();
        if (!stored) {
          return Promise.resolve(unavailable({ kind: "appointments" }));
        }
        const fresh: Record<string, FreshRead> = {};
        for (const a of stored.appointments) {
          fresh[a.id] = { record: "derived" };
        }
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
        const sliced = filtered.slice(0, 30);
        const fresh: Record<string, FreshRead> = {};
        for (const p of sliced) {
          fresh[p.id] = { record: "raw", text: paymentLineOf(p) };
        }
        return {
          fresh,
          payload: sliced,
          request: req,
          status: "ok",
        };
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
        const text = await search(req.query, {
          ...(req.from ? { from: req.from } : {}),
          ...(req.to ? { to: req.to } : {}),
        });
        return {
          fresh: {},
          payload: text.slice(0, 12_000),
          request: req,
          status: "ok",
        };
      } catch {
        return unavailable(req);
      }
    },
    source: readSourceAgain,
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
