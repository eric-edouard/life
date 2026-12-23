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
  /** The first word of its `life` command and of its runs' steps, and the log group their lines are filed under. */
  name: string;
  /** Its group in the resource samples. */
  resourceGroup: `life.${string}`;
}

// An array: the order is the status snapshot's.
export const LIFE_PROCESSES = [
  {
    isService: true,
    layer: "capture",
    name: "archive",
    resourceGroup: "life.archive",
  },
  {
    isService: true,
    layer: "host",
    name: "gateway",
    resourceGroup: "life.gateway",
  },
  {
    isService: true,
    layer: "host",
    name: "watch",
    resourceGroup: "life.watch",
  },
  {
    isService: true,
    layer: "agents",
    name: "agent-service",
    resourceGroup: "life.agent-service",
  },
  {
    isService: true,
    layer: "capture",
    name: "chat-sync",
    resourceGroup: "life.chat-sync",
  },
  {
    // Windows' runner of the bridges and their homeserver (`host/bridges/run-bridges.ts`); a Mac's are a launchd job.
    isService: true,
    layer: "capture",
    name: "bridge",
    resourceGroup: "life.bridge",
  },
  {
    // The calls heard on this computer, while the owner listens to calls (`host/processes/call-sound.ts`).
    isService: true,
    layer: "capture",
    name: "call-sound",
    resourceGroup: "life.call-sound",
  },
  {
    isService: false,
    layer: "memory",
    name: "memory",
    resourceGroup: "life.memory",
  },
  {
    // Windows keeps the voice server and its speech service itself; a Mac's are launchd jobs with groups of their own.
    isService: false,
    layer: "capture",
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
