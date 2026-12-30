import { expect, test } from "bun:test";

import {
  AGENT_DRIVER_IDS,
  AGENT_PROVIDERS,
  agentProviderByDriver,
  agentProviderByDriverOrAlias,
  driverOfProviderName,
  isAgentDriverId,
  providerNameOfDriver,
  UNKNOWN_PROVIDER_NAME,
} from "./agent-providers";

test("every built-in driver maps to its shown name and back", () => {
  for (const spec of AGENT_PROVIDERS) {
    expect(agentProviderByDriver(spec.driver)).toBe(spec);
    expect(providerNameOfDriver(spec.driver)).toBe(spec.name);
    expect(driverOfProviderName(spec.name)).toBe(spec.driver);
    expect(isAgentDriverId(spec.driver)).toBe(true);
    expect(AGENT_DRIVER_IDS).toContain(spec.driver);
  }
  const claude = agentProviderByDriver("claudeAgent");
  expect(claude?.alias).toBe("claude");
  expect(agentProviderByDriver("claude")).toBeUndefined();
  expect(agentProviderByDriverOrAlias("claude")).toBe(claude);
  expect(isAgentDriverId("claude")).toBe(false);
});

test("unknown drivers fall back to AI provider and have no driver mapping", () => {
  expect(UNKNOWN_PROVIDER_NAME).toBe("AI provider");
  for (const unknown of [undefined, "", "custom", "claude", "ollama"]) {
    expect(providerNameOfDriver(unknown)).toBe("AI provider");
    expect(driverOfProviderName(unknown)).toBeUndefined();
  }
  expect(driverOfProviderName("AI provider")).toBeUndefined();
  expect(isAgentDriverId("custom")).toBe(false);
});
