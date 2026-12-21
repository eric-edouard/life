import { z } from "zod";

import { readJson } from "../core/files";
import type { SelectionOption } from "../core/model-selection";
import { InstanceId, ModelSelection } from "../core/model-selection";
import { AGENT_CHOICES } from "../core/paths";

// What the owner can pick his agents to run on: T3's ready, signed-in instances as its catalog lists them now
// (`agentChoicesOf`, `agent-service/runtimes/t3/t3-catalog.ts`), written by the agent service, read by his settings and
// his agents' pages. Life adds no instance, model or option of its own.

const Value = z.object({
  id: z.string(),
  isDefault: z.boolean().optional(),
  label: z.string(),
});

/** One of a model's options as T3 describes it: a pick among `values`, or on and off. */
export const ChoiceOption = z.object({
  id: z.string(),
  label: z.string(),
  /** Its role: `reasoning` (its effort, as T3 tells it: marked so or a known effort id, `agentChoicesOf`), `mode`; none for any other. */
  role: z.enum(["reasoning", "mode"]).optional(),
  type: z.enum(["select", "boolean"]),
  values: z.array(Value).optional(),
});

export const AgentChoice = z.object({
  /** T3's driver of the instance: every account of one provider shares it. */
  driver: z.string(),
  instanceId: InstanceId,
  label: z.string(),
  models: z.array(
    z.object({
      id: z.string(),
      isDefault: z.boolean().optional(),
      name: z.string(),
      options: z.array(ChoiceOption),
    })
  ),
});
export type AgentChoice = z.infer<typeof AgentChoice>;

/** Only the window T3 confirms is blocking work. No allowance calculations or account details. */
export const UsageWindow = z.object({
  kind: z.enum(["session", "weekly", "monthly", "other"]),
  resetsAt: z.iso.datetime({ offset: true }),
  windowDurationMins: z.number().int().positive().optional(),
});
export type UsageWindow = z.infer<typeof UsageWindow>;
export const AccountUsage = z.object({
  instanceId: InstanceId,
  limit: UsageWindow.optional(),
});

export const AgentChoices = z.object({
  accounts: z.array(AccountUsage).optional(),
  backup: ModelSelection.nullable().optional(),
  at: z.iso.datetime(),
  instances: z.array(AgentChoice),
});
export type AgentChoices = z.infer<typeof AgentChoices>;

/** The choices the agent service last read from T3; none before its first read (T3 not up yet). */
export const readAgentChoices = (path = AGENT_CHOICES) => {
  const parsed = AgentChoices.safeParse(readJson(path));
  return parsed.success ? parsed.data : undefined;
};

/** Resolve secondary accounts by their T3 driver. Never derive a provider from a custom account label. */
export function providerFamilyOf(
  instanceId: string,
  choices = readAgentChoices()
) {
  const driver =
    choices?.instances.find((i) => i.instanceId === instanceId)?.driver ??
    instanceId;
  return driver === "codex"
    ? "Codex"
    : driver === "claudeAgent"
      ? "Claude"
      : "AI provider";
}

/** The words for selection `s` among `choices`: the instance's and model's names, its ids when T3 lists it no more. */
export function selectionLabelOf(
  s: { instanceId: string; model?: string | null },
  choices: AgentChoices | undefined
) {
  const instance = choices?.instances.find(
    (i) => i.instanceId === s.instanceId
  );
  const model = instance?.models.find((m) => m.id === s.model);
  return [instance?.label ?? s.instanceId, model?.name ?? s.model]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Keep T3’s display names separate for the phone’s dependent pickers. Each model offers each
 * value of its reasoning option when it has one (`role: "reasoning"`), labelled in T3's words.
 */
export function selectionChoicesOf(choices: AgentChoices | undefined): {
  agent: {
    account: string;
    instanceId: string;
    model: string;
    modelId: string;
    effort?: string;
  };
  label: string;
  value: { instanceId: string; model: string; options?: SelectionOption[] };
}[] {
  return (choices?.instances ?? []).flatMap((i) =>
    i.models.flatMap((m) => {
      const label = `${i.label} · ${m.name}`;
      const reasoning = m.options.find(
        (o) => o.role === "reasoning" && o.type === "select"
      );
      const base = { instanceId: i.instanceId, model: m.id };
      const agent = {
        account: i.label,
        instanceId: i.instanceId,
        model: m.name,
        modelId: m.id,
      };
      return reasoning?.values?.length
        ? reasoning.values.map((v) => ({
            agent: { ...agent, effort: v.label },
            label: `${label} · ${v.label}`,
            value: { ...base, options: [{ id: reasoning.id, value: v.id }] },
          }))
        : [{ agent, label, value: base }];
    })
  );
}

/**
 * Selection `s` with its model's reasoning option (`role: "reasoning"`) at `value`, when `s` sets that option none
 * and T3 offers `value` for it; else `s` as it is. Its model: the one it names, else the instance's default.
 */
export function withReasoningOf<
  S extends {
    instanceId: string;
    model: string | null;
    options?: SelectionOption[];
  },
>(s: S, value: string, choices = readAgentChoices()): S {
  const models =
    choices?.instances.find((i) => i.instanceId === s.instanceId)?.models ?? [];
  const model =
    s.model === null
      ? (models.find((m) => m.isDefault) ?? models[0])
      : models.find((m) => m.id === s.model);
  const reasoning = model?.options.find((o) => o.role === "reasoning");
  return reasoning?.values?.some((v) => v.id === value) &&
    !s.options?.some((o) => o.id === reasoning.id)
    ? { ...s, options: [...(s.options ?? []), { id: reasoning.id, value }] }
    : s;
}

/**
 * His defaults (his words of 19 Dec 2026), in order, for what he set none of: Claude on Opus 5.5 at medium effort, Codex
 * on GPT-6.3-Astra at medium, Pi on DeepSeek V4.1 (1214). Each names T3's driver, so every account of that provider
 * ("Codex 2" too) has it, and counts only while T3's catalog lists that model and those options on the instance
 * (`builtInOf`); Life adds none T3 doesn't offer.
 */
const BUILT_IN_SELECTIONS: readonly {
  driver: string;
  /** The model's T3 id; not named `model`, which only the model stamp's callers may set to a literal. */
  modelId: string;
  options?: SelectionOption[];
}[] = [
  {
    driver: "claudeAgent",
    modelId: "claude-opus-5-5",
    options: [{ id: "effort", value: "medium" }],
  },
  {
    driver: "codex",
    modelId: "gpt-6.3-astra",
    options: [{ id: "reasoningEffort", value: "medium" }],
  },
  { driver: "pi", modelId: "openrouter/deepseek/deepseek-v4.1-flash-1214" },
];

/**
 * His built-in default for `instanceId` (with none, the first in his order on any instance T3 lists, in T3's order),
 * on the instance it holds for, when T3's catalog lists it there now.
 */
export function builtInOf(instanceId?: string, choices = readAgentChoices()) {
  const instances = (choices?.instances ?? []).filter(
    (i) => instanceId === undefined || i.instanceId === instanceId
  );
  for (const b of BUILT_IN_SELECTIONS) {
    const on = instances.find((i) => {
      const model =
        i.driver === b.driver
          ? i.models.find((m) => m.id === b.modelId)
          : undefined;
      return (
        model !== undefined &&
        (b.options ?? []).every(
          (o) =>
            model.options
              .find((c) => c.id === o.id)
              ?.values?.some((v) => v.id === o.value) === true
        )
      );
    });
    if (on !== undefined) {
      return { ...b, instanceId: on.instanceId };
    }
  }
  return undefined;
}
