import { z } from "zod";

// What Life reads of the embedded T3 server's wire, at the pin (`scripts/packaging/embedded-t3-pin.json`): the
// orchestration protocol's version, its WebSocket RPC frames (Effect RPC over JSON: `Request`, `Chunk`, `Exit`, `Ack`,
// `Ping`/`Pong`, `Interrupt`) and the few thread stream items and domain events the runtime maps (`t3-runtime.ts`).
// Every schema is the subset Life reads of T3's own (`packages/contracts/src/orchestrationV2.ts` at the pin), the rest of
// each value passed through untouched; a frame or event that doesn't parse is skipped, never guessed at. Pure.

/** The orchestration protocol Life speaks (`ORCHESTRATION_PROTOCOL_VERSION` at the pin). */
export const T3_ORCHESTRATION_PROTOCOL = "2";

/** The RPC methods Life calls (`ORCHESTRATION_V2_WS_METHODS` at the pin). */
export const T3_METHODS = {
  dispatchCommand: "orchestration.dispatchCommand",
  getThreadProjection: "orchestration.getThreadProjection",
  launchThread: "orchestration.launchThread",
  /** Life's patch 0003 (`scripts/packaging/embedded-t3-patches/`): a thread's own instructions, from the host session alone. */
  setThreadInstructions: "host.setThreadInstructions",
  /** Life's patch 0015: host-armed loopback MCP doors + verified strict unload. */
  armMcpDoors: "host.armMcpDoors",
  disarmMcpDoors: "host.disarmMcpDoors",
  unloadThread: "host.unloadThread",
  /** Life's patch 0022: host-gated registration of Life's native turn claim-and-arm callback. */
  registerTurnAdmission: "host.registerTurnAdmission",
  subscribePromptSuggestion: "orchestration.subscribePromptSuggestion",
  subscribeThread: "orchestration.subscribeThread",
} as const;

/** Predicted next prompt from `orchestration.subscribePromptSuggestion` (`OrchestrationV2PromptSuggestion`). */
export const T3PromptSuggestion = z
  .object({
    runId: z.string(),
    text: z.string(),
  })
  .nullable();
export type T3PromptSuggestion = z.infer<typeof T3PromptSuggestion>;

/** An RPC's end: its value, or why it failed (T3's cause, kept as text). */
const Exit = z.discriminatedUnion("_tag", [
  z.object({ _tag: z.literal("Success"), value: z.unknown() }),
  z.object({ _tag: z.literal("Failure"), cause: z.unknown() }),
]);

/** A frame the server sends. */
export const T3Frame = z.discriminatedUnion("_tag", [
  z.object({ _tag: z.literal("Ping") }),
  z.object({ _tag: z.literal("Pong") }),
  z.object({ _tag: z.literal("Exit"), exit: Exit, requestId: z.string() }),
  z.object({
    _tag: z.literal("Chunk"),
    requestId: z.string(),
    values: z.array(z.unknown()),
  }),
  z.object({ _tag: z.literal("Defect"), defect: z.unknown() }),
]);
export type T3Frame = z.infer<typeof T3Frame>;

/** A run's state (`OrchestrationV2RunStatus`). */
export const RUN_ENDS = [
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
] as const;
/** Whether a run's status is one of its ends. */
export const IS_RUN_END: ReadonlySet<string> = new Set(RUN_ENDS);
const RunStatus = z.enum([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  ...RUN_ENDS,
]);

export const T3Run = z.object({
  activeAttemptId: z.string().nullable(),
  completedAt: z.string().nullable().optional(),
  id: z.string(),
  modelSelection: z
    .object({
      model: z.string().optional(),
      provider: z.string().optional(),
    })
    .passthrough()
    .optional(),
  ordinal: z.number(),
  providerInstanceId: z.string().nullable().optional(),
  providerThreadId: z.string().nullable().optional(),
  startedAt: z.string().nullable(),
  status: RunStatus,
  threadId: z.string(),
  userMessageId: z.string(),
});
export type T3Run = z.infer<typeof T3Run>;

/** The tokens of a provider turn (`OrchestrationV2ProviderTurnTokenUsage`, `TurnTokenUsage`). */
const TokenUsage = z.object({
  cachedInputTokens: z.number().optional(),
  costUsd: z.number().nonnegative().optional(),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
});
const TurnTokenUsage = TokenUsage.extend({
  /** Native helpers' and compaction's tokens beyond the main agent's (`otherUsage`). */
  otherUsage: z
    .object({ inputTokens: z.number(), outputTokens: z.number() })
    .optional(),
  usageStatus: z.enum(["complete", "partial", "unavailable"]).optional(),
});

export const T3ProviderTurn = z.object({
  completedAt: z.string().nullable().optional(),
  id: z.string(),
  runAttemptId: z.string().nullable(),
  model: z.string().optional(),
  promptDropped: z.literal(true).optional(),
  providerThreadId: z.string(),
  status: z.string(),
  /** One model response's tokens as it runs (Codex's `last`, Pi's current message), not the turn's: Life sums them. */
  tokenUsage: TokenUsage.extend({
    autoCompactThreshold: z.number().optional(),
    maxTokens: z.number().nullable().optional(),
    promptCacheExpiresAt: z.string().optional(),
    promptCacheTtlMs: z.number().optional(),
    /** When T3 heard it: a replayed report carries the same. */
    updatedAt: z.string().optional(),
    usedTokens: z.number(),
  }).optional(),
  turnTokenUsage: TurnTokenUsage.optional(),
});
export type T3ProviderTurn = z.infer<typeof T3ProviderTurn>;

/** A provider thread's current context window snapshot (`ThreadTokenUsageSnapshot` at the pin). */
export const T3ContextUsage = z.object({
  autoCompactThreshold: z.number().nullable().optional(),
  compactsAutomatically: z.boolean().optional(),
  maxTokens: z.number().nullable().optional(),
  usedTokens: z.number(),
});
export type T3ContextUsage = z.infer<typeof T3ContextUsage>;

export const T3ProviderThread = z.object({
  appThreadId: z.string().nullable(),
  contextUsage: T3ContextUsage.nullable().optional(),
  driver: z.string().optional(),
  id: z.string(),
  /** The runtime's own id of the thread (`OrchestrationV2ProviderRef`): Claude's session id, Codex's thread id. */
  nativeThreadRef: z
    .object({ nativeId: z.string().nullable() })
    .nullable()
    .optional(),
  /** What its session still runs or waits for after a turn: Claude's background tasks and its scheduled wakeup. */
  pendingBackgroundTasks: z.array(z.unknown()).default([]),
  providerInstanceId: z.string().optional(),
  providerSessionId: z.string().nullable(),
  status: z.string(),
  updatedAt: z.string().optional(),
});

/** A task a thread delegated (`OrchestrationV2Subagent`): its child thread, the run that made it, how it stands, what runs it. */
export const T3Subagent = z.object({
  id: z.string().optional(),
  startedAt: z.iso.datetime({ offset: true }).nullish().catch(null),
  childThreadId: z.string().nullable(),
  /** Whether T3 still owes the parent its result: `pending` or `claimed` until a run of the parent took it. */
  completionDelivery: z.object({ state: z.string() }).nullish(),
  driver: z.string().optional(),
  executedModel: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  /** `app_owned` for a task T3 runs (`delegate_task`), `provider_native` for a provider's own subagent. */
  origin: z.string().optional(),
  providerInstanceId: z.string().nullable().optional(),
  runId: z.string().nullable(),
  status: z.string(),
  threadId: z.string().optional(),
});
export type T3Subagent = z.infer<typeof T3Subagent>;

const ResetAt = z.iso
  .datetime({ offset: true })
  .refine((value) => !Number.isNaN(Date.parse(value)));

/** A turn item: what the agent says, thinks and does (`OrchestrationV2TurnItem`), as far as Life maps it. */
export const T3TurnItem = z
  .object({
    afterTokenCount: z.number().nullable().optional(),
    appName: z.string().nullable().optional(),
    completedAt: z.string().nullable().optional(),
    /** An `error` item's failure (T3's session open, for one). */
    failure: z
      .object({
        class: z.string().catch("unknown"),
        message: z.string(),
        resetAt: ResetAt.optional().catch(undefined),
      })
      .partial()
      .optional(),
    id: z.string(),
    input: z.unknown().optional(),
    messageId: z.string().optional(),
    options: z.array(z.unknown()).optional(),
    parentItemId: z.string().nullable().optional(),
    phase: z.string().optional(),
    prompt: z.string().nullable().optional(),
    providerThreadId: z.string().nullable().optional(),
    providerTurnId: z.string().nullable().optional(),
    reason: z.string().nullable().optional(),
    requestId: z.string().nullable().optional(),
    requestKind: z
      .enum([
        "command",
        "file-read",
        "file-change",
        "mcp-elicitation",
        "permission",
      ])
      .nullable()
      .optional(),
    runId: z.string().nullable(),
    status: z.string(),
    text: z.string().optional(),
    title: z.string().nullable().optional(),
    toolName: z.string().nullable().optional(),
    type: z.string(),
    updatedAt: z.string().nullable().optional(),
  })
  .loose();
export type T3TurnItem = z.infer<typeof T3TurnItem>;

/** A runtime approval or input request (`OrchestrationV2RuntimeRequest`). */
export const T3RuntimeRequest = z
  .object({
    createdAt: z.string().nullable().optional(),
    decision: z.string().nullable().optional(),
    feedback: z.string().nullable().optional(),
    id: z.string(),
    kind: z.string(),
    nodeId: z.string().nullable().optional(),
    providerTurnId: z.string().nullable().optional(),
    resolvedAt: z.string().nullable().optional(),
    status: z.string(),
  })
  .loose();
export type T3RuntimeRequest = z.infer<typeof T3RuntimeRequest>;

/** Exact T3 wire decision values for `runtime-request.respond`. */
export type T3RuntimeRequestDecision =
  | "accept"
  | "acceptForSession"
  | "decline"
  | "cancel";

export type T3ProviderThread = z.infer<typeof T3ProviderThread>;

export const T3Attachment = z.object({
  id: z.string(),
  mimeType: z.string(),
  name: z.string(),
  sizeBytes: z.number(),
  type: z.string(),
});
export type T3Attachment = z.infer<typeof T3Attachment>;

export const T3Message = z.object({
  attachments: z.array(T3Attachment).optional(),
  id: z.string(),
  role: z.string(),
  runId: z.string().nullable().optional(),
  streaming: z.boolean().optional(),
  text: z.string(),
});
export type T3Message = z.infer<typeof T3Message>;

/** The domain events Life maps; any other type is read as `other` and skipped. */
export type T3Event =
  | { payload: T3Run; type: "run.updated" }
  | { payload: T3Message; type: "message.updated" }
  | { payload: T3TurnItem; type: "turn-item.updated" }
  | { payload: T3RuntimeRequest; type: "runtime-request.updated" }
  | { payload: T3ProviderTurn; type: "provider-turn.updated" }
  | {
      payload: z.infer<typeof T3ProviderThread>;
      type: "provider-thread.updated";
    }
  | { payload: T3Subagent; type: "subagent.updated" }
  | { type: "other" };

const T3_EVENT = z.discriminatedUnion("type", [
  z.object({ payload: T3Message, type: z.literal("message.updated") }),
  z.object({
    payload: T3ProviderThread,
    type: z.literal("provider-thread.updated"),
  }),
  z.object({
    payload: T3ProviderTurn,
    type: z.literal("provider-turn.updated"),
  }),
  z.object({ payload: T3Run, type: z.literal("run.updated") }),
  z.object({
    payload: T3RuntimeRequest,
    type: z.literal("runtime-request.updated"),
  }),
  z.object({ payload: T3Subagent, type: z.literal("subagent.updated") }),
  z.object({ payload: T3TurnItem, type: z.literal("turn-item.updated") }),
]);

/** One event as Life reads it; `other` for a type it doesn't map or a payload that doesn't parse. */
export function t3EventOf(v: unknown): T3Event {
  const e = T3_EVENT.safeParse(v);
  return e.success ? e.data : { type: "other" };
}

/** A thread stream item (`OrchestrationV2ThreadStreamItem`), as far as Life reads it. */
export type T3StreamItem =
  | { event: T3Event; kind: "event"; sequence: number }
  | { kind: "snapshot"; projection: T3Projection; sequence: number }
  | {
      chunk: string;
      id: string;
      kind: "text-delta";
      offset: number;
      sequence: number;
      target: string;
    }
  | { kind: "other" };

const Delta = z.object({
  chunk: z.string(),
  id: z.string(),
  kind: z.literal("text-delta"),
  offset: z.number(),
  sequence: z.number(),
  target: z.string(),
});

/** A thread's projection (`OrchestrationV2ThreadProjection`), as far as Life reads it. */
export const T3Projection = z.object({
  messages: z.array(z.unknown()).default([]),
  providerThreads: z.array(z.unknown()).default([]),
  providerTurns: z.array(z.unknown()).default([]),
  runs: z.array(z.unknown()).default([]),
  runtimeRequests: z.array(z.unknown()).default([]),
  /** The tasks this thread delegated (`OrchestrationV2Subagent`): each names its child thread and the run that made it. */
  subagents: z.array(z.unknown()).optional(),
  /**
   * The thread itself, as far as Life reads it: `deletedAt` once T3 deleted it (`thread.delete`; its row stays as a
   * tombstone); `lineage`, the thread it was made from and how (`OrchestrationV2AppThreadLineage`: a `delegate_task`
   * child is its parent's `subagent`).
   */
  thread: z
    .object({
      deletedAt: z.string().nullable().optional(),
      lineage: z
        .object({
          parentThreadId: z.string().nullable(),
          relationshipToParent: z.string().nullable(),
        })
        .optional(),
    })
    .nullable()
    .optional(),
  turnItems: z.array(z.unknown()).default([]),
});
export type T3Projection = z.infer<typeof T3Projection>;

/** The entries of `rows` that parse as `schema`, the rest skipped. */
export const t3RowsOf = <T>(schema: z.ZodType<T>, rows: unknown[]): T[] =>
  rows.flatMap((r) => {
    const p = schema.safeParse(r);
    return p.success ? [p.data] : [];
  });

/** One stream item as Life reads it. */
export function streamItemOf(v: unknown): T3StreamItem {
  const kind = z.object({ kind: z.string() }).safeParse(v);
  if (!kind.success) {
    return { kind: "other" };
  }
  if (kind.data.kind === "event") {
    const e = z
      .object({ event: z.unknown(), sequence: z.number() })
      .safeParse(v);
    return e.success
      ? {
          event: t3EventOf(e.data.event),
          kind: "event",
          sequence: e.data.sequence,
        }
      : { kind: "other" };
  }
  if (kind.data.kind === "snapshot") {
    const s = z
      .object({ projection: T3Projection, snapshotSequence: z.number() })
      .safeParse(v);
    return s.success
      ? {
          kind: "snapshot",
          projection: s.data.projection,
          sequence: s.data.snapshotSequence,
        }
      : { kind: "other" };
  }
  if (kind.data.kind === "text-delta") {
    const d = Delta.safeParse(v);
    return d.success ? d.data : { kind: "other" };
  }
  return { kind: "other" };
}

/** What `launchThread` answers. */
export const T3LaunchResult = z.object({
  projection: T3Projection,
  threadId: z.string(),
});
