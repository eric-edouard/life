import type { Desk } from "../store/desk-writes";

// The turns this process claimed or drives, in memory only: a restart cuts them (`endLostTurns`).

/** An exact assignment-scoped event row frozen at selection and revalidated before dispatch. */
export interface SelectedEvent {
  assignmentId: string;
  eventId: string;
  name: string;
  payload: string;
  receivedAt: string;
  rowid: number;
}

/** In-process state for a turn this process claimed and drives. */
export interface ActiveTurn {
  /** Cancels an opening or running turn (used by Stop, move fencing, unbegun timeout, agent stop). */
  cancel?: () => Promise<void> | void;
  /** True while `tryRemind` is awaiting `runtime.send` for this turn's reminder continuation. */
  isReminding?: boolean;
  /** True while this process actively watches a run for this turn (false while parked on `SessionLive`). */
  isWatched?: boolean;
  /** Exact event rows revalidated and handed to this turn's prompt. */
  selectedEvents?: SelectedEvent[];
  /** What its agent's other assignments woke on, already steered into it (`steerRunningTurns`): each goes once. */
  steeredFacts?: Set<string>;
  /** The model step its run is on (`Run.step`): none on a runtime that names none. */
  step?: () => string | undefined;
  /** Its run's last refusal for his steered words: when, and on which step (`applyRefusal`). Each run's own: pi counts its steps from one. */
  stepRefusal?: { at: number; step?: string };
}

/** The turns this process claimed or watches: any other open turn was started before a restart. */
const activeByDb = new WeakMap<Desk["db"], Map<number, ActiveTurn>>();
function activeIn(db: Desk["db"]) {
  const turns = activeByDb.get(db) ?? new Map<number, ActiveTurn>();
  activeByDb.set(db, turns);
  return turns;
}

/** Tracks turn `turn` as owned by this process (merging any provided fields with an existing entry). */
export function trackActiveTurn(
  db: Desk["db"],
  turn: number,
  patch: Partial<ActiveTurn> = {}
) {
  const map = activeIn(db);
  const current = map.get(turn) ?? {};
  const next: ActiveTurn = {
    ...current,
    isWatched: current.isWatched ?? true,
    ...patch,
  };
  map.set(turn, next);
  return next;
}

export const activeTurnOf = (db: Desk["db"], turn: number) =>
  activeByDb.get(db)?.get(turn);

export const isWatchedTurn = (db: Desk["db"], turn: number) =>
  drivenTurnOf(db, turn) !== undefined;

/** Turn `turn` while a run of this process drives it (watched or reminding): only such a run names its step. */
export const drivenTurnOf = (db: Desk["db"], turn: number) => {
  const active = activeByDb.get(db)?.get(turn);
  return active?.isWatched || active?.isReminding ? active : undefined;
};

/**
 * How long the acts after a steered-word refusal count as the same step when its runtime names no step (`Run.step`:
 * Codex): a model's next step comes only after the refusal's tool result has gone back to it, a model call away.
 */
const ONE_STEP_MS = 2000;

/** When the refusal for his steered words of driven turn `active` was, if its run is still on that model step at `nowMs`. */
export function refusedStepAt(active: ActiveTurn | undefined, nowMs: number) {
  const refusal = active?.stepRefusal;
  const step = active?.step?.();
  if (!refusal) {
    return null;
  }
  const isSameStep =
    refusal.step !== undefined && step !== undefined
      ? refusal.step === step
      : nowMs - refusal.at < ONE_STEP_MS;
  return isSameStep ? refusal.at : null;
}

export const unwatchTurn = (db: Desk["db"], turn: number) => {
  activeByDb.get(db)?.delete(turn);
};
