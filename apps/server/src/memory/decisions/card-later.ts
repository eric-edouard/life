import { clock } from "../../core/clock";
import { readAppended } from "../../core/files";
import { Correction } from "../../records/observation";
import { deletionsNow } from "../corrections/corrections";
import { readHomeArrival } from "../intake/arrival-home";
import { nextLookOfMatter } from "../matters/matter-attention";
import {
  baselineMarkOf,
  deliveredHoldsOf,
  readMatterDeliveries,
} from "../matters/matter-delivery";
import {
  readMergedInto,
  readOpenMattersIndexed,
} from "../matters/matter-index-reads";
import { CORRECTIONS } from "../store/memory-paths";

// His Later on cards and questions (`deferred` in `corrections.jsonl`, `home` included): one cached fold, outside
// `matters.ts`. A matter's own card (`move:<id>/…`, `matter_<id>`) reads its Later from the matter log's `snooze` /
// `defer` control too (`readLaterUntil`), never writing a duplicate `deferred` line.

interface CardLaterFold {
  deferred: Map<string, string>;
  deferredHome: Map<string, string>;
  /** The matter his latest Later on each check held, as its `deferred` line named it then. */
  deferredMatter: Map<string, string>;
}

const MOVE = "move:";
const MOVE_STEP = /^(move:[^/]*)\/.*$/;

/** Raw fold of his `deferred` corrections, cached by `readAppended`. */
const readRawCardLaters = () =>
  readAppended<Correction, CardLaterFold>(
    CORRECTIONS,
    Correction,
    () => ({
      deferred: new Map(),
      deferredHome: new Map(),
      deferredMatter: new Map(),
    }),
    (fold, c) => {
      if (c.kind !== "deferred") {
        return;
      }
      const key = c.ref.replace(MOVE_STEP, "$1");
      fold.deferred.set(key, c.until);
      if (c.matter) {
        fold.deferredMatter.set(key, c.matter);
      } else {
        fold.deferredMatter.delete(key);
      }
      if (c.home) {
        fold.deferredHome.set(key, c.at);
      } else {
        fold.deferredHome.delete(key);
      }
    },
    { inPlace: true }
  );

/** The key his Later holds on: a your move check's matter (`move:<matter>`, followed through merges), else the check. */
export const laterKeyOf = (ref: string, matterNow = readMergedInto()) => {
  const key = ref.replace(MOVE_STEP, "$1");
  return key.startsWith(MOVE)
    ? `${MOVE}${matterNow(key.slice(MOVE.length))}`
    : key;
};

/** His card Laters keyed to where merged matters went (`laterKeyOf`): until when (`deferred`), and since when it waits for home (`deferredHome`). */
export function readCardLaters(matterNow = readMergedInto()) {
  const raw = readRawCardLaters();
  const foldBy = <V>(
    m: ReadonlyMap<string, V>,
    isNewer: (a: V, b: V) => boolean
  ) => {
    const out = new Map<string, V>();
    for (const [k, v] of m) {
      const key = laterKeyOf(k, matterNow);
      const had = out.get(key);
      if (had === undefined || isNewer(v, had)) {
        out.set(key, v);
      }
    }
    return out;
  };
  return {
    deferred: foldBy(raw.deferred, (a, b) => a > b),
    deferredHome: foldBy(raw.deferredHome, (a, b) => a > b),
  };
}

/** The matter id a matter check ref (`move:<id>/…` or `matter_<id>`) names, followed through merges; else undefined. */
const matterIdOfRef = (key: string, matterNow: (id: string) => string) => {
  if (key.startsWith(MOVE)) {
    return key.slice(MOVE.length);
  }
  return key.startsWith("matter_") ? matterNow(key) : undefined;
};

/**
 * The matter his Later on check `ref` holds now: the one its `deferred` line named, followed to where it was folded;
 * for a line from before it named one, a your move check's own (`laterKeyOf`) or a new matter check's, also followed.
 */
export const laterMatterOf = (ref: string, matterNow = readMergedInto()) => {
  const named = readRawCardLaters().deferredMatter.get(
    ref.replace(MOVE_STEP, "$1")
  );
  return named
    ? matterNow(named)
    : matterIdOfRef(laterKeyOf(ref, matterNow), matterNow);
};

/** Until when his Later holds check `ref` at `now` (its latest `deferred`, or its matter's log hold), or undefined once it passed. */
export const laterUntilOf = (ref: string, now = clock()) =>
  readLaterUntil(now)(ref);

function matterHoldUntil(
  m: ReturnType<typeof readOpenMattersIndexed>[number],
  marks: ReturnType<typeof readMatterDeliveries>,
  now: Date
): string | undefined {
  const mark = marks === undefined ? baselineMarkOf(m, now) : marks[m.id];
  const holds = deliveredHoldsOf(m, mark);
  if (holds.snoozedUntil && Date.parse(holds.snoozedUntil) > now.getTime()) {
    return holds.snoozedUntil;
  }
  if (holds.deferredAt) {
    const deferUntil = nextLookOfMatter(m);
    if (Date.parse(deferUntil) > now.getTime()) {
      return deferUntil;
    }
  }
  return undefined;
}

/**
 * His Later as it stands at `now`, read once: until when it holds a check (`laterUntilOf`), for a reader that asks of
 * many checks (his thread asks hundreds). Reads card `deferred` corrections and open matters' log holds (`snoozedUntil` / `deferredAt`, as
 * their delivery marks spend them: `deliveredHoldsOf`).
 */
export function readLaterUntil(now = clock()) {
  const matterNow = readMergedInto();
  const cards = readCardLaters(matterNow);
  const arrived = readHomeArrival() ?? "";
  const openMatters = new Map(
    readOpenMattersIndexed(deletionsNow()).map((m) => [m.id, m])
  );
  const marks = readMatterDeliveries();
  return (ref: string) => {
    const key = laterKeyOf(ref, matterNow);
    const until = cards.deferred.get(key);
    if (until && Date.parse(until) > now.getTime()) {
      const home = cards.deferredHome.get(key);
      if (!(home && arrived > home)) {
        return until;
      }
    }
    const matterId = matterIdOfRef(key, matterNow);
    const m = matterId ? openMatters.get(matterId) : undefined;
    return m ? matterHoldUntil(m, marks, now) : undefined;
  };
}
