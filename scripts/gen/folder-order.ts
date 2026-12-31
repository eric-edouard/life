// The one order of the server's folders: `fallowrc.ts` generates their zones from it, `layer-homes.test.ts` checks
// the tree against it, and `folder-pages.test.ts` each folder's README. A folder imports only the folders before it;
// there are no exceptions.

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
  "day-records.ts",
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
  "voice-server",
  "phone-push",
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

const memoryZoneOf = (folder: string) => `memory-${folder}`;
/** Every `memory/` zone a layer above may import. */
export const MEMORY_ZONES = [
  ...MEMORY_FOLDERS.map(memoryZoneOf),
  "memory-entry",
];

export const HOST_DIR = "apps/server/src/host/";

/** `host/`'s folders, lowest first. */
export const HOST_FOLDERS = [
  "platform",
  "health",
  "live-voice",
  "open-requests",
  "connector",
  "updates",
  "processes",
  "outputs",
  "artifacts",
  "bridges",
  "integrations",
  "messaging",
  "acts",
  "settings",
  "setup",
  "matters",
  "search",
  "site-sign-in",
  "agents",
  "owner-requests",
  "life-thread",
  "watcher",
  "design",
  "backups",
  "status",
  "night",
  "commands",
  "http",
  "windows",
];

/** `host/`'s root: the two processes' entry points. */
export const HOST_ROOT = ["cli.ts", "gateway.ts"];

/** What `host/` may use from outside itself. */
const HOST_OUTSIDE = [
  ...MEMORY_ZONES,
  "core-pure",
  "core-clock",
  "core-io",
  "models",
  "voice-server",
  "phone-push",
  "sources",
  "todo-list",
  "payments",
  "personal",
  "records",
  "events",
  "agent-service-reads",
  "wire",
  "push-relay",
];
/** A folder that comes before another one it stays unknown to: neither `http/` nor the Windows host runs `commands/`. */
const HOST_KEPT_FROM: Record<string, string[]> = {
  http: ["commands"],
  windows: ["commands"],
};

const hostZoneOf = (folder: string) => `host-${folder}`;
/** Every `host/` folder's zone but `http/`'s, which a layer above names itself. */
export const HOST_ZONES = HOST_FOLDERS.filter((f) => f !== "http").map(
  hostZoneOf
);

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
    [...MEMORY_OUTSIDE, ...MEMORY_FOLDERS.map(memoryZoneOf)],
  ],
  ...MEMORY_FOLDERS.map((folder, at): Zone => [
    memoryZoneOf(folder),
    [`${MEMORY_DIR}${folder}/**`],
    NARROWER[folder] ?? [
      ...MEMORY_OUTSIDE,
      ...MEMORY_FOLDERS.slice(0, at).map(memoryZoneOf),
    ],
  ]),
];

/** `host/`'s zones, generated from the order the same way. */
export const hostZones = (): Zone[] => [
  [
    "host-tests",
    [`${HOST_DIR}**/*.test.ts`],
    [...HOST_OUTSIDE, ...HOST_FOLDERS.map(hostZoneOf), "host-entry", "plugins"],
  ],
  [
    "host-entry",
    HOST_ROOT.map((file) => `${HOST_DIR}${file}`),
    [...HOST_OUTSIDE, ...HOST_FOLDERS.map(hostZoneOf), "plugins"],
  ],
  ...HOST_FOLDERS.map((folder, at): Zone => [
    hostZoneOf(folder),
    [`${HOST_DIR}${folder}/**`],
    [
      ...HOST_OUTSIDE,
      ...(folder === "search" ||
      folder === "commands" ||
      folder === "http" ||
      folder === "messaging" ||
      folder === "night" ||
      folder === "owner-requests" ||
      folder === "settings" ||
      folder === "setup" ||
      folder === "updates"
        ? ["plugins"]
        : []),
      ...HOST_FOLDERS.slice(0, at)
        .filter((below) => HOST_KEPT_FROM[folder]?.includes(below) !== true)
        .map(hostZoneOf),
    ],
  ]),
];
