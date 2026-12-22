// Life's own processes, one row each: what the locks, the log, the activity screen and the resource samples call it.
// A new one is a row here; the hosts say when they keep it running (`supervised`, `host/platform/`).

/** The parts of Life an activity line belongs to. */
export const LAYERS = ["capture", "memory", "agents", "host"] as const;
export type Layer = (typeof LAYERS)[number];

interface LifeProcess {
  /** Holds one lock per computer (`hold`), so two installs never run it at once. */
  isService: boolean;
  /** The activity layer of its runs. */
  layer: Layer;
  /** A log group of its own, or `memory`: `categoryOf` (`log-line.ts`) files a step by its first word when that is a group. */
  logGroup: "agent-service" | "archive" | "chat-sync" | "memory" | "watch";
  /** The first word of its `life` command, and of its runs' steps. */
  name: string;
  /** Its group in the resource samples. */
  resourceGroup: `life.${string}`;
}

// An array: the order is the status snapshot's.
export const LIFE_PROCESSES = [
  {
    isService: true,
    layer: "capture",
    logGroup: "archive",
    name: "archive",
    resourceGroup: "life.archive",
  },
  {
    isService: true,
    layer: "host",
    // Its failed runs were always filed under memory.
    logGroup: "memory",
    name: "gateway",
    resourceGroup: "life.gateway",
  },
  {
    isService: true,
    layer: "host",
    logGroup: "watch",
    name: "watch",
    resourceGroup: "life.watch",
  },
  {
    isService: true,
    layer: "agents",
    logGroup: "agent-service",
    name: "agent-service",
    resourceGroup: "life.agent-service",
  },
  {
    isService: true,
    layer: "capture",
    logGroup: "chat-sync",
    name: "chat-sync",
    resourceGroup: "life.chat-sync",
  },
  {
    isService: false,
    layer: "memory",
    logGroup: "memory",
    name: "memory",
    resourceGroup: "life.memory",
  },
  {
    // Windows keeps the voice server and its speech service itself; a Mac's are launchd jobs with groups of their own.
    isService: false,
    layer: "capture",
    logGroup: "memory",
    name: "voice",
    resourceGroup: "life.other",
  },
] as const satisfies readonly LifeProcess[];

type Row = (typeof LIFE_PROCESSES)[number];
export type LifeProcessName = Row["name"];
export type LifeServiceName = Extract<Row, { isService: true }>["name"];

/** A process's row, by any word a command line or a step starts with. */
export const lifeProcessNamed = (name: string | undefined) =>
  LIFE_PROCESSES.find((p) => p.name === name);

/** A helper command a host runs: a process of the table, then its own arguments. */
export type LifeCommand = [LifeProcessName, ...string[]];
