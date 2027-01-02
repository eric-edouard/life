// Single contract for Life's embedded T3 thread-id prefixes and classes: constructors, parsers,
// predicates and derived prefix arrays shared across reads, turn lifecycle, admission, settings and send guard.

/** Main-session thread id prefix: prompt suggestions, prepared compaction and idle timeout apply here. */
export const MAIN_THREAD = "life-main-";
/** Read-only turn thread id prefix: send guard holds it to Life's tools alone and turns off Codex web search. */
export const READS_THREAD = "life-reads-";
/** Private plugin chat with read-only Life lookups enabled (starts with `READS_THREAD`). */
export const PLUGIN_READS_THREAD = "life-reads-plugin-";
/** Private plugin chat with all tools disabled. */
export const NO_TOOLS_THREAD = "life-no-tools-";
/** Isolated-access thread id prefix; every isolated thread starts with this plus its kind. */
const ISOLATED_THREAD = "life-isolated-";
export const ISOLATED_MAIN_THREAD = "life-isolated-main-";
export const ISOLATED_READS_THREAD = "life-isolated-reads-";
const ISOLATED_WORKER_THREAD = "life-isolated-worker-";

export type IsolatedThreadKind = "main" | "reads" | "worker";

export type T3ThreadKind =
  | "isolated_main"
  | "isolated_reads"
  | "isolated_worker"
  | "main"
  | "no_tools"
  | "plugin_reads"
  | "reads"
  | "worker";

const T3_THREAD_PREFIXES: Record<T3ThreadKind, string> = {
  isolated_main: ISOLATED_MAIN_THREAD,
  isolated_reads: ISOLATED_READS_THREAD,
  isolated_worker: ISOLATED_WORKER_THREAD,
  main: MAIN_THREAD,
  no_tools: NO_TOOLS_THREAD,
  plugin_reads: PLUGIN_READS_THREAD,
  reads: READS_THREAD,
  worker: "",
};

/** Thread prefixes that represent read-only / no-tools turns (hosted web search disabled). */
export const READS_THREAD_PREFIXES = [
  READS_THREAD,
  ISOLATED_READS_THREAD,
  NO_TOOLS_THREAD,
] as const;

const VALID_ISOLATED_THREAD =
  /^life-isolated-(?:main|reads|worker)-[a-zA-Z0-9_-]+$/;

/** Classifies a T3 thread id by its prefix (longest prefix wins; unprefixed threads are `"worker"`). Pure. */
export function parseT3ThreadKind(threadId: string): T3ThreadKind {
  if (threadId.startsWith(PLUGIN_READS_THREAD)) return "plugin_reads";
  if (threadId.startsWith(NO_TOOLS_THREAD)) return "no_tools";
  if (threadId.startsWith(READS_THREAD)) return "reads";
  if (threadId.startsWith(MAIN_THREAD)) return "main";
  if (threadId.startsWith(ISOLATED_MAIN_THREAD)) return "isolated_main";
  if (threadId.startsWith(ISOLATED_READS_THREAD)) return "isolated_reads";
  if (threadId.startsWith(ISOLATED_WORKER_THREAD)) return "isolated_worker";
  return "worker";
}

/** Constructs a T3 thread id for `kind` and `id`. Pure. */
export const makeT3ThreadId = (kind: T3ThreadKind, id: string): string =>
  `${T3_THREAD_PREFIXES[kind]}${id}`;

/** Constructs an isolated T3 thread id (`life-isolated-<kind>-<id>`). Pure. */
export const makeIsolatedThreadId = (
  kind: IsolatedThreadKind,
  id: string
): string => `${ISOLATED_THREAD}${kind}-${id}`;

/** Whether `threadId` belongs to any Isolated-mode session (`life-isolated-*`). Pure. */
export const isIsolatedThread = (
  threadId: string | null | undefined
): boolean =>
  typeof threadId === "string" && threadId.startsWith(ISOLATED_THREAD);

/** Whether `threadId` is a strictly well-formed isolated thread id for arming isolated provider doors. Pure. */
export const isValidIsolatedThreadId = (threadId: string): boolean =>
  VALID_ISOLATED_THREAD.test(threadId);

/** Whether `threadId` belongs to isolated kind `kind`. Pure. */
export const isIsolatedThreadOfKind = (
  threadId: string,
  kind: IsolatedThreadKind
): boolean => threadId.startsWith(`${ISOLATED_THREAD}${kind}-`);

/** Whether `threadId` is a main-session thread (regular or isolated). Pure. */
export const isMainThread = (threadId: string): boolean =>
  threadId.startsWith(MAIN_THREAD) || threadId.startsWith(ISOLATED_MAIN_THREAD);

/** Whether `threadId` is a read-only turn's thread (regular, plugin reads, or isolated reads). Pure. */
export const isReadsThread = (threadId: string): boolean =>
  threadId.startsWith(READS_THREAD) ||
  threadId.startsWith(ISOLATED_READS_THREAD);

/** Whether `threadId` belongs to the private plugin chat (`life-reads-plugin-*` or `life-no-tools-*`). Pure. */
export const isPluginChatThread = (threadId: string): boolean =>
  threadId.startsWith(NO_TOOLS_THREAD) ||
  threadId.startsWith(PLUGIN_READS_THREAD);

/** Whether `threadId` is a plugin chat thread with read-only Life lookups enabled. Pure. */
export const isPluginReadsThread = (threadId: string): boolean =>
  threadId.startsWith(PLUGIN_READS_THREAD);

/** Whether `threadId` is a no-tools thread (`life-no-tools-*`). Pure. */
export const isNoToolsThread = (threadId: string): boolean =>
  threadId.startsWith(NO_TOOLS_THREAD);

/** Whether `threadId` is refused for native owner turns (anything other than an ordinary worker thread). Pure. */
export const isRefusedNativeThread = (threadId: string): boolean =>
  isIsolatedThread(threadId) || parseT3ThreadKind(threadId) !== "worker";
