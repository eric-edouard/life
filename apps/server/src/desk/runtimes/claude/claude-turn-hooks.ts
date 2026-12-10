import type { Agent, Usage } from "../contract";
import { IN_FORCE_EVERY } from "../contract";
import { runningUsdOf } from "../plan-spending";
import type { inTurnSpendingStop } from "../spending-in-turn";

/** What these hooks read of Claude's hook input (the SDK's `HookInput`; this file stays off the SDK, `MODEL_SPAWN`). */
interface HookHeard {
  agent_id?: string;
  hook_event_name: string;
  tool_name?: string;
}

/** A `PreToolUse` hook's refusal of the call, with `reason`. */
export const denyPreToolUse = (reason: string) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "deny" as const,
    permissionDecisionReason: reason,
  },
});

/** The hooks on a connection's running turn: its spending stop before each call, his context again every `IN_FORCE_EVERY` calls of its own (a helper's skipped). */
export function turnHooksOf(
  a: Agent,
  current: () => { calls: number; spent: Map<string, Usage> } | undefined,
  inForce: () => string,
  stop: ReturnType<typeof inTurnSpendingStop>,
  end: () => void
) {
  // biome-ignore lint/suspicious/useAwait: a hook returns a promise (the SDK's HookCallback)
  const post = async (input: HookHeard) => {
    const t = current();
    if (input.hook_event_name !== "PostToolUse" || !t || input.agent_id) {
      return {};
    }
    t.calls += 1;
    const text = inForce();
    return text && t.calls % IN_FORCE_EVERY === 0
      ? {
          hookSpecificOutput: {
            additionalContext: text,
            hookEventName: "PostToolUse" as const,
          },
        }
      : {};
  };
  const pre = async (input: HookHeard) => {
    const t = current();
    if (input.hook_event_name !== "PreToolUse" || !t) {
      return {};
    }
    await stop.heard(runningUsdOf("claude", a.model, [...t.spent.values()]));
    const { isEnd, why } = stop.callOf(input.tool_name ?? "");
    if (isEnd) {
      end();
    }
    return why ? denyPreToolUse(why) : {};
  };
  return { post, pre };
}
