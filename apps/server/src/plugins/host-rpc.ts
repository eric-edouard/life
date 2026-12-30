import { z } from "zod";

import { clock, MIN } from "../core/clock";
import type { PluginId } from "../core/plugin-id";
import { isObject } from "../core/settings-schema";
import { EntityRefSchema } from "../wire/plugin-annotation";
import type {
  PluginCapability,
  PluginCardSubmitter,
  PluginHostReader,
  PluginPermissions,
} from "./contract";
import { PluginMemoryScope, PluginPillBlock } from "./contract";
import {
  deletePluginAnnotation,
  PluginAnnotationInputSchema,
  setPluginAnnotation,
} from "./plugin-annotations";
import { readPluginAllowedChats } from "./plugin-settings";

const MAX_HOST_MEMORY_READ_BYTES = 64 * 1024;
const MAX_SUBMIT_CARD_PAYLOAD_BYTES = 16_384;
const SUBMIT_CARD_WINDOW_MS = 10 * MIN;
const SUBMIT_CARD_MAX_PER_WINDOW = 5;

const SubmitCardParamsSchema = z
  .object({
    action: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    approveLabel: z.string().trim().min(1).max(40).optional(),
    body: z.string().trim().min(1).max(1200).optional(),
    dismissLabel: z.string().trim().min(1).max(40).optional(),
    params: z
      .record(z.string(), z.unknown())
      .refine((payload) => {
        try {
          return (
            Buffer.byteLength(JSON.stringify(payload), "utf8") <=
            MAX_SUBMIT_CARD_PAYLOAD_BYTES
          );
        } catch {
          return false;
        }
      }, `action params must not exceed ${MAX_SUBMIT_CARD_PAYLOAD_BYTES} bytes`)
      .optional(),
    title: z.string().trim().min(1).max(80),
  })
  .strict();

export class PluginHostRpcError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
    this.name = "PluginHostRpcError";
  }
}

type PluginActionLookup = (pluginId: PluginId, actionName: string) => boolean;

let hostReader: PluginHostReader | null = null;
let cardSubmitter: PluginCardSubmitter | null = null;
let actionLookup: PluginActionLookup | null = null;
const submitCardTimestamps = new Map<string, number[]>();

/** Registers or clears the host's read-only memory reader for plugin `host.memoryRead` RPC calls. */
export function registerPluginHostReader(
  reader: PluginHostReader | null
): void {
  hostReader = reader;
}

/** Registers or clears the host's proactive card submitter for plugin `host.submitCard` RPC calls. */
export function registerPluginCardSubmitter(
  submitter: PluginCardSubmitter | null
): void {
  cardSubmitter = submitter;
  if (submitter === null) {
    submitCardTimestamps.clear();
  }
}

/** Returns the host's registered plugin card submitter, or null when not registered. */
export function registeredPluginCardSubmitter(): PluginCardSubmitter | null {
  return cardSubmitter;
}

/** Registers the loader's declared-action lookup without creating a module cycle. */
export function registerPluginActionLookup(
  lookup: PluginActionLookup | null
): void {
  actionLookup = lookup;
}

/** Clears per-plugin `host.submitCard` rate-limit buckets (called on plugin shutdown / test cleanup). */
export function clearPluginSubmitCardRateLimits(): void {
  submitCardTimestamps.clear();
}

async function handleMemoryRead(
  pluginId: PluginId,
  permissions: PluginPermissions | undefined,
  params: unknown,
  dataRoot?: string
): Promise<unknown> {
  if (!isObject(params)) {
    throw new PluginHostRpcError(
      -32_602,
      "invalid params: expected { scope, query? }"
    );
  }
  const scopeResult = PluginMemoryScope.safeParse(params.scope);
  if (!scopeResult.success) {
    throw new PluginHostRpcError(
      -32_602,
      "invalid params: scope must be a valid PluginMemoryScope"
    );
  }
  const query = params.query ?? {};
  if (!isObject(query)) {
    throw new PluginHostRpcError(
      -32_602,
      "invalid params: query must be an object"
    );
  }
  if (permissions?.memoryRead?.includes(scopeResult.data) !== true) {
    throw new PluginHostRpcError(
      -32_003,
      "permission denied: memoryRead scope not declared"
    );
  }
  const allowedChats = readPluginAllowedChats(pluginId, dataRoot);
  if (scopeResult.data === "chat") {
    const chat = typeof query.chat === "string" ? query.chat.trim() : "";
    if (chat.length === 0) {
      throw new PluginHostRpcError(
        -32_602,
        "invalid params: chat scope requires non-empty query.chat"
      );
    }
    if (allowedChats !== null && !allowedChats.includes(chat)) {
      throw new PluginHostRpcError(
        -32_003,
        "permission denied: chat not in allowedChats"
      );
    }
  } else if (
    scopeResult.data === "messages" &&
    typeof query.chat === "string" &&
    query.chat.trim().length > 0 &&
    allowedChats !== null &&
    !allowedChats.includes(query.chat.trim())
  ) {
    throw new PluginHostRpcError(
      -32_003,
      "permission denied: chat not in allowedChats"
    );
  }
  if (hostReader === null) {
    throw new PluginHostRpcError(-32_002, "host reader unavailable");
  }
  const result =
    (await hostReader.read(scopeResult.data, query, {
      allowedChats,
      pluginId,
    })) ?? null;
  const serialized = JSON.stringify(result);
  if (Buffer.byteLength(serialized, "utf8") > MAX_HOST_MEMORY_READ_BYTES) {
    throw new PluginHostRpcError(
      -32_004,
      "host.memoryRead response exceeded 64 KiB limit"
    );
  }
  return result;
}

async function handleSubmitCard(
  pluginId: PluginId,
  capabilities: readonly PluginCapability[] | undefined,
  params: unknown,
  installId?: string
): Promise<unknown> {
  if (capabilities?.includes("actions") !== true) {
    throw new PluginHostRpcError(
      -32_003,
      "permission denied: actions capability not declared"
    );
  }
  const parsed = SubmitCardParamsSchema.safeParse(params);
  if (!parsed.success) {
    throw new PluginHostRpcError(
      -32_602,
      `invalid params: ${parsed.error.issues[0]?.message ?? "invalid submitCard request"}`
    );
  }
  if (actionLookup?.(pluginId, parsed.data.action) !== true) {
    throw new PluginHostRpcError(
      -32_602,
      `unknown plugin action "${parsed.data.action}"`
    );
  }
  if (cardSubmitter === null) {
    throw new PluginHostRpcError(-32_002, "host card submitter unavailable");
  }
  const nowMs = clock().getTime();
  const cutoff = nowMs - SUBMIT_CARD_WINDOW_MS;
  const recent = (submitCardTimestamps.get(pluginId) ?? []).filter(
    (ts) => ts > cutoff
  );
  if (recent.length >= SUBMIT_CARD_MAX_PER_WINDOW) {
    submitCardTimestamps.set(pluginId, recent);
    throw new PluginHostRpcError(
      -32_004,
      "rate limit exceeded: at most 5 cards per 10 minutes"
    );
  }
  recent.push(nowMs);
  submitCardTimestamps.set(pluginId, recent);
  const submitted = await cardSubmitter.submit({
    action: parsed.data.action,
    installId,
    ...(parsed.data.approveLabel !== undefined
      ? { approveLabel: parsed.data.approveLabel }
      : {}),
    ...(parsed.data.body !== undefined ? { body: parsed.data.body } : {}),
    ...(parsed.data.dismissLabel !== undefined
      ? { dismissLabel: parsed.data.dismissLabel }
      : {}),
    params: parsed.data.params ?? {},
    pluginId,
    title: parsed.data.title,
  });
  return { id: submitted.id, ok: true };
}

function assertAnnotationsCapability(
  capabilities: readonly PluginCapability[] | undefined
): void {
  if (capabilities?.includes("annotations") !== true) {
    throw new PluginHostRpcError(
      -32_003,
      "permission denied: annotations capability not declared"
    );
  }
}

function handleSetAnnotation(
  pluginId: PluginId,
  capabilities: readonly PluginCapability[] | undefined,
  params: unknown,
  dataRoot?: string
): unknown {
  assertAnnotationsCapability(capabilities);
  if (!isObject(params)) {
    throw new PluginHostRpcError(
      -32_602,
      "invalid params: expected { entity, label, tone?, symbol?, detail?, action? }"
    );
  }
  const entityResult = EntityRefSchema.safeParse(params.entity);
  if (!entityResult.success) {
    throw new PluginHostRpcError(
      -32_602,
      "invalid params: entity must be a valid EntityRef"
    );
  }
  const inputResult = PluginAnnotationInputSchema.safeParse({
    ...(params.action !== undefined ? { action: params.action } : {}),
    label: params.label,
    ...(params.tone !== undefined ? { tone: params.tone } : {}),
    ...(params.symbol !== undefined ? { symbol: params.symbol } : {}),
    ...(params.detail !== undefined ? { detail: params.detail } : {}),
  });
  if (!inputResult.success) {
    throw new PluginHostRpcError(
      -32_602,
      `invalid params: ${inputResult.error.issues[0]?.message ?? "invalid annotation"}`
    );
  }
  if (
    inputResult.data.action !== undefined &&
    capabilities?.includes("actions") !== true
  ) {
    throw new PluginHostRpcError(
      -32_003,
      "permission denied: actions capability not declared"
    );
  }
  try {
    const annotation = setPluginAnnotation(
      pluginId,
      entityResult.data,
      inputResult.data,
      dataRoot
    );
    return { annotation, ok: true };
  } catch (error) {
    throw new PluginHostRpcError(
      -32_004,
      error instanceof Error ? error.message : String(error)
    );
  }
}

function handleDeleteAnnotation(
  pluginId: PluginId,
  capabilities: readonly PluginCapability[] | undefined,
  params: unknown,
  dataRoot?: string
): unknown {
  assertAnnotationsCapability(capabilities);
  if (!isObject(params)) {
    throw new PluginHostRpcError(
      -32_602,
      "invalid params: expected { entity }"
    );
  }
  const entityResult = EntityRefSchema.safeParse(params.entity);
  if (!entityResult.success) {
    throw new PluginHostRpcError(
      -32_602,
      "invalid params: entity must be a valid EntityRef"
    );
  }
  const deleted = deletePluginAnnotation(pluginId, entityResult.data, dataRoot);
  return { deleted, ok: true };
}

const pillUpdate = z.strictObject({ block: PluginPillBlock.nullable() });

export function parsePillUpdate(
  capabilities: readonly PluginCapability[] | undefined,
  params: unknown
): PluginPillBlock | null {
  if (capabilities?.includes("pill") !== true) {
    throw new PluginHostRpcError(-32_003, "pill capability not declared");
  }
  const parsed = pillUpdate.safeParse(params);
  if (!parsed.success) {
    throw new PluginHostRpcError(-32_602, "invalid pill block");
  }
  if (parsed.data.block?.action && !capabilities.includes("chat")) {
    throw new PluginHostRpcError(-32_003, "chat capability not declared");
  }
  return parsed.data.block;
}

/** Dispatches an incoming reverse-RPC call from a plugin subprocess to the host. */
export async function dispatchPluginHostCall(
  pluginId: PluginId,
  permissions: PluginPermissions | undefined,
  method: string,
  params: unknown,
  capabilities?: readonly PluginCapability[],
  dataRoot?: string,
  installId?: string
): Promise<unknown> {
  if (method === "host.memoryRead") {
    return await handleMemoryRead(pluginId, permissions, params, dataRoot);
  }
  if (method === "host.submitCard") {
    return await handleSubmitCard(pluginId, capabilities, params, installId);
  }
  if (method === "host.setAnnotation") {
    return handleSetAnnotation(pluginId, capabilities, params, dataRoot);
  }
  if (method === "host.deleteAnnotation") {
    return handleDeleteAnnotation(pluginId, capabilities, params, dataRoot);
  }
  if (method === "host.askLife" || method === "host.lookUpName") {
    throw new PluginHostRpcError(
      -32_003,
      `${method} is allowed only inside an open live voice conversation`
    );
  }
  throw new PluginHostRpcError(-32_601, "method not found");
}
