import { z } from "zod";
import type { Engine } from "./names";

// The runtimes the desk drives, by name, and what each is and can do.

/** The runtimes the desk drives (`desk/runtimes/`), by name. */
export const RuntimeName = z.enum(["claude", "codex", "pi"]);
export type RuntimeName = z.infer<typeof RuntimeName>;
/** pi, pinned in Life: every install runs it, so it is the runtime a start falls to when his settings name none, and the one an agent with no session takes when its own can't run (the owner's word of 22 Nov 2026). */
export const BUILT_IN_RUNTIME: RuntimeName = "pi";

/** The runtime that runs on `engine`'s own sign-in: Claude's or Codex's, else pi (OpenRouter, allmodels.io, none). */
export const runtimeOfEngine = (engine?: Engine): RuntimeName =>
  engine === "claude" || engine === "codex" ? engine : BUILT_IN_RUNTIME;

/**
 * What each runtime is and can do, read wherever code would otherwise test a runtime's name: `word`, the program as
 * its maker calls it (as he reads it); `canListInHisClaudeApp`, its sessions listed in his Claude app's sidebar, where
 * the Life plugin runs in them, while the desk runs on his default login (`isDeskInHisClaudeApp`). What a runtime does (`paused`, `continueOnMac`) is on its `Runtime` (`desk/runtimes/contract.ts`).
 */
export const RUNTIME_CAPABILITIES: Record<
  RuntimeName,
  {
    canListInHisClaudeApp: boolean;
    /** Who its turns are spent with (spending's provider): Claude's and Codex's plans, or OpenRouter on Life's key. */
    spentWith: "claude" | "codex" | "openrouter";
    word: string;
  }
> = {
  claude: {
    canListInHisClaudeApp: true,
    spentWith: "claude",
    word: "Claude Code",
  },
  codex: { canListInHisClaudeApp: false, spentWith: "codex", word: "Codex" },
  pi: { canListInHisClaudeApp: false, spentWith: "openrouter", word: "pi" },
};

/** Runtime `runtime`'s capabilities (`RUNTIME_CAPABILITIES`), none for a runtime the desk doesn't know (a test's). */
export const capabilitiesOf = (runtime: string) =>
  RUNTIME_CAPABILITIES[runtime as RuntimeName] as
    | (typeof RUNTIME_CAPABILITIES)[RuntimeName]
    | undefined;
