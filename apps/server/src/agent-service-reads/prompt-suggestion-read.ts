import { existsSync, readFileSync } from "node:fs";

import { z } from "zod";

import { AGENT_SERVICE_PROMPT_SUGGESTION } from "../core/paths";

/** Ephemeral predicted follow-up for the latest completed main-session reply (`AGENT_SERVICE_PROMPT_SUGGESTION`). */
export const StoredPromptSuggestion = z.object({
  entry: z.number().int().min(1),
  text: z.string().trim().min(1).max(500),
});
export type StoredPromptSuggestion = z.infer<typeof StoredPromptSuggestion>;

/** Reads the latest ephemeral prompt suggestion from `file`, or null when absent or malformed. */
export function readPromptSuggestion(
  file: string = AGENT_SERVICE_PROMPT_SUGGESTION
): StoredPromptSuggestion | null {
  if (!existsSync(file)) {
    return null;
  }
  try {
    const parsed = StoredPromptSuggestion.safeParse(
      JSON.parse(readFileSync(file, "utf-8"))
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
