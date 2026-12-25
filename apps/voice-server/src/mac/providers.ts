// The text model for conversation intelligence, asked for a strict JSON schema: Claude Code or Codex
// on the owner's subscription, and nothing else. Only transcript text, speaker names, capture
// times and the owner's title are sent (docs/providers.md). Tests pass a fake Mac model.

import { FLASH_MODEL } from "@life/server/src/core/model-selection";
import type { MacEngine } from "@voice/db/schema";

import { switches } from "../store/index";
import type { MacRunner } from "./mac-types";
import { MacGone } from "./mac-types";

const MAX_OUTPUT_TOKENS = 16_000;
// Sonnet for Claude, GPT-6.1 Sol for Codex, DeepSeek Flash 1214 (ZDR) for OpenRouter.
const MAC_MODELS = {
  claude: "claude-sonnet-5-5",
  codex: "gpt-6.1-sol",
  openrouter: FLASH_MODEL,
} as const;
const CODEX_EFFORT = "medium";
const macProvenance = (engine: MacEngine) => ({
  model: MAC_MODELS[engine],
  name:
    engine === "codex"
      ? ("codex" as const)
      : engine === "openrouter"
        ? ("openrouter" as const)
        : ("claude-code" as const),
  reasoningEffort: engine === "codex" ? CODEX_EFFORT : null,
});

export interface ModelCall {
  schema: Record<string, unknown>;
  system: string;
  user: string;
}

// The call runs with Codex or Claude Code on the owner's subscription (model-calls.ts), so
// it costs nothing. Ready only while the engine is able; otherwise runs wait for it. The only
// provider the server summarizes with: summaries never spend API credits. Never ready while
// the AI switch is off (switches.ts): runs wait.
export function macProvider(
  runner: MacRunner,
  paused: () => boolean = () => false,
  engine: () => MacEngine = () => switches().engine
) {
  // One engine, frozen: its snapshot is itself.
  const selected = (choice: MacEngine) => ({
    ...macProvenance(choice),
    call: ({ schema, system, user }: ModelCall) =>
      paused()
        ? Promise.reject(new MacGone("AI is paused"))
        : runner.llm({
            effort: choice === "codex" ? CODEX_EFFORT : undefined,
            engine: choice,
            maxTokens: MAX_OUTPUT_TOKENS,
            model: MAC_MODELS[choice],
            prompt: user,
            schema,
            system,
          }),
    ready: () => !paused() && runner.able(choice),
  });
  return {
    call: (call: ModelCall) => selected(engine()).call(call),
    get model() {
      return MAC_MODELS[engine()];
    },
    get name() {
      return macProvenance(engine()).name;
    },
    ready: () => !paused() && runner.able(engine()),
    get reasoningEffort() {
      return macProvenance(engine()).reasoningEffort;
    },
    snapshot: () => selected(engine()),
  };
}

export type MacModel = ReturnType<typeof macProvider>;
export type ModelSession = ReturnType<MacModel["snapshot"]>;
