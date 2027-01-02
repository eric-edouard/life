/** Fixed pre-prompt refusal reasons shared by the runtime contract and main-session wire. */
export const PRE_PROMPT_REFUSAL_REASONS = [
  "signed_out",
  "memory_only",
  "no_agent_choice",
  "account_mismatch",
  "model_unavailable",
  "account_unavailable",
  "model_paused",
  "check_unavailable",
  "missing_host_hooks",
  "isolated_unavailable",
  "previous_work_unconfirmed",
] as const;
export type PrePromptRefusalReason =
  (typeof PRE_PROMPT_REFUSAL_REASONS)[number];

/** Scoped refusals affect only the refusing task or turn and never set a runtime-wide block or dedup. */
export const isScopedPrePromptRefusal = (
  reason: PrePromptRefusalReason
): boolean =>
  reason === "isolated_unavailable" || reason === "previous_work_unconfirmed";

export interface PrePromptRefusal {
  model?: string;
  program?: string;
  reason: PrePromptRefusalReason;
}
