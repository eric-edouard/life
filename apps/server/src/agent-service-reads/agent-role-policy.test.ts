import { describe, expect, test } from "bun:test";

import { AgentRole } from "../core/agent-role";
import {
  AGENT_ROLE_POLICIES,
  OUTLIVES_LAST_ASSIGNMENT_ROLES,
  rolePolicyOf,
  supportsIsolatedRole,
} from "./agent-role-policy";

describe("agent-role-policy", () => {
  test("covers every AgentRole with consistent reserved-role invariants", () => {
    for (const role of AgentRole.options) {
      const policy = rolePolicyOf(role);
      expect(policy).toBeDefined();
      expect(policy).toBe(AGENT_ROLE_POLICIES[role]);
    }
    expect(rolePolicyOf(null)).toBeUndefined();
    expect(rolePolicyOf(undefined)).toBeUndefined();
  });

  test("reserved non-main roles outlive their last assignment, bypass spending stop, and are non-steerable", () => {
    for (const role of [
      "reminders",
      "peers",
      "host_update",
      "plugin_chat",
    ] as const) {
      expect(OUTLIVES_LAST_ASSIGNMENT_ROLES).toContain(role);
      expect(AGENT_ROLE_POLICIES[role].bypassSpendingStop).toBe(true);
      expect(AGENT_ROLE_POLICIES[role].isSteerable).toBe(false);
      expect(AGENT_ROLE_POLICIES[role].fixedPower).toBe("reads");
      expect(supportsIsolatedRole(role)).toBe(false);
    }
    expect(OUTLIVES_LAST_ASSIGNMENT_ROLES).not.toContain("main");
    expect(AGENT_ROLE_POLICIES.main.isSteerable).toBe(true);
    expect(AGENT_ROLE_POLICIES.main.fixedPower).toBe("full");
    expect(supportsIsolatedRole("main")).toBe(true);
    expect(supportsIsolatedRole(null)).toBe(true);
  });
});
