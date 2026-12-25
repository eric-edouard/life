import type { PluginId } from "../core/plugin-id";
import { isObject } from "../core/settings-schema";
import type { PluginHostReader, PluginPermissions } from "./contract";
import { PluginMemoryScope } from "./contract";

export const MAX_HOST_MEMORY_READ_BYTES = 64 * 1024;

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

/** Dispatches an incoming reverse-RPC call from a plugin subprocess to the host. */
export async function dispatchPluginHostCall(
  _pluginId: PluginId,
  permissions: PluginPermissions | undefined,
  method: string,
  params: unknown
): Promise<unknown> {
  if (method === "host.memoryRead") {
    return await handleMemoryRead(permissions, params);
  }
  throw new PluginHostRpcError(-32_601, "method not found");
}
