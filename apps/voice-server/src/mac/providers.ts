// The text model for conversation intelligence, asked for a strict JSON schema: the Mac,
// on the owner's subscription, and nothing else. Only transcript text, speaker names, capture
// times and the owner's title are sent (docs/providers.md). Tests pass a fake Mac model.

import type { MacEngine } from "@voice/db/schema";

import { switches } from "../store/index";
import type { Late, MacRunner } from "./mac-types";
import { MacGone } from "./mac-types";

const MAX_OUTPUT_TOKENS = 16_000;
// What the Mac helper runs (apps/voice-quiet): Sonnet for every call (owner, October 11: one
// model for titles, recaps and who's who; Haiku named people too unreliably).
const MAC_MODELS = {
  claude: "claude-sonnet-5-5",
  codex: "gpt-6.1-sol",
} as const;
const CODEX_EFFORT = "medium";
const macProvenance = (engine: MacEngine) => ({
  model: MAC_MODELS[engine],
  name: engine === "codex" ? ("codex" as const) : ("claude-code" as const),
  reasoningEffort: engine === "codex" ? CODEX_EFFORT : null,
});

export interface ModelCall {
  schema: Record<string, unknown>;
  system: string;
  user: string;
}

// The Mac helper runs the call with Codex or Claude Code on the owner's subscription (mac-socket.ts), so
// it costs nothing. Ready only while the Mac is able; otherwise runs wait for it. The only
// provider the server summarizes with: summaries never spend API credits. Never ready while
// the AI switch is off (switches.ts): runs wait as if the Mac were away.
export function macProvider(
  mac: MacRunner,
  paused: () => boolean = () => false,
  engine: () => MacEngine = () => switches().engine
) {
  // One engine, frozen: its snapshot is itself.
  const selected = (choice: MacEngine) => ({
    ...macProvenance(choice),
    call: ({ schema, system, user }: ModelCall, late?: Late) =>
      paused()
        ? Promise.reject(new MacGone("AI is paused"))
        : mac.llm(
            {
              effort: choice === "codex" ? CODEX_EFFORT : undefined,
              engine: choice,
              maxTokens: MAX_OUTPUT_TOKENS,
              model: MAC_MODELS[choice],
              prompt: user,
              schema,
              system,
            },
            late
          ),
    ready: () => !paused() && mac.able(choice),
  });
  return {
    call: (call: ModelCall, late?: Late) => selected(engine()).call(call, late),
    get model() {
      return MAC_MODELS[engine()];
    },
    get name() {
      return macProvenance(engine()).name;
    },
    ready: () => !paused() && mac.able(engine()),
    get reasoningEffort() {
      return macProvenance(engine()).reasoningEffort;
    },
    snapshot: () => selected(engine()),
  };
}

export type MacModel = ReturnType<typeof macProvider>;
export type ModelSession = ReturnType<MacModel["snapshot"]>;
