import { z } from "zod";

import type { AgentChoices } from "../../../agent-service-reads/agent-choices";
import {
  AccountPlanUsage,
  accountNameOf,
} from "../../../agent-service-reads/agent-choices";
import { READS_THREAD_PREFIXES } from "../../../agent-service-reads/t3-thread-class";
import type { AgentDriverId } from "../../../core/agent-providers";
import { clock, MIN, realTime } from "../../../core/clock";
import { memoryCodexHome } from "../../../core/codex-login";
import { writeJson } from "../../../core/files";
import type {
  ModelSelection,
  SelectionOption,
} from "../../../core/model-selection";
import { AGENT_CHOICES } from "../../../core/paths";
import { settings } from "../../../core/settings";
import { providerBySetupInstance } from "../../../models/llm";
import {
  openRouterCatalogList,
  readOpenRouterCatalog,
  type OpenRouterCatalogModel,
} from "../../../models/runtime-auth";
import type { PrePromptRefusal } from "../../../wire/main-session-wire";
import { preparePiRoute } from "./pi-routes";
import { readT3Usage } from "./t3-usage";

// T3's catalog of what an agent can run on, read over its own `server.getConfig` (`config.providers`, one per provider
// instance): Life lists the instances that are ready and signed in, with their models and each model's options, and
// names no driver. A selection is checked against it before a turn starts; an instance or model it no longer lists
// refuses, visibly, and nothing is picked in its place.

const Descriptor = z
  .object({
    id: z.string(),
    label: z.string(),
    options: z
      .array(
        z
          .object({
            id: z.string(),
            isDefault: z.boolean().optional(),
            label: z.string(),
          })
          .loose()
      )
      .optional(),
    role: z.string().optional(),
    type: z.string(),
  })
  .loose();
type Descriptor = z.infer<typeof Descriptor>;

const Model = z
  .object({
    capabilities: z
      .object({
        optionDescriptors: z.array(Descriptor).optional(),
        optionProfileId: z.string().optional(),
      })
      .loose()
      .nullish(),
    isDefault: z.boolean().optional(),
    name: z.string(),
    slug: z.string(),
  })
  .loose();

const Instance = z
  .object({
    auth: z.object({ status: z.string() }).loose(),
    displayName: z.string().optional(),
    driver: z.string(),
    /**
     * Life's T3 patches 0004 and 0006: whether the driver runs `toolHooks` on every call, takes a thread's host
     * instructions, and keeps the user's own provider setup out under `personalConfig: false`.
     */
    hostHooks: z
      .object({
        hostInstructions: z.boolean(),
        personalConfigOff: z.boolean().optional(),
        toolHooks: z.boolean(),
      })
      .optional(),
    instanceId: z.string(),
    message: z.string().optional(),
    models: z.array(Model),
    status: z.string(),
    /** T3's reading of its plan, read part by part (`accountPlanUsagesOf`): a shape Life doesn't know never drops the catalog. */
    usageLimits: z.unknown().optional(),
  })
  .loose();
export type T3CatalogInstance = z.infer<typeof Instance>;

const Config = z
  .object({
    modelCapabilityProfiles: z
      .record(z.string(), z.array(Descriptor))
      .optional(),
    providers: z.array(Instance),
    /** The settings T3 runs on: a settings file it rejected leaves its defaults, without Life's. */
    settings: z
      .object({
        hostedWebSearchOffThreads: z.array(z.string()).optional(),
        personalConfig: z.boolean().optional(),
        providerInstances: z.record(z.string(), z.unknown()).optional(),
        toolHooks: z.array(z.unknown()).optional(),
      })
      .loose()
      .optional(),
  })
  .loose();
type T3Config = z.infer<typeof Config>;

/** Where T3's stored entry of a Codex instance can name its home. */
const CodexEntry = z
  .object({
    config: z
      .object({
        homePath: z.string().optional(),
        setupMode: z.string().optional(),
      })
      .loose()
      .optional(),
    environment: z
      .array(
        z.object({ name: z.string(), value: z.string().optional() }).loose()
      )
      .optional(),
  })
  .loose();

/**
 * Whether T3's entry of a Codex instance takes it off Life's home, which the server's `CODEX_HOME` gives every one that
 * names none: another `homePath` or `CODEX_HOME` of its own (Windows ignores a name's case), or managed setup, which
 * T3 runs in homes of its choosing. No entry names none.
 */
function isOffLifesCodexHome(stored: unknown) {
  if (stored === undefined) {
    return false;
  }
  const entry = CodexEntry.safeParse(stored).data;
  if (entry === undefined || entry.config?.setupMode === "managed") {
    return true;
  }
  const homePath = entry.config?.homePath?.trim() ?? "";
  return (
    (homePath !== "" && homePath !== memoryCodexHome) ||
    (entry.environment ?? []).some(
      (v) =>
        v.name.toUpperCase() === "CODEX_HOME" && v.value !== memoryCodexHome
    )
  );
}

/** What the catalog read needs of a T3 client (`T3Client.config`). */
export interface T3CatalogClient {
  rpc?: (tag: string, payload: unknown) => Promise<unknown>;
  config: () => Promise<unknown>;
}

/** A model's option descriptors, inline or from the config's shared profiles. */
const descriptorsOf = (
  m: z.infer<typeof Model>,
  profiles: Record<string, Descriptor[]> | undefined
): Descriptor[] =>
  m.capabilities?.optionDescriptors ??
  (m.capabilities?.optionProfileId === undefined
    ? []
    : (profiles?.[m.capabilities.optionProfileId] ?? []));

/** A missing or unread auth check cannot establish a need for sign-in. */
export const canOfferSignIn = (p: {
  auth: { status: string };
  enabled?: unknown;
  installed?: unknown;
  setup?: unknown;
}) =>
  p.auth.status === "unauthenticated" &&
  p.installed === true &&
  p.enabled === true &&
  typeof p.setup === "object" &&
  p.setup !== null &&
  "canAuthenticate" in p.setup &&
  p.setup.canAuthenticate === true;

/** Only the provider family leaves this snapshot. Custom labels, IDs and error text stay out of asks. */
let signIns: { at: number; providers: string[] } | undefined;

export function signedOutProvidersAt(now: number) {
  return signIns && signIns.at <= now && now - signIns.at < MIN
    ? signIns.providers
    : [];
}

function settingsRefusalOf(settings: T3Config["settings"]): string | undefined {
  if ((settings?.toolHooks ?? []).length === 0) {
    return "T3 runs without the send guard's tool hooks (it didn't take Life's settings)";
  }
  if (settings?.personalConfig === undefined || settings.personalConfig) {
    return "T3 loads his own provider setup (it didn't take Life's settings)";
  }
  if (
    READS_THREAD_PREFIXES.some(
      (prefix) => settings.hostedWebSearchOffThreads?.includes(prefix) !== true
    )
  ) {
    return "T3 leaves Codex's web search on read-only turns (it didn't take Life's settings)";
  }
  return undefined;
}

function missingHostHooksOf(
  p: T3CatalogInstance,
  settings: T3Config["settings"]
): string[] {
  const missing: string[] = [];
  if (p.hostHooks?.toolHooks !== true) {
    missing.push("the send guard's tool hooks");
  }
  if (p.hostHooks?.hostInstructions !== true) {
    missing.push("host instructions");
  }
  if (p.hostHooks?.personalConfigOff !== true) {
    missing.push("keeping his own provider setup out");
  }
  if (
    providerBySetupInstance(p.driver)?.requiresIsolatedHome === true &&
    isOffLifesCodexHome(settings?.providerInstances?.[p.instanceId])
  ) {
    missing.push(
      "Life's own Codex home (this account names a home of its own, or is set up as managed)"
    );
  }
  return missing;
}

/** Classified refusal for instance `instanceId` against T3's config, keeping raw detail separate from owner copy. */
export function classifyT3Refusal(
  config: T3Config,
  instanceId: string
):
  | {
      detail: string;
      isSignIn?: true;
      refusal: PrePromptRefusal;
    }
  | undefined {
  const p = config.providers.find((each) => each.instanceId === instanceId);
  const program = accountNameOf({ displayName: p?.displayName, instanceId });
  const settingsRefusal = settingsRefusalOf(config.settings);
  if (settingsRefusal !== undefined) {
    return {
      detail: settingsRefusal,
      refusal: { program, reason: "missing_host_hooks" },
    };
  }
  if (p === undefined) {
    return {
      detail: `T3 lists no instance ${instanceId}`,
      refusal: { program, reason: "account_unavailable" },
    };
  }
  // An installed provider can report both error and unauthenticated. Its raw message refers to
  // controls in another app and may include a private path. Keep both refusal paths actionable.
  if (canOfferSignIn(p)) {
    return {
      detail: `On your computer, open Life’s menu and choose AI accounts. Sign in to ${program}, then ask again.`,
      isSignIn: true,
      refusal: { program, reason: "signed_out" },
    };
  }
  if (p.auth.status === "unauthenticated") {
    return {
      detail: "it isn't signed in (unauthenticated)",
      refusal: { program, reason: "account_unavailable" },
    };
  }
  if (p.status !== "ready") {
    return {
      detail: `its status is ${p.status}${p.message === undefined ? "" : `: ${p.message}`}`,
      refusal: { program, reason: "account_unavailable" },
    };
  }
  if (p.auth.status !== "authenticated") {
    return {
      detail: "its sign-in could not be checked",
      refusal: { program, reason: "check_unavailable" },
    };
  }
  const missing = missingHostHooksOf(p, config.settings);
  return missing.length === 0
    ? undefined
    : {
        detail: `its ${p.driver} driver lacks ${missing.join(", ")}`,
        refusal: { program, reason: "missing_host_hooks" },
      };
}

/**
 * Why instance `instanceId` runs no agent of Life's, in T3's own words where it has them; undefined when it may. An
 * instance may when it is ready, signed in and running the send guard as tool hooks on every call with the agent's own
 * instructions per thread and none of the user's own hooks or plugins (`hostHooks`), on the settings Life wrote (T3
 * runs on its defaults when it rejects the file). A driver short of any runs no agent of Life's, whatever it is. Pure.
 */
export function t3RefusalOf(
  config: T3Config,
  instanceId: string
): string | { signIn: string } | undefined {
  const classified = classifyT3Refusal(config, instanceId);
  if (classified === undefined) {
    return undefined;
  }
  return classified.isSignIn === true
    ? { signIn: classified.detail }
    : classified.detail;
}

/** Only the primary subscription named in setup. T3 reports API keys and custom endpoints separately.
 * Check the same fresh snapshot as the model, including on resumed turns. Manual picks stay available. */
function setupRefusalOf(config: T3Config, id: string, picked: AgentDriverId) {
  const accounts = config.providers.filter(
    (p) =>
      p.driver === picked &&
      p.status === "ready" &&
      p.auth.status === "authenticated"
  );
  const account = accounts[0];
  const provider = providerBySetupInstance(picked);
  if (picked === "pi") {
    if (
      accounts.length !== 1 ||
      account?.instanceId !== id ||
      account.auth.endpoint !== undefined
    ) {
      return "Life needs OpenRouter ready in AI accounts. To choose an account and model yourself, open Settings › AI usage.";
    }
    return undefined;
  }
  const subscription =
    provider?.isSetupSubscription?.(account?.auth.type) === true;
  if (
    accounts.length !== 1 ||
    account?.instanceId !== id ||
    !subscription ||
    account.auth.endpoint !== undefined
  ) {
    const planLabel =
      provider?.subscriptionLabel ??
      provider?.accountLabel ??
      provider?.label ??
      picked;
    return `Life needs one signed-in ${planLabel} subscription in AI accounts. To choose an account and model yourself, open Settings › AI usage.`;
  }
  return undefined;
}

/** Why instance `instanceId` runs no agent of Life's now (`t3RefusalOf`), read fresh. */
export async function readT3Refusal(
  client: T3CatalogClient,
  instanceId: string
) {
  return t3RefusalOf(Config.parse(await client.config()), instanceId);
}

/** Classified refusal for instance `instanceId`, read fresh from T3's config. */
export async function readClassifiedT3Refusal(
  client: T3CatalogClient,
  instanceId: string
) {
  return classifyT3Refusal(Config.parse(await client.config()), instanceId);
}

/**
 * T3's instances an agent can run on now (`t3RefusalOf` refuses none of them), each model with its option
 * descriptors. Read fresh on each use: an instance T3 removed never lingers in a copy of Life's.
 */
export async function readT3Catalog(client: T3CatalogClient) {
  return catalogOf(Config.parse(await client.config())).filter(
    (p) => p.instanceId !== "plugin-chat"
  );
}

function catalogOf(config: T3Config) {
  return config.providers
    .filter((p) => t3RefusalOf(config, p.instanceId) === undefined)
    .map((p) => ({
      displayName: p.displayName,
      driver: p.driver,
      instanceId: p.instanceId,
      models: p.models.map((m) => ({
        isDefault: m.isDefault === true,
        name: m.name,
        options: descriptorsOf(m, config.modelCapabilityProfiles),
        slug: m.slug,
      })),
    }));
}
export type T3Catalog = Awaited<ReturnType<typeof readT3Catalog>>;

/** A refusal to run on a selection T3 does not offer now: its words are shown as the start's or turn's block. */
export class SelectionRefused extends Error {
  readonly refusal?: PrePromptRefusal;

  constructor(message: string, refusal?: PrePromptRefusal) {
    super(message);
    this.refusal = refusal;
  }
}

/** Why option `o` is not one model `m` takes; none when it is. */
function optionRefusalOf(
  o: SelectionOption,
  descriptors: readonly Descriptor[]
): string | undefined {
  const d = descriptors.find((x) => x.id === o.id);
  if (!d) {
    return `has no option ${o.id}`;
  }
  if (d.type === "boolean") {
    return typeof o.value === "boolean"
      ? undefined
      : `takes on or off for ${o.id}`;
  }
  return d.options !== undefined && d.options.some((v) => v.id === o.value)
    ? undefined
    : `has no ${o.id} ${String(o.value)}`;
}

function assertSetupProviderSelection(
  config: T3Config,
  instance: T3Catalog[number],
  s: {
    instanceId: string;
    setupProvider: AgentDriverId | "none";
    model?: string | null;
  }
): void {
  if (s.setupProvider === "none") {
    throw new SelectionRefused(
      "DeepSeek covers memory only. Choose an account in Settings › AI usage.",
      { reason: "memory_only" }
    );
  }
  if (s.instanceId !== s.setupProvider) {
    throw new SelectionRefused(
      `This session is on a different account. Check AI accounts or choose a model in Settings › AI usage.`,
      { reason: "account_mismatch" }
    );
  }
  const refusal = setupRefusalOf(config, s.instanceId, s.setupProvider);
  if (refusal !== undefined) {
    throw new SelectionRefused(refusal, { reason: "account_mismatch" });
  }
  if (
    (s.model === undefined || s.model === null) &&
    instance.models.filter((m) => m.isDefault).length !== 1
  ) {
    throw new SelectionRefused(
      "No single default model is available. Pick a model in Settings › AI usage.",
      {
        program: accountNameOf(instance),
        reason: "model_unavailable",
      }
    );
  }
}

function resolveCatalogModel(
  instance: T3Catalog[number],
  name: string,
  named: string | null
): T3Catalog[number]["models"][number] {
  const model =
    named === null
      ? (instance.models.find((m) => m.isDefault) ?? instance.models[0])
      : instance.models.find((m) => m.slug === named);
  if (model === undefined) {
    throw new SelectionRefused(
      named === null
        ? `${name} offers no model`
        : `${name} no longer offers ${named}: pick another model in Settings › AI usage`,
      {
        ...(named !== null ? { model: named } : {}),
        program: name,
        reason: "model_unavailable",
      }
    );
  }
  return model;
}

function assertSelectionOptions(
  name: string,
  model: T3Catalog[number]["models"][number],
  options: readonly SelectionOption[] | undefined
): void {
  for (const o of options ?? []) {
    const why = optionRefusalOf(o, model.options);
    if (why !== undefined) {
      throw new SelectionRefused(`${name} · ${model.name} ${why}`, {
        model: model.name,
        program: name,
        reason: "model_unavailable",
      });
    }
  }
}

/**
 * Selection `s` checked against T3's catalog now, its model the instance's default when it names none; refused
 * (`SelectionRefused`, the reason in words) when T3 lists no such ready instance, model or option. Never another
 * instance or model in its place.
 */
export async function requireT3Selection(
  client: T3CatalogClient,
  s: {
    instanceId: string;
    setupProvider?: AgentDriverId | "none";
    model?: string | null;
    options?: readonly SelectionOption[];
  },
  pluginChat = false,
  isolated = false
): Promise<ModelSelection> {
  if (
    (s.instanceId === "plugin-chat") !== pluginChat ||
    (pluginChat && s.model?.startsWith("plugin-chat/") !== true)
  )
    throw new SelectionRefused(
      "This model is only available in its own chat.",
      { reason: "model_unavailable" }
    );
  const config = Config.parse(await client.config());
  const instance = catalogOf(config).find((p) => p.instanceId === s.instanceId);
  if (!instance) {
    const classified = classifyT3Refusal(config, s.instanceId);
    if (classified?.isSignIn === true) {
      throw new SelectionRefused(classified.detail, classified.refusal);
    }
    throw new SelectionRefused(
      `${s.instanceId} can't run agents on T3 now (${classified?.detail ?? "it just left T3's list"}): pick another in Settings › AI usage`,
      classified?.refusal ?? {
        program: accountNameOf({ instanceId: s.instanceId }),
        reason: "account_unavailable",
      }
    );
  }
  if (s.setupProvider) {
    assertSetupProviderSelection(config, instance, {
      instanceId: s.instanceId,
      model: s.model,
      setupProvider: s.setupProvider,
    });
  }
  const name = accountNameOf(instance);
  const model = resolveCatalogModel(instance, name, s.model ?? null);
  assertSelectionOptions(name, model, s.options);
  if (
    isolated &&
    (pluginChat ||
      instance.driver !== "pi" ||
      model.slug !== s.model ||
      !model.slug.startsWith("openrouter/"))
  )
    throw new SelectionRefused(
      "Choose a supported OpenRouter model for Isolated work.",
      { reason: "isolated_unavailable" }
    );
  if (
    !isolated &&
    instance.driver === "pi" &&
    model.slug.startsWith("openrouter/")
  ) {
    const pause = await preparePiRoute(model.slug.slice("openrouter/".length));
    if (pause)
      throw new SelectionRefused(pause.name, {
        model: pause.name.slice(0, 200),
        reason:
          pause.pause === "retention" ? "model_paused" : "check_unavailable",
      });
  }
  return {
    instanceId: instance.instanceId,
    model: model.slug,
    ...(s.options && s.options.length > 0 ? { options: [...s.options] } : {}),
  };
}

/** Whether `d` is the model's reasoning control, as T3's catalog marks it (`role`; Life's T3 patch 0008 for Codex, Claude and Pi). */
const isReasoningOf = (d: Descriptor) =>
  d.type === "select" && d.role === "reasoning";

/** The catalog as the owner picks from it (`AgentChoices`): each instance's words, its models and their options. */
function piChoice(slug: string, models: readonly OpenRouterCatalogModel[]) {
  if (!slug.startsWith("openrouter/")) return {};
  const openRouterModel = slug.slice("openrouter/".length);
  const match = models.find((m) => m.id === openRouterModel);
  if (!match)
    return {
      openRouterModel,
      retention: "unknown" as const,
      isAccepted: false,
    };
  const {
    retention,
    isAccepted,
    tier,
    maker,
    inputPerM,
    outputPerM,
    priceMultiple,
  } = match;
  return {
    openRouterModel,
    retention,
    isAccepted,
    tier,
    maker,
    inputPerM,
    outputPerM,
    priceMultiple,
  };
}
export const agentChoicesOf = (
  catalog: T3Catalog,
  models: readonly OpenRouterCatalogModel[] = []
): AgentChoices => ({
  at: clock().toISOString(),
  instances: catalog
    .filter((p) => p.instanceId !== "plugin-chat")
    .map((p) => ({
      driver: p.driver,
      instanceId: p.instanceId,
      label: accountNameOf(p),
      models: p.models.map((m) => ({
        id: m.slug,
        ...(p.driver === "pi" ? piChoice(m.slug, models) : {}),
        ...(m.isDefault ? { isDefault: true } : {}),
        name: m.name,
        options: m.options.flatMap((d) =>
          d.type === "select" || d.type === "boolean"
            ? [
                {
                  id: d.id,
                  label: d.label,
                  ...(isReasoningOf(d)
                    ? { role: "reasoning" as const }
                    : d.role === "mode"
                      ? { role: d.role }
                      : {}),
                  type: d.type,
                  ...(d.type === "select"
                    ? {
                        values: (d.options ?? []).map((v) => ({
                          id: v.id,
                          isDefault: v.isDefault === true ? true : undefined,
                          label: v.label,
                        })),
                      }
                    : {}),
                },
              ]
            : []
        ),
      })),
    })),
});

const Window = AccountPlanUsage.shape.windows.element;
const SavedResets = z.object({
  availableCount: z.number().int().nonnegative(),
  nextCreditId: z.string().optional(),
  nextExpiresAt: z.iso.datetime({ offset: true }).optional(),
  options: z.array(z.unknown()).optional(),
});
const SavedReset = z.object({
  availableCount: z.number().int().nonnegative(),
  creditId: z.string(),
  description: z.string(),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
  label: z.string(),
});
const UsageLimits = z.object({
  checkedAt: z.iso.datetime({ offset: true }),
  needsUsageAccess: z.literal(true).optional().catch(undefined),
  resetCredits: SavedResets.optional().catch(undefined),
  unavailable: z
    .object({ reason: AccountPlanUsage.shape.unavailable })
    .optional()
    .catch(undefined),
  windows: z.array(z.unknown()),
});

/** A provider's own words are shown only while they can't hold an email. */
const isShowable = (...words: string[]) => !words.some((w) => w.includes("@"));

/**
 * Each signed-in account's plan usage from T3's config, by its own instance id, from named parts alone. A window or a
 * saved reset of a shape Life doesn't know is left out, as T3's own readers do. Pure.
 */
export const accountPlanUsagesOf = (
  providers: readonly T3CatalogInstance[]
): AccountPlanUsage[] =>
  providers.flatMap((p) => {
    const read = UsageLimits.safeParse(p.usageLimits);
    if (
      !read.success ||
      p.auth.status !== "authenticated" ||
      p.enabled === false
    ) {
      return [];
    }
    const { checkedAt, needsUsageAccess, resetCredits, unavailable, windows } =
      read.data;
    const options = resetCredits?.options?.flatMap((o) => {
      const reset = SavedReset.safeParse(o).data;
      if (!reset || !isShowable(reset.label, reset.description)) return [];
      const { availableCount: count, ...rest } = reset;
      return [{ ...rest, count }];
    });
    const label = accountNameOf(p);
    const usage = AccountPlanUsage.safeParse({
      checkedAt,
      driver: p.driver,
      instanceId: p.instanceId,
      label: isShowable(label) ? label : undefined,
      needsUsageAccess,
      savedResets: resetCredits && {
        count: resetCredits.availableCount,
        nextCreditId: resetCredits.nextCreditId,
        nextExpiresAt: resetCredits.nextExpiresAt,
        options: options && options.length > 0 ? options : undefined,
      },
      unavailable: unavailable?.reason,
      windows: windows.flatMap((w) => {
        const window = Window.safeParse(w).data;
        return window && isShowable(window.label, window.id) ? [window] : [];
      }),
    });
    return usage.success ? [usage.data] : [];
  });

/** `accountPlanUsagesOf` a config as T3 answers it. */
export const planUsagesOf = (config: unknown) =>
  accountPlanUsagesOf(Config.parse(config).providers);

/** Reads T3's catalog and keeps it as the owner's choices (`AGENT_CHOICES`), for his settings and agents' pages. */
export async function refreshAgentChoices(
  client: T3CatalogClient,
  path = AGENT_CHOICES
) {
  signIns = undefined;
  const config = Config.parse(await client.config());
  config.providers = config.providers.filter(
    (p) => p.instanceId !== "plugin-chat"
  );
  const providers = config.providers
    .filter(canOfferSignIn)
    .map(({ driver }) => {
      const provider = providerBySetupInstance(driver);
      return provider !== undefined
        ? (provider.programLabel ?? provider.label)
        : "another provider";
    });
  signIns = { at: realTime(), providers: [...new Set(providers)] };
  const instances = catalogOf(config);
  const cfg = settings().openrouter;
  const models = instances.some((p) => p.driver === "pi")
    ? openRouterCatalogList(
        await readOpenRouterCatalog(),
        cfg?.model,
        cfg?.mayKeepCopy,
        cfg?.speed
      )
    : [];
  const choices = agentChoicesOf(instances, models);
  choices.planUsages = accountPlanUsagesOf(config.providers);
  const reservePercent = settings().subscriptionReservePercent ?? 75;
  const usage = await readT3Usage(client, { reservePercent });
  if (usage) {
    choices.reservePercent = reservePercent;
    choices.accounts = usage.accounts;
    choices.backup = usage.backup;
  }
  writeJson(path, choices);
  return choices;
}
