// What the Mac's socket, its model calls and its dictation rules share: types and the one error, imported by each and
// importing none of them.

import type { MacEngine } from "@voice/db/schema";
import type { ServerWebSocket } from "bun";

// The Mac went away (asleep, offline, signed out, at its limit) before answering: the run
// waits for it rather than failing.
export class MacGone extends Error {
  override name = "MacGone";
}

export interface ModelReply {
  inputTokens: number;
  outputTokens: number;
  text: string;
}

// What becomes of an answer that comes after its call failed.
export type Late = (reply: ModelReply) => void;

// One model call for the Mac, as sent (with its type, id and timeout).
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

// Whether model calls run on the Mac now; when not, an auth or limit failure says why (null:
// away or asleep). In the feed as `macLlm`.
export interface MacLlm {
  able: boolean;
  reason: Unable | null;
}
export type Unable = "auth" | "limit";

// The Mac's model runner, as a provider calls it (providers.ts).
export interface MacRunner {
  able: (engine: MacEngine) => boolean;
  llm: (call: MacCall, late?: Late) => Promise<ModelReply>;
}

// What the phone reads in the feed (openapi `MacWatch`).
export interface MacView {
  asleep: boolean;
  heardAt: string;
  watchedThrough: string;
}

export interface Session {
  // The engines its hello listed; null until it said hello.
  engines: MacEngine[] | null;
  // An event failed: the socket is closing, and nothing more on it counts.
  failed: boolean;
  heardAt: Date;
}
export type Socket = ServerWebSocket<Session>;
