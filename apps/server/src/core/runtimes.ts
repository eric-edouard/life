import { z } from "zod";

// The runtimes the agent service drives, by name, and what each is and can do.

/** The runtimes the agent service drives (`agent-service/runtimes/`), by name. */
export const RuntimeName = z.enum(["claude", "codex", "pi"]);
export type RuntimeName = z.infer<typeof RuntimeName>;
/** Life ships pi as the default when no runtime is set and the fallback for a fresh Claude agent. */
export const BUILT_IN_RUNTIME: RuntimeName = "pi";

/**
 * What each runtime is and can do, read wherever code would otherwise test a runtime's name: `word`, the program as
 * its maker calls it (as he reads it); `canListInHisClaudeApp`, its sessions listed in his Claude app's sidebar, where
 * the Life plugin runs in them, while the agent service runs on his default login (`isUsingOwnerClaudeLogin`). What a runtime does (`paused`, `continueOnMac`) is on its `Runtime` (`agent-service/runtimes/contract.ts`).
 */
export const RUNTIME_CAPABILITIES: Record<
  RuntimeName,
  {
    canListInHisClaudeApp: boolean;
    fallsBackToBuiltIn: boolean;
    /** Who its turns are spent with (spending's provider): Claude's and Codex's plans, or OpenRouter on Life's key. */
    spentWith: "claude" | "codex" | "openrouter";
    word: string;
  }
> = {
  claude: {
    canListInHisClaudeApp: true,
    fallsBackToBuiltIn: true,
    spentWith: "claude",
    word: "Claude Code",
  },
  codex: {
    canListInHisClaudeApp: false,
    fallsBackToBuiltIn: false,
    spentWith: "codex",
    word: "Codex",
  },
  pi: {
    canListInHisClaudeApp: false,
    fallsBackToBuiltIn: false,
    spentWith: "openrouter",
    word: "pi",
  },
};

/** Runtime `runtime`'s capabilities (`RUNTIME_CAPABILITIES`), none for a runtime the agent service doesn't know (a test's). */
export const capabilitiesOf = (runtime: string) =>
  RUNTIME_CAPABILITIES[runtime as RuntimeName] as
    | (typeof RUNTIME_CAPABILITIES)[RuntimeName]
    | undefined;
