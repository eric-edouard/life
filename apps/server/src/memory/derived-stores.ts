import { MATTER_INDEX } from "./matters/matter-index";
import { CHAT_SEARCH } from "./search/chat-search-index";
import { SCREEN_WORDS_SEARCH } from "./search/screen-words-index";
import {
  EXCHANGE_COUNTS,
  INDEX,
  MENTIONS,
  PASSAGES,
  RECORDED_DAYS,
  SKILL_SELECTIONS,
  VECTORS,
} from "./store/memory-paths";
import { PERIOD_CURSORS } from "./units/changed-periods";
import { forgetPeriodConsumer } from "./units/period-writer";

// Every store memory derives, the one list (`.claude/rules/derived.md` names each): what the backup keeps out
// (`host/backups/export.ts`) and what `bun life memory rebuild-derived` builds again.

export interface DerivedStore {
  /** Whether building it again from the same inputs gives the same store (`derived-stores.test.ts` compares those). */
  deterministic: boolean;
  /** What it is rebuilt from, when not memory alone. */
  from?: string;
  /** Its name, for `rebuild-derived --only`. */
  name: string;
  /** Its files and folders, a SQLite store's `-wal`/`-shm` with it. */
  paths: readonly string[];
  /**
   * The processing step that builds it again (after `cold`, which makes the step read every period again), or who
   * builds it again once it is gone (its next read).
   */
  rebuild: { cold?: () => void; step: string } | { nextRead: string };
}

const sqlite = (path: string) => [path, `${path}-wal`, `${path}-shm`];

export const DERIVED_STORES: readonly DerivedStore[] = [
  {
    deterministic: true,
    name: "index",
    paths: sqlite(INDEX),
    rebuild: { step: "index" },
  },
  {
    deterministic: true,
    from: "his sources (the messages each passage quotes)",
    name: "passages",
    paths: [PASSAGES],
    rebuild: { step: "passages" },
  },
  {
    deterministic: false,
    name: "vectors",
    paths: [VECTORS],
    rebuild: {
      nextRead:
        "the watcher's embed timer, every searched text again (local model, `embedNew`)",
    },
  },
  {
    deterministic: true,
    name: "exchange-counts",
    paths: [EXCHANGE_COUNTS],
    rebuild: {
      cold: () => forgetPeriodConsumer("exchange-counts"),
      step: "exchange-counts",
    },
  },
  {
    deterministic: true,
    name: "mentions",
    paths: [MENTIONS],
    rebuild: {
      cold: () => forgetPeriodConsumer("mentions"),
      step: "mentions",
    },
  },
  {
    deterministic: true,
    from: "the voice server (the days it recorded on)",
    name: "recorded-days",
    paths: [RECORDED_DAYS],
    rebuild: { step: "recorded-days" },
  },
  {
    deterministic: true,
    name: "period-cursors",
    paths: sqlite(PERIOD_CURSORS),
    rebuild: {
      nextRead:
        "its next reader (`readChangedPeriods`): every period dirty once, outputs gated by their stored inputs",
    },
  },
  {
    deterministic: true,
    name: "matter-index",
    paths: sqlite(MATTER_INDEX),
    rebuild: {
      nextRead:
        "its next read, folding the matter log again in one transaction",
    },
  },
  {
    deterministic: true,
    from: "each messaging source's own cursor",
    name: "chat-search",
    paths: sqlite(CHAT_SEARCH),
    rebuild: { nextRead: "chat-sync's next passes, in slices" },
  },
  {
    deterministic: true,
    from: "archive/screen.sqlite",
    name: "screen-words-search",
    paths: sqlite(SCREEN_WORDS_SEARCH),
    rebuild: {
      nextRead:
        "the next screen-words search, indexing incrementally from archive/screen.sqlite",
    },
  },
  {
    deterministic: false,
    name: "skill-selections",
    paths: [SKILL_SELECTIONS],
    rebuild: {
      nextRead:
        "the observer's next passes, selecting in-scope skills for each matter again",
    },
  },
];
