import { z } from "zod";

import { AGENT_PROVIDERS, providerNameOfDriver } from "../core/agent-providers";
import { clock, MIN } from "../core/clock";
import { readJson } from "../core/files";
import type { SelectionOption } from "../core/model-selection";
import { InstanceId, PI_FLASH, ModelSelection } from "../core/model-selection";
import { AGENT_CHOICES } from "../core/paths";
import { isPricedOn, listUsdOf } from "../core/prices";
import { UsageWindow } from "../core/usage-window";
import { wall } from "../memory/time/zone-store";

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
      openRouterModel: z.string().optional(),
      retention: z
        .enum(["nothing", "flagged", "noPromise", "unknown"])
        .optional(),
      isAccepted: z.boolean().optional(),
      maker: z.string().optional(),
      tier: z.string().optional(),
      priceMultiple: z.number().nullable().optional(),
      inputPerM: z.number().optional(),
      outputPerM: z.number().optional(),
      isDefault: z.boolean().optional(),
      name: z.string(),
      options: z.array(ChoiceOption),
    })
  ),
});
export type AgentChoice = z.infer<typeof AgentChoice>;

export { UsageWindow } from "../core/usage-window";

export const AccountUsage = z.object({
  instanceId: InstanceId,
  limit: UsageWindow.optional(),
  reserves: z
    .array(
      z.object({
        model: z.string(),
        over: z.boolean(),
        observedAt: z.iso.datetime(),
        expiresAt: z.iso.datetime(),
      })
    )
    .optional(),
});

const isoTime = z.iso.datetime({ offset: true });

/**
 * One account's plan usage as T3 last read it: its windows, the resets it holds saved, and whether T3 may read it. Named
 * parts only, so T3's credential fingerprint, emails and error text stop at the parser (`accountPlanUsagesOf`).
 */
export const AccountPlanUsage = z.object({
  checkedAt: isoTime,
  driver: z.string(),
  instanceId: InstanceId,
  /** Absent when it may be an email. */
  label: z.string().optional(),
  needsUsageAccess: z.literal(true).optional(),
  savedResets: z
    .object({
      count: z.number().int().nonnegative(),
      nextCreditId: z.string().optional(),
      nextExpiresAt: isoTime.optional(),
      options: z
        .array(
          z.object({
            count: z.number().int().nonnegative(),
            creditId: z.string(),
            description: z.string(),
            expiresAt: isoTime.optional(),
            label: z.string(),
          })
        )
        .optional(),
    })
    .optional(),
  /** Why T3 has no reading: the plan has none, or the last read failed (the windows are then the last good ones). */
  unavailable: z.enum(["unsupported", "probeFailed"]).optional(),
  windows: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(["session", "weekly", "monthly", "other"]),
      label: z.string(),
      modelIds: z.array(z.string()).optional(),
      resetsAt: isoTime.optional(),
      usedPercent: z.number().min(0).max(100),
      windowDurationMins: z.number().int().nonnegative().optional(),
    })
  ),
});
export type AccountPlanUsage = z.infer<typeof AccountPlanUsage>;

export const AgentChoices = z.object({
  accounts: z.array(AccountUsage).optional(),
  /** Every signed-in account T3 reads the plan of, one that can't run agents now included. */
  planUsages: z.array(AccountPlanUsage).optional(),
  reservePercent: z.number().min(0).max(100).optional(),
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

/** Two missed polls, a changed threshold or an expired T3 reading leave capacity unknown. */
export function subscriptionReserveOf(
  selection: { instanceId: string; model: string | null },
  choices: AgentChoices | undefined,
  percent: number,
  now: number
) {
  if (!choices || choices.reservePercent !== percent) return undefined;
  const age = now - Date.parse(choices.at);
  if (!(age >= 0 && age < MIN)) return undefined;
  const models = choices.instances.find(
    (i) => i.instanceId === selection.instanceId
  )?.models;
  const model =
    selection.model === null
      ? (models?.find((m) => m.isDefault === true) ?? models?.[0])
      : models?.find((m) => m.id === selection.model);
  const reading = choices.accounts
    ?.find((a) => a.instanceId === selection.instanceId)
    ?.reserves?.find((r) => r.model === model?.id);
  return reading &&
    Date.parse(reading.observedAt) <= now &&
    now < Date.parse(reading.expiresAt)
    ? reading
    : undefined;
}

const ACCOUNT_PREFIXES = AGENT_PROVIDERS.flatMap((p) =>
  p.alias === undefined ? [p.driver] : [p.alias, p.driver]
).join("|");
const ACCOUNT_ID_RE = new RegExp(
  `^(${ACCOUNT_PREFIXES})_([23]|[0-9a-f]{12})$`,
  "iu"
);

/** T3's own name for an account, else its id in words: `claude_2` is "Claude, second account", `codex_0b8f3c2e1d4a` is "Codex, another account". */
export const accountNameOf = ({
  displayName,
  instanceId,
}: {
  displayName?: string | undefined;
  instanceId: string;
}): string => {
  if (displayName !== undefined && displayName !== "") {
    return displayName;
  }
  const [, program = instanceId, suffix] = ACCOUNT_ID_RE.exec(instanceId) ?? [];
  const name =
    AGENT_PROVIDERS.find((p) => p.driver === program || p.alias === program)
      ?.name ?? undefined;
  if (name === undefined) {
    return instanceId;
  }
  if (suffix === undefined) {
    return name;
  }
  if (suffix === "2") {
    return `${name}, second account`;
  }
  if (suffix === "3") {
    return `${name}, third account`;
  }
  return `${name}, another account`;
};

/** Resolve secondary accounts by their T3 driver. Never derive a provider from a custom account label. */
export function providerFamilyOf(
  instanceId: string,
  choices = readAgentChoices()
) {
  const driver =
    choices?.instances.find((i) => i.instanceId === instanceId)?.driver ??
    instanceId;
  return providerNameOfDriver(driver);
}

/** Display label for an instance id from `choices`, falling back to known driver names. */
export const accountLabelOf = (
  choices: AgentChoices | undefined,
  instanceId: string | undefined
): string => {
  const known =
    choices?.instances.find((instance) => instance.instanceId === instanceId)
      ?.label ??
    choices?.planUsages?.find((account) => account.instanceId === instanceId)
      ?.label;
  // A custom account label may be an email: what a person reads never carries one.
  if (known !== undefined && known !== "" && !known.includes("@")) {
    return known;
  }
  const name =
    instanceId === undefined ? undefined : accountNameOf({ instanceId });
  return name !== undefined && !name.includes("@") ? name : "Your account";
};

/** The words for selection `s` among `choices`: its account's (`accountLabelOf`) and its model's name, its id when T3
 * doesn't list it. */
export function selectionLabelOf(
  s: { instanceId: string; model?: string | null },
  choices: AgentChoices | undefined
) {
  const instance = choices?.instances.find(
    (i) => i.instanceId === s.instanceId
  );
  const model = instance?.models.find((m) => m.id === s.model);
  return [accountLabelOf(choices, s.instanceId), model?.name ?? s.model]
    .filter(Boolean)
    .join(" · ");
}

/** Relative list price for the same uncached mix in setup and Settings. T3 alone decides eligibility. */
export function modelLabelerOf() {
  // Price rows use UTC days. Setup can run before memory records a time zone.
  const day = wall(clock().toISOString(), "UTC").day;
  const cost = (item: string) =>
    isPricedOn(item, day)
      ? listUsdOf(item, day, { input: 3000, cached: 0, output: 1000 })
      : undefined;
  const economy = cost("claude:haiku");
  const frontier = cost("claude:opus");
  return (driver: string, id: string, name: string) => {
    const rate =
      id === "default" || (driver !== "claudeAgent" && driver !== "codex")
        ? undefined
        : cost(`${driver}:${id}`);
    const band =
      rate === undefined || economy === undefined || frontier === undefined
        ? undefined
        : rate <= economy
          ? "Low"
          : rate >= frontier
            ? "High"
            : "Mid";
    return band ? `${name} · ${band} list price` : name;
  };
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
    openRouterModel?: string;
    retention?: "nothing" | "flagged" | "noPromise" | "unknown";
    isAccepted?: boolean;
    effort?: string;
  };
  label: string;
  value: { instanceId: string; model: string; options?: SelectionOption[] };
}[] {
  if (!choices) return [];
  const modelLabel = modelLabelerOf();
  return choices.instances.flatMap((i) =>
    i.models.flatMap((m) => {
      const name = modelLabel(i.driver, m.id, m.name);
      const label = `${i.label} · ${name}`;
      const reasoning = m.options.find(
        (o) => o.role === "reasoning" && o.type === "select"
      );
      const base = { instanceId: i.instanceId, model: m.id };
      const agent = {
        account: i.label,
        instanceId: i.instanceId,
        model: name,
        modelId: m.id,
        ...(m.openRouterModel !== undefined
          ? {
              openRouterModel: m.openRouterModel,
              retention: m.retention,
              isAccepted: m.isAccepted,
            }
          : {}),
      };
      return reasoning?.values !== undefined && reasoning.values.length > 0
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
      ? (models.find((m) => m.isDefault === true) ?? models[0])
      : models.find((m) => m.id === s.model);
  const reasoning = model?.options.find((o) => o.role === "reasoning");
  return reasoning?.values?.some((v) => v.id === value) === true &&
    s.options?.some((o) => o.id === reasoning.id) !== true
    ? { ...s, options: [...(s.options ?? []), { id: reasoning.id, value }] }
    : s;
}

/**
 * Selection `s` with its model's reasoning option (`role: "reasoning"`) stepped down in-place to `value` when `s`
 * already carries a concrete value strictly above `value` in T3's catalog (leaving `"default"`, unset, lower, or
 * equal values untouched and preserving all other options); else `s` as it is.
 */
export function withCappedReasoningOf<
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
      ? (models.find((m) => m.isDefault === true) ?? models[0])
      : models.find((m) => m.id === s.model);
  const reasoning = model?.options.find((o) => o.role === "reasoning");
  if (reasoning?.type !== "select" || reasoning.values === undefined) {
    return s;
  }
  const capIndex = reasoning.values.findIndex((v) => v.id === value);
  if (capIndex === -1) {
    return s;
  }
  const current = s.options?.find((o) => o.id === reasoning.id);
  if (
    current === undefined ||
    typeof current.value !== "string" ||
    current.value === "default"
  ) {
    return s;
  }
  const currentIndex = reasoning.values.findIndex(
    (v) => v.id === current.value
  );
  if (currentIndex <= capIndex) {
    return s;
  }
  return {
    ...s,
    options: s.options?.map((o) =>
      o.id === reasoning.id ? { ...o, value } : o
    ),
  };
}

/**
 * His defaults (his words of 19 and 23 Dec 2026), in order, for what he set none of: Claude on Sonnet 5.6 at medium effort
 * (on Opus 5.5 while an account doesn't list it), Codex on GPT-6.3-Astra at medium, Pi on DeepSeek V4.1 (1214). Each names T3's driver, so every account of that provider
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
    modelId: "claude-sonnet-5-6",
    options: [{ id: "effort", value: "medium" }],
  },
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
  { driver: "pi", modelId: PI_FLASH },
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
