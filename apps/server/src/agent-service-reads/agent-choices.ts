import { z } from "zod";

import { readJson } from "../core/files";
import type { SelectionOption } from "../core/model-selection";
import { InstanceId } from "../core/model-selection";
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

export const AgentChoices = z.object({
  at: z.iso.datetime(),
  instances: z.array(AgentChoice),
});
export type AgentChoices = z.infer<typeof AgentChoices>;

/** The choices the agent service last read from T3; none before its first read (T3 not up yet). */
export const readAgentChoices = (path = AGENT_CHOICES) => {
  const parsed = AgentChoices.safeParse(readJson(path));
  return parsed.success ? parsed.data : undefined;
};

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
 * Every selection the owner can pick in one tap (his settings' pills): each instance's models, and per model each
 * value of its reasoning option when it has one (`role: "reasoning"`), labelled in T3's words.
 */
export function selectionChoicesOf(choices: AgentChoices | undefined) {
  return (choices?.instances ?? []).flatMap((i) =>
    i.models.flatMap((m) => {
      const label = `${i.label} · ${m.name}`;
      const reasoning = m.options.find(
        (o) => o.role === "reasoning" && o.type === "select"
      );
      const base = { instanceId: i.instanceId, model: m.id };
      return reasoning?.values?.length
        ? reasoning.values.map((v) => ({
            label: `${label} · ${v.label}`,
            value: { ...base, options: [{ id: reasoning.id, value: v.id }] },
          }))
        : [{ label, value: base }];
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
