/** Fixed pre-prompt refusal reasons shared by the runtime contract and main-session wire. */
export const PRE_PROMPT_REFUSAL_REASONS = [
  "signed_out",
  "memory_only",
  "account_mismatch",
  "model_unavailable",
  "account_unavailable",
  "model_paused",
  "check_unavailable",
  "missing_host_hooks",
] as const;
export type PrePromptRefusalReason =
  (typeof PRE_PROMPT_REFUSAL_REASONS)[number];

export interface PrePromptRefusal {
  model?: string;
  program?: string;
  reason: PrePromptRefusalReason;
}
