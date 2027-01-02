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

  test("standing reserved roles outlive last assignment and bypass spending stop, while peers retains both guards and main omits fixedPower", () => {
    for (const role of ["reminders", "host_update", "plugin_chat"] as const) {
      expect(OUTLIVES_LAST_ASSIGNMENT_ROLES).toContain(role);
      expect(AGENT_ROLE_POLICIES[role].outlivesLastAssignment).toBe(true);
      expect(AGENT_ROLE_POLICIES[role].bypassSpendingStop).toBe(true);
      expect(AGENT_ROLE_POLICIES[role].isSteerable).toBe(false);
      expect(AGENT_ROLE_POLICIES[role].fixedPower).toBe("reads");
      expect(supportsIsolatedRole(role)).toBe(false);
    }

    expect(OUTLIVES_LAST_ASSIGNMENT_ROLES).not.toContain("peers");
    expect(AGENT_ROLE_POLICIES.peers.outlivesLastAssignment).toBe(false);
    expect(AGENT_ROLE_POLICIES.peers.bypassSpendingStop).toBe(false);
    expect(AGENT_ROLE_POLICIES.peers.isSteerable).toBe(false);
    expect(AGENT_ROLE_POLICIES.peers.fixedPower).toBe("reads");
    expect(supportsIsolatedRole("peers")).toBe(false);

    expect(OUTLIVES_LAST_ASSIGNMENT_ROLES).not.toContain("main");
    expect(AGENT_ROLE_POLICIES.main.outlivesLastAssignment).toBe(false);
    expect(AGENT_ROLE_POLICIES.main.bypassSpendingStop).toBe(false);
    expect(AGENT_ROLE_POLICIES.main.isSteerable).toBe(true);
    expect(AGENT_ROLE_POLICIES.main.fixedPower).toBeUndefined();
    expect(supportsIsolatedRole("main")).toBe(true);
    expect(supportsIsolatedRole(null)).toBe(true);
  });
});
