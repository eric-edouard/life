import { z } from "zod";

import { OPENROUTER_DEEPSEEK } from "./prices";

export const FLASH_MODEL = OPENROUTER_DEEPSEEK.slice("openrouter:".length);
export const PI_FLASH = `openrouter/${FLASH_MODEL}`;
export const isOtherOpenRouterModel = (id: string) =>
  id.startsWith("openrouter/") && id !== PI_FLASH;
export const SelectedModel = z
  .string()
  .trim()
  .min(1)
  .refine(
    (id) => !isOtherOpenRouterModel(id),
    "OpenRouter uses DeepSeek Flash."
  );

// What an agent runs on, as T3 names it (`ModelSelection`, T3's `contracts/src/modelSelection.ts`): one of T3's provider
// instances, a model it offers and that model's options. Life names no provider: an instance, its models and their
// options come from T3's live catalog (`readT3Catalog`, `agent-service/runtimes/t3/t3-catalog.ts`).

/** One of a model's options, by T3's descriptor id (an effort, a mode), and the value picked. */
export const SelectionOption = z
  .object({
    id: z.string().trim().min(1),
    value: z.union([z.string().trim().min(1), z.boolean()]),
  })
  .strict();
export type SelectionOption = z.infer<typeof SelectionOption>;

/** T3's provider instance id: a slug, as T3 checks it. */
export const InstanceId = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/u);

/** T3's selection, verbatim: an instance, a model it offers, its options. */
export const ModelSelection = z
  .object({
    instanceId: InstanceId,
    model: SelectedModel,
    options: z.array(SelectionOption).optional(),
  })
  .strict();
export type ModelSelection = z.infer<typeof ModelSelection>;

/** What an agent runs on before T3 confirms it (`requireT3Selection`): an instance, a model (null: the instance's default), its options. */
export interface AgentSelection {
  /** A setup default must prove subscription access again before each turn. */
  setupProvider?: "codex" | "claudeAgent" | "none";
  instanceId: string;
  model: string | null;
  options?: SelectionOption[];
}

/** His selection setting: T3's, its model left out to take the instance's default model. */
export const SettingSelection = ModelSelection.extend({
  model: SelectedModel.optional(),
});

/** One key per selection, so two read as the same choice only when instance, model and options all match. */
export const selectionKeyOf = (s: {
  instanceId: string;
  model?: string | null;
  options?: readonly SelectionOption[] | null;
}) =>
  JSON.stringify([
    s.instanceId,
    s.model ?? null,
    [...(s.options ?? [])]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((o) => [o.id, o.value]),
  ]);

/** Stored options (a JSON array), as a selection's: none when absent or unreadable. */
export const optionsOf = (
  json: string | null | undefined
): SelectionOption[] | undefined => {
  if (json === null || json === undefined || json === "") {
    return undefined;
  }
  try {
    const parsed = z.array(SelectionOption).safeParse(JSON.parse(json));
    return parsed.success && parsed.data.length > 0 ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The runtime names Life stored until v0.12, before agents ran on a T3 selection, and the T3 instance and effort option
 * each ran on. Read by the settings converter and the store step `selections-from-runtimes` alone.
 */
export const RETIRED_RUNTIME_INSTANCES = {
  claude: { effort: "effort", instanceId: "claudeAgent" },
  codex: { effort: "reasoningEffort", instanceId: "codex" },
  pi: { effort: "thinking", instanceId: "pi" },
} as const;
