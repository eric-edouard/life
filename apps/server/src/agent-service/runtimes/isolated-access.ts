import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";

import { isValidIsolatedThreadId } from "../../agent-service-reads/t3-thread-class";
import { AGENT_TOOL_PORT } from "../../host/connector/connector-http";
import {
  bindIsolatedAccess,
  type TurnCredentialGrant,
} from "./session-tool-credentials";

interface Access {
  bearer: string;
  busy: boolean;
  controller: AbortController;
  grant: TurnCredentialGrant;
  tools?: (
    request:
      | { operation: "list" }
      | { operation: "call"; name: string; arguments: Record<string, unknown> }
  ) => Promise<unknown>;
  isCurrent: () => boolean;
  model: string;
  route?: { host: string; zdr: boolean };
}
const armed = new WeakMap<Database, Map<string, Access>>();
export const isolatedAccessOf = (db: Database, path: string) =>
  armed.get(db)?.get(path);

export function armIsolatedProvider(
  db: Database,
  grant: TurnCredentialGrant,
  thread: string,
  model: string,
  isCurrent: () => boolean,
  signal?: AbortSignal
) {
  const path = `/isolated/${thread}`;
  const doors = armed.get(db) ?? new Map<string, Access>();
  if (
    grant.isolated !== true ||
    doors.has(path) ||
    signal?.aborted === true ||
    !isCurrent() ||
    !isValidIsolatedThreadId(thread) ||
    !/^openrouter\/[\w.-]+\/[\w.-]+$/.test(model)
  )
    throw new Error("Invalid isolated launch");
  const bearer = randomBytes(32).toString("hex");
  const controller = bindIsolatedAccess(db, grant);
  const close = () => controller.abort();
  signal?.addEventListener("abort", close, { once: true });
  controller.signal.addEventListener(
    "abort",
    () => {
      doors.delete(path);
      signal?.removeEventListener("abort", close);
    },
    { once: true }
  );
  doors.set(path, {
    bearer,
    busy: false,
    controller,
    grant,
    isCurrent,
    model: model.slice("openrouter/".length),
  });
  armed.set(db, doors);
  return {
    close,
    door: { bearer, url: `http://127.0.0.1:${AGENT_TOOL_PORT}${path}` },
  };
}
