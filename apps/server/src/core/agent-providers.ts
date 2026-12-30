// Pure table of T3's built-in agent provider drivers, their engine id, owner-facing name, and retired alias.
// No disk or network: shared across core, wire, reads, reporting, and runtimes.

export const AGENT_DRIVER_IDS = ["codex", "claudeAgent", "pi"] as const;
export type AgentDriverId = (typeof AGENT_DRIVER_IDS)[number];

export const AGENT_PROVIDER_NAMES = ["Codex", "Claude", "OpenRouter"] as const;
export type AgentProviderName = (typeof AGENT_PROVIDER_NAMES)[number];

export const UNKNOWN_PROVIDER_NAME = "AI provider";
export const USAGE_LIMIT_PROVIDERS = [
  ...AGENT_PROVIDER_NAMES,
  UNKNOWN_PROVIDER_NAME,
] as const;
export type UsageLimitProvider = (typeof USAGE_LIMIT_PROVIDERS)[number];

export interface AgentProviderSpec {
  /** Earlier Life/T3 name that resolves to this driver (e.g. `claude` -> `claudeAgent`). */
  readonly alias?: string;
  /** T3's driver id. */
  readonly driver: AgentDriverId;
  /** Life's engine id for this provider. */
  readonly engine: "codex" | "claude" | "openrouter";
  /** Owner-facing name for this provider family. */
  readonly name: AgentProviderName;
}

export const AGENT_PROVIDERS: readonly AgentProviderSpec[] = [
  { driver: "codex", engine: "codex", name: "Codex" },
  {
    alias: "claude",
    driver: "claudeAgent",
    engine: "claude",
    name: "Claude",
  },
  { driver: "pi", engine: "openrouter", name: "OpenRouter" },
] as const;

/** The table row matching an exact T3 driver id; undefined for any other (including aliases). */
export function agentProviderByDriver(
  driver: string | undefined
): AgentProviderSpec | undefined {
  if (driver === undefined) {
    return undefined;
  }
  return AGENT_PROVIDERS.find((p) => p.driver === driver);
}

/** The table row matching a T3 driver id or known alias (`claude` -> `claudeAgent`); undefined for any other. */
export function agentProviderByDriverOrAlias(
  driverOrAlias: string | undefined
): AgentProviderSpec | undefined {
  if (driverOrAlias === undefined) {
    return undefined;
  }
  return AGENT_PROVIDERS.find(
    (p) => p.driver === driverOrAlias || p.alias === driverOrAlias
  );
}

/** Owner-facing provider name for an exact T3 driver id, falling back to `"AI provider"`. */
export function providerNameOfDriver(
  driver: string | undefined
): UsageLimitProvider {
  return agentProviderByDriver(driver)?.name ?? UNKNOWN_PROVIDER_NAME;
}

/** T3 driver id for an owner-facing provider name, if known. */
export function driverOfProviderName(
  name: string | undefined
): AgentDriverId | undefined {
  if (name === undefined) {
    return undefined;
  }
  return AGENT_PROVIDERS.find((p) => p.name === name)?.driver;
}

/** True when `value` is a built-in T3 driver id (`codex`, `claudeAgent`, `pi`). */
export function isAgentDriverId(value: string): value is AgentDriverId {
  return AGENT_PROVIDERS.some((p) => p.driver === value);
}
