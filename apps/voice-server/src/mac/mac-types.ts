// What the Mac's socket, its model calls and its dictation rules share: types and the one error, imported by each and
// importing none of them.

import type { MacEngine } from "@voice/db/schema";
import type { ServerWebSocket } from "bun";

import type { ConnectionState } from "./mac-connection";

// The engine can't answer now (signed out, not installed, at its limit): the run
// waits for it rather than failing.
export class MacGone extends Error {
  override name = "MacGone";
}

export interface ModelReply {
  inputTokens: number;
  outputTokens: number;
  text: string;
}

// One model call.
export interface MacCall {
  effort?: string | undefined;
  engine: MacEngine;
  maxTokens: number;
  // The model to run through the selected CLI.
  model: string;
  prompt: string;
  schema: Record<string, unknown>;
  system: string;
}

// What a call's run gives back: the program's stdout and stderr, Codex's final answer file, its exit status, and whether
// its time ran out. Or why it could not run; `canRetryLater` when a sign-in, an install or an update fixes it.
export type ModelOutput =
  | {
      final?: string | undefined;
      status: number;
      stderr: string;
      stdout: string;
      timedOut: boolean;
    }
  | { canRetryLater: boolean; unrun: string };

// Runs one call on this computer (Life's `runVoiceModelCall`, which index.ts passes).
export type RunModelCall = (
  call: MacCall & { timeoutMs: number }
) => Promise<ModelOutput>;

// Whether model calls run now; when not, an auth or limit failure says why (null: this computer
// runs none). In the feed as `macLlm`.
export interface MacLlm {
  able: boolean;
  reason: Unable | null;
}
export type Unable = "auth" | "limit";

// What runs the model calls (model-calls.ts), as a provider calls it (providers.ts).
export interface MacRunner {
  able: (engine: MacEngine) => boolean;
  llm: (call: MacCall) => Promise<ModelReply>;
}

export interface Session {
  connection: ConnectionState;
}
export type Socket = ServerWebSocket<Session>;
