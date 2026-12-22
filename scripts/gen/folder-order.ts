// The one order of the server's folders: `fallowrc.ts` generates their zones from it and `layer-homes.test.ts` checks
// the tree and docs/architecture.md against it. A folder imports only the folders before it; there are no exceptions.

export const MEMORY_DIR = "apps/server/src/memory/";

/** `memory/`'s folders, lowest first. */
export const MEMORY_FOLDERS = [
  "store",
  "corrections",
  "time",
  "identity",
  "asks",
  "refs",
  "runs",
  "units",
  "index",
  "people",
  "episodes",
  "observations",
  "ledger",
  "pages",
  "intake",
  "communication-styles",
  "appointments",
  "search",
  "replies",
  "matters",
  "owner-requests",
  "lookups",
  "needs-owner",
  "reads",
  "observer",
];

/** `memory/`'s root: the entry points that cross every folder. */
export const MEMORY_ROOT = [
  "delete-from-memory.ts",
  "deletion-targets.ts",
  "derived-stores.ts",
  "historical-collection.ts",
];

/** What `memory/` may use from outside itself. */
const MEMORY_OUTSIDE = [
  "core-pure",
  "core-clock",
  "core-io",
  "models",
  "sources",
  "todo-list",
  "payments",
  "records",
  "wire",
];
/** A folder held to less than what comes before it: the reply rules stay pure. */
const NARROWER: Record<string, string[]> = {
  replies: ["core-pure", "records"],
};

const zoneOf = (folder: string) => `memory-${folder}`;
/** Every `memory/` zone a layer above may import. */
export const MEMORY_ZONES = [...MEMORY_FOLDERS.map(zoneOf), "memory-entry"];

export type Zone = [name: string, patterns: string[], allow: string[]];

/** `memory/`'s zones, generated from the order: tests, the root's files, then each folder. */
export const memoryZones = (): Zone[] => [
  [
    "memory-tests",
    [`${MEMORY_DIR}**/*.test.ts`],
    [...MEMORY_OUTSIDE, ...MEMORY_ZONES],
  ],
  [
    "memory-entry",
    MEMORY_ROOT.map((file) => `${MEMORY_DIR}${file}`),
    [...MEMORY_OUTSIDE, ...MEMORY_FOLDERS.map(zoneOf)],
  ],
  ...MEMORY_FOLDERS.map((folder, at): Zone => [
    zoneOf(folder),
    [`${MEMORY_DIR}${folder}/**`],
    NARROWER[folder] ?? [
      ...MEMORY_OUTSIDE,
      ...MEMORY_FOLDERS.slice(0, at).map(zoneOf),
    ],
  ]),
];
