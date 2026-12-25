import type { PluginId } from "../core/plugin-id";
import { isObject } from "../core/settings-schema";
import { EntityRefSchema } from "../wire/plugin-annotation";
import type {
  PluginCapability,
  PluginHostReader,
  PluginPermissions,
} from "./contract";
import { PluginMemoryScope } from "./contract";
import {
  deletePluginAnnotation,
  PluginAnnotationInputSchema,
  setPluginAnnotation,
} from "./plugin-annotations";

const MAX_HOST_MEMORY_READ_BYTES = 64 * 1024;

export class PluginHostRpcError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
    this.name = "PluginHostRpcError";
  }
}

let hostReader: PluginHostReader | null = null;

/** Registers or clears the host's read-only memory reader for plugin `host.memoryRead` RPC calls. */
export function registerPluginHostReader(
  reader: PluginHostReader | null
): void {
  hostReader = reader;
}

async function handleMemoryRead(
  permissions: PluginPermissions | undefined,
  params: unknown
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
  if (hostReader === null) {
    throw new PluginHostRpcError(-32_002, "host reader unavailable");
  }
  const result = (await hostReader.read(scopeResult.data, query)) ?? null;
  const serialized = JSON.stringify(result);
  if (Buffer.byteLength(serialized, "utf8") > MAX_HOST_MEMORY_READ_BYTES) {
    throw new PluginHostRpcError(
      -32_004,
      "host.memoryRead response exceeded 64 KiB limit"
    );
  }
  return result;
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
      "invalid params: expected { entity, label, tone?, symbol?, detail? }"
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

/** Dispatches an incoming reverse-RPC call from a plugin subprocess to the host. */
export async function dispatchPluginHostCall(
  pluginId: PluginId,
  permissions: PluginPermissions | undefined,
  method: string,
  params: unknown,
  capabilities?: readonly PluginCapability[],
  dataRoot?: string
): Promise<unknown> {
  if (method === "host.memoryRead") {
    return await handleMemoryRead(permissions, params);
  }
  if (method === "host.setAnnotation") {
    return handleSetAnnotation(pluginId, capabilities, params, dataRoot);
  }
  if (method === "host.deleteAnnotation") {
    return handleDeleteAnnotation(pluginId, capabilities, params, dataRoot);
  }
  throw new PluginHostRpcError(-32_601, "method not found");
}
