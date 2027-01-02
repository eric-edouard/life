import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { LIFE_STATE_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

import type { RecordedToolCall } from "./turn-replay-hook";
import { claudeProjectSlugOf } from "./turn-replay-seal";

// Session cutting, stripping, parentUuid relinking, and read-only store lookup for turn replays.
// Never writes to live stores or live session files.

export interface TurnLookup {
  agentBrief: string;
  agentId: string;
  assignmentId: string;
  cause: string;
  cwd: string;
  endedAt: string | null;
  matterId: string | null;
  model: string | null;
  nativeSessionId: string;
  outcome: string | null;
  role: string | null;
  sessionFilePath: string;
  startedAt: string;
  threadId: string;
  turnId: number;
}

export interface RecordedTurnSlice {
  recordedAssistantText: string;
  recordedToolCalls: RecordedToolCall[];
  recordedUserPrompt: string;
  startLineIndex: number;
}

export interface CutSessionResult {
  cutLineIndex: number;
  keptLines: string[];
  newSessionId: string;
  nextTurn?: RecordedTurnSlice;
  oldSessionId: string;
  priorMessageCount: number;
  priorTurnCount: number;
  recordedAssistantText: string;
  recordedToolCalls: RecordedToolCall[];
  recordedUserPrompt: string;
  stripped: {
    deferredToolsRecord: number;
    hookAttachments: number;
    promptSnapshot: number;
  };
  toolsLoadedBeforeCut: string[];
  wasCompactedBeforeCut: boolean;
}

/** Short SHA-256 hex digest (16 chars) for identifying instruction payloads without printing them. */
export const instructionsDigestOf = (text: string) =>
  sha256Hex(text).slice(0, 16);

const JsonRecord = z.record(z.string(), z.unknown());

const ContentBlock = z.looseObject({
  content: z.unknown().optional(),
  id: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  name: z.string().optional(),
  text: z.string().optional(),
  tool_use_id: z.string().optional(),
  type: z.string().optional(),
});

const MessageSchema = z.looseObject({
  content: z.unknown().optional(),
});

const AttachmentSchema = z.looseObject({
  addedNames: z.unknown().optional(),
  names: z.unknown().optional(),
  type: z.string().optional(),
});

function messageContentOf(entry: Record<string, unknown>): unknown {
  const parsed = MessageSchema.safeParse(entry.message);
  return parsed.success ? parsed.data.content : undefined;
}

/** True if a JSONL entry is a real user prompt (not a tool_result, meta, compact summary, or local CLI command). */
export function isUserPromptEntry(entry: Record<string, unknown>): boolean {
  if (
    entry.type !== "user" ||
    entry.isMeta === true ||
    entry.isCompactSummary === true
  ) {
    return false;
  }
  const content = messageContentOf(entry);
  if (typeof content === "string") {
    const trimmed = content.trim();
    if (
      trimmed.length === 0 ||
      trimmed.startsWith("<command-name>") ||
      trimmed.startsWith("<local-command-")
    ) {
      return false;
    }
    return true;
  }
  if (Array.isArray(content)) {
    const blocks = ContentBlock.array().safeParse(content);
    if (!blocks.success || blocks.data.length === 0) {
      return false;
    }
    return !blocks.data.every((b) => b.type === "tool_result");
  }
  return false;
}

/** Extracts plain text from a Claude message `content` field (string or content-block array). */
export function textOfContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const blocks = ContentBlock.array().safeParse(content);
  if (!blocks.success) {
    return "";
  }
  return blocks.data
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text ?? "")
    .join("\n");
}

/** Classifies whether a pre-cut JSONL entry must be stripped before resuming a session. */
function stripKindOf(
  entry: Record<string, unknown>
): "deferredToolsRecord" | "hookAttachments" | "promptSnapshot" | null {
  if (entry.type === "cost-state") {
    return "hookAttachments";
  }
  if (entry.type === "system" && entry.subtype === "stop_hook_summary") {
    return "hookAttachments";
  }
  if (entry.type === "attachment") {
    const parsed = AttachmentSchema.safeParse(entry.attachment);
    const attType = parsed.success ? (parsed.data.type ?? "") : "";
    if (attType === "prompt_snapshot") {
      return "promptSnapshot";
    }
    if (attType === "deferred_tools_record") {
      return "deferredToolsRecord";
    }
    if (attType.includes("hook")) {
      return "hookAttachments";
    }
  }
  return null;
}

const ToolReferenceBlock = z.looseObject({
  tool_name: z.string().optional(),
  type: z.string().optional(),
});

/**
 * Collects ONLY tools actually loaded (`ToolSearch` `tool_reference` results) or called (`tool_use`)
 * before the cut — never `deferred_tools_delta.addedNames` (which are offered but not loaded).
 */
function collectToolsFromEntry(
  entry: Record<string, unknown>,
  tools: Set<string>
) {
  if (entry.type === "assistant") {
    const content = messageContentOf(entry);
    const blocks = ContentBlock.array().safeParse(content);
    if (blocks.success) {
      for (const block of blocks.data) {
        if (block.type === "tool_use" && typeof block.name === "string") {
          tools.add(block.name);
        }
      }
    }
  }
  if (entry.type === "user") {
    const content = messageContentOf(entry);
    const blocks = ContentBlock.array().safeParse(content);
    if (blocks.success) {
      for (const block of blocks.data) {
        if (block.type === "tool_result" && Array.isArray(block.content)) {
          const refs = ToolReferenceBlock.array().safeParse(block.content);
          if (refs.success) {
            for (const ref of refs.data) {
              if (
                ref.type === "tool_reference" &&
                typeof ref.tool_name === "string"
              ) {
                tools.add(ref.tool_name);
              }
            }
          }
        }
      }
    }
  }
}

/** Extracts recorded tool calls and assistant text for the turn spanning `[cutIndex, endIndex)`. */
function extractTurnSlice(
  entries: Record<string, unknown>[],
  cutIndex: number,
  endIndex: number
): {
  recordedAssistantText: string;
  recordedToolCalls: RecordedToolCall[];
  recordedUserPrompt: string;
} {
  const promptEntry = entries[cutIndex];
  const recordedUserPrompt =
    promptEntry !== undefined
      ? textOfContent(messageContentOf(promptEntry))
      : "";

  const pendingCalls = new Map<
    string,
    { index: number; input: Record<string, unknown>; tool: string }
  >();
  const recordedToolCalls: RecordedToolCall[] = [];
  const assistantTexts: string[] = [];

  for (let i = cutIndex; i < endIndex; i++) {
    const e = entries[i];
    if (!e) {
      continue;
    }
    const content = messageContentOf(e);
    if (e.type === "assistant") {
      const txt = textOfContent(content).trim();
      if (txt) {
        assistantTexts.push(txt);
      }
      const blocks = ContentBlock.array().safeParse(content);
      if (blocks.success) {
        for (const block of blocks.data) {
          if (
            block.type === "tool_use" &&
            block.id !== undefined &&
            block.id !== "" &&
            block.name !== undefined &&
            block.name !== ""
          ) {
            const idx = recordedToolCalls.length;
            const call: RecordedToolCall = {
              input: block.input ?? {},
              output: "",
              tool: block.name,
            };
            recordedToolCalls.push(call);
            pendingCalls.set(block.id, {
              index: idx,
              input: call.input,
              tool: call.tool,
            });
          }
        }
      }
    } else if (e.type === "user") {
      const blocks = ContentBlock.array().safeParse(content);
      if (blocks.success) {
        for (const block of blocks.data) {
          if (
            block.type === "tool_result" &&
            block.tool_use_id !== undefined &&
            block.tool_use_id !== ""
          ) {
            const pending = pendingCalls.get(block.tool_use_id);
            if (pending) {
              const rec = recordedToolCalls[pending.index];
              if (rec) {
                rec.output =
                  typeof block.content === "string"
                    ? block.content
                    : textOfContent(block.content) ||
                      JSON.stringify(block.content ?? "");
              }
            }
          }
        }
      }
    }
  }

  return {
    recordedAssistantText: assistantTexts.join("\n\n"),
    recordedToolCalls,
    recordedUserPrompt,
  };
}

/**
 * Finds the line index in `entries` matching a turn starting near `startedAtIso`
 * (or an explicit `cutLineIndex` override).
 */
export function findTurnLineIndex(
  entries: Record<string, unknown>[],
  startedAtIso: string,
  maxDeltaMs = 120_000
): number {
  const startMs = Date.parse(startedAtIso);
  let bestIdx = -1;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e || !isUserPromptEntry(e)) {
      continue;
    }
    const ts =
      typeof e.timestamp === "string" ? Date.parse(e.timestamp) : Number.NaN;
    if (Number.isNaN(ts)) {
      continue;
    }
    const delta = Math.abs(ts - startMs);
    if (delta < bestDelta && delta <= maxDeltaMs) {
      bestDelta = delta;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Cuts raw session JSONL lines just before `cutLineIndex`, strips `prompt_snapshot`,
 * `deferred_tools_record` and recorded hook attachments, relinks `parentUuid` over
 * every removed line, and rewrites `oldSessionId` -> `newSessionId`. Pure.
 */
export function cutSessionJsonl(opts: {
  cutLineIndex: number;
  newSessionId?: string;
  oldSessionId: string;
  rawLines: readonly string[];
}): CutSessionResult {
  const newSessionId = opts.newSessionId ?? randomUUID();
  const entries = opts.rawLines
    .filter((l) => l.trim().length > 0)
    .map((l) => JsonRecord.parse(JSON.parse(l)));

  if (opts.cutLineIndex < 0 || opts.cutLineIndex >= entries.length) {
    throw new Error(
      `cutLineIndex ${opts.cutLineIndex} out of range (0..${entries.length - 1})`
    );
  }

  // Find end of target turn (next user prompt entry after cutLineIndex).
  let nextTurnIndex = entries.length;
  for (let i = opts.cutLineIndex + 1; i < entries.length; i++) {
    const e = entries[i];
    if (e && isUserPromptEntry(e)) {
      nextTurnIndex = i;
      break;
    }
  }

  const { recordedAssistantText, recordedToolCalls, recordedUserPrompt } =
    extractTurnSlice(entries, opts.cutLineIndex, nextTurnIndex);

  let nextTurn: RecordedTurnSlice | undefined;
  if (nextTurnIndex < entries.length) {
    let afterNextIndex = entries.length;
    for (let i = nextTurnIndex + 1; i < entries.length; i++) {
      const e = entries[i];
      if (e && isUserPromptEntry(e)) {
        afterNextIndex = i;
        break;
      }
    }
    const nextSlice = extractTurnSlice(entries, nextTurnIndex, afterNextIndex);
    nextTurn = { ...nextSlice, startLineIndex: nextTurnIndex };
  }

  const preEntries = entries.slice(0, opts.cutLineIndex);
  const parentOf = new Map<string, string | null>();
  const removedUuids = new Set<string>();
  const stripped = {
    deferredToolsRecord: 0,
    hookAttachments: 0,
    promptSnapshot: 0,
  };
  const toolsLoaded = new Set<string>();
  let wasCompactedBeforeCut = false;

  const surviving: Record<string, unknown>[] = [];
  for (const e of preEntries) {
    if (e.isCompactSummary === true || e.subtype === "compact_boundary") {
      wasCompactedBeforeCut = true;
      toolsLoaded.clear();
    }
    collectToolsFromEntry(e, toolsLoaded);
    const uuid = typeof e.uuid === "string" ? e.uuid : null;
    const parentUuid = typeof e.parentUuid === "string" ? e.parentUuid : null;
    if (uuid !== null) {
      parentOf.set(uuid, parentUuid);
    }
    const kind = stripKindOf(e);
    if (kind) {
      stripped[kind]++;
      if (uuid !== null) {
        removedUuids.add(uuid);
      }
      continue;
    }
    surviving.push(e);
  }

  // Transitive parentUuid relinking over every removed line.
  const resolveParent = (id: string | null): string | null => {
    let cur = id;
    const seen = new Set<string>();
    while (cur !== null && removedUuids.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
    return cur;
  };

  let priorMessageCount = 0;
  let priorTurnCount = 0;
  const keptLines: string[] = [];

  for (const orig of surviving) {
    const copy: Record<string, unknown> = { ...orig };
    if (typeof copy.parentUuid === "string") {
      copy.parentUuid = resolveParent(copy.parentUuid);
    }
    if (
      typeof copy.sessionId === "string" &&
      copy.sessionId === opts.oldSessionId
    ) {
      copy.sessionId = newSessionId;
    }
    if (
      (copy.type === "user" || copy.type === "assistant") &&
      copy.isMeta !== true &&
      copy.isCompactSummary !== true
    ) {
      priorMessageCount++;
      if (isUserPromptEntry(copy)) {
        priorTurnCount++;
      }
    }
    const line = JSON.stringify(copy).replaceAll(
      opts.oldSessionId,
      newSessionId
    );
    keptLines.push(line);
  }

  return {
    cutLineIndex: opts.cutLineIndex,
    keptLines,
    newSessionId,
    ...(nextTurn !== undefined ? { nextTurn } : {}),
    oldSessionId: opts.oldSessionId,
    priorMessageCount,
    priorTurnCount,
    recordedAssistantText,
    recordedToolCalls,
    recordedUserPrompt,
    stripped,
    toolsLoadedBeforeCut: [...toolsLoaded].toSorted(),
    wasCompactedBeforeCut,
  };
}

const TurnRowSchema = z.object({
  agent_id: z.string(),
  assignment_id: z.string(),
  brief: z.string().nullable(),
  cause: z.string(),
  ended_at: z.string().nullable(),
  id: z.number(),
  matter_id: z.string().nullable(),
  model: z.string().nullable(),
  outcome: z.string().nullable(),
  role: z.string().nullable(),
  session: z.string().nullable(),
  started_at: z.string(),
});

const PayloadRowSchema = z.object({ payload_json: z.string() });
const ProviderThreadPayload = z.looseObject({
  nativeThreadRef: z
    .looseObject({ nativeId: z.string().optional() })
    .optional(),
});
const ProviderSessionPayload = z.looseObject({ cwd: z.string().optional() });

/** Resolves the live Life state dir when running from a worktree whose `derived/` lacks `agent-service.sqlite`. */
export function resolveLiveStateDir(stateDir = LIFE_STATE_DIR): string {
  if (existsSync(join(stateDir, "agent-service", "agent-service.sqlite"))) {
    return stateDir;
  }
  const appSupport = join(
    homedir(),
    "Library",
    "Application Support",
    "Life",
    "state"
  );
  if (existsSync(join(appSupport, "agent-service", "agent-service.sqlite"))) {
    return appSupport;
  }
  return stateDir;
}

/**
 * Looks up a recorded turn from `agent-service.sqlite` and maps it to its Claude session `.jsonl`
 * via `t3/userdata/statev2.sqlite`. Opens both SQLite databases strictly read-only (`readonly: true`).
 */
export function lookupRecordedTurn(
  turnId: number,
  stateDir = LIFE_STATE_DIR
): TurnLookup {
  const resolvedState = resolveLiveStateDir(stateDir);
  const agentDbPath = join(
    resolvedState,
    "agent-service",
    "agent-service.sqlite"
  );
  const t3DbPath = join(
    resolvedState,
    "agent-service",
    "t3",
    "userdata",
    "statev2.sqlite"
  );
  const agentDb = new Database(agentDbPath, { readonly: true });
  const t3Db = new Database(t3DbPath, { readonly: true });
  try {
    const rawRow = agentDb
      .query(
        `SELECT t.id, t.agent_id, t.assignment_id, a.role, a.brief, t.session, t.cause, t.model,
                t.started_at, t.ended_at, t.outcome, coalesce(t.matter_id, asg.matter_id) as matter_id
         FROM turn t
         JOIN agent a ON a.id = t.agent_id
         LEFT JOIN assignment asg ON asg.id = t.assignment_id
         WHERE t.id = ?`
      )
      .get(turnId);

    if (rawRow === null) {
      throw new Error(`turn ${turnId} not found in ${agentDbPath}`);
    }
    const row = TurnRowSchema.parse(rawRow);
    if (row.session === null || row.session === "") {
      throw new Error(`turn ${turnId} has no T3 session id`);
    }

    const rawPt = t3Db
      .query(
        "SELECT payload_json FROM orchestration_v2_projection_provider_threads WHERE thread_id = ? LIMIT 1"
      )
      .get(row.session);
    const rawPs = t3Db
      .query(
        "SELECT payload_json FROM orchestration_v2_projection_provider_sessions WHERE thread_id = ? LIMIT 1"
      )
      .get(row.session);

    const nativeSessionId =
      rawPt !== null
        ? (ProviderThreadPayload.parse(
            JSON.parse(PayloadRowSchema.parse(rawPt).payload_json)
          ).nativeThreadRef?.nativeId ?? null)
        : null;
    const cwd =
      rawPs !== null
        ? (ProviderSessionPayload.parse(
            JSON.parse(PayloadRowSchema.parse(rawPs).payload_json)
          ).cwd ?? null)
        : null;

    if (
      nativeSessionId === null ||
      nativeSessionId === "" ||
      cwd === null ||
      cwd === ""
    ) {
      throw new Error(
        `could not map T3 thread ${row.session} to a Claude session file`
      );
    }

    const sessionFilePath = join(
      homedir(),
      ".claude",
      "projects",
      claudeProjectSlugOf(cwd),
      `${nativeSessionId}.jsonl`
    );
    if (!existsSync(sessionFilePath)) {
      throw new Error(`session file missing on disk: ${sessionFilePath}`);
    }

    return {
      agentBrief: row.brief ?? "",
      agentId: row.agent_id,
      assignmentId: row.assignment_id,
      cause: row.cause,
      cwd,
      endedAt: row.ended_at,
      matterId: row.matter_id,
      model: row.model,
      nativeSessionId,
      outcome: row.outcome,
      role: row.role,
      sessionFilePath,
      startedAt: row.started_at,
      threadId: row.session,
      turnId: row.id,
    };
  } finally {
    agentDb.close();
    t3Db.close();
  }
}

/**
 * Writes a cut session copy into `~/.claude/projects/<slug-of-workCwd>/<newSessionId>.jsonl`,
 * runs `fn`, and ALWAYS deletes the copied session file (and empty dir) on exit or failure.
 */
export async function withCutSessionCopy<T>(
  opts: {
    cut: CutSessionResult;
    workCwd: string;
  },
  fn: (copiedSessionPath: string, claudeProjectDir: string) => Promise<T>
): Promise<T> {
  const claudeProjectDir = join(
    homedir(),
    ".claude",
    "projects",
    claudeProjectSlugOf(opts.workCwd)
  );
  mkdirSync(claudeProjectDir, { recursive: true });
  const copiedPath = join(claudeProjectDir, `${opts.cut.newSessionId}.jsonl`);
  writeFileSync(
    copiedPath,
    opts.cut.keptLines.length > 0 ? `${opts.cut.keptLines.join("\n")}\n` : "",
    "utf8"
  );
  const cleanup = () => {
    rmSync(copiedPath, { force: true });
    try {
      rmSync(claudeProjectDir, { force: true, recursive: true });
    } catch {
      // Ignore if non-empty or already removed.
    }
  };
  const onSignal = () => {
    cleanup();
    process.exit(130);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    return await fn(copiedPath, claudeProjectDir);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    cleanup();
  }
}

/** Reads a session file and cuts it right before the turn matching `startedAtIso` (or `cutLineIndex`). */
export function cutSessionFileAtTurn(opts: {
  cutLineIndex?: number;
  oldSessionId: string;
  sessionFilePath: string;
  startedAtIso: string;
}): CutSessionResult {
  const rawLines = readFileSync(opts.sessionFilePath, "utf8")
    .split("\n")
    .filter(Boolean);
  const entries = rawLines.map((l) => JsonRecord.parse(JSON.parse(l)));
  const cutLineIndex =
    opts.cutLineIndex ?? findTurnLineIndex(entries, opts.startedAtIso);
  if (cutLineIndex < 0) {
    throw new Error(
      `could not locate turn at ${opts.startedAtIso} in ${dirname(opts.sessionFilePath)}`
    );
  }
  return cutSessionJsonl({
    cutLineIndex,
    oldSessionId: opts.oldSessionId,
    rawLines,
  });
}
