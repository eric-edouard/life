import { describe, expect, it, spyOn } from "bun:test";
import { join } from "node:path";

import { z } from "zod";

import { LIFE_CODE_DIR } from "../../core/paths";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { insertAgent } from "../store/agent-session-writes";
import { agentToolRpcOf, setup } from "../test-support/test-agent-service";

const plan: string = await Bun.file(
  join(LIFE_CODE_DIR, "plan/2026-12-12-life-naming.md")
).text();
const changes: string =
  plan.split("## A. Every tool")[1]?.split("### Keep these names")[0] ?? "";
const toolRow = /^\| `(?<name>\w+)` +\| `\w+` +\|/gmu;
const retired: string[] = Array.from(
  changes.matchAll(toolRow),
  ([, name]) => name ?? ""
);
const expectedCount = 35;
const invalidParams = -32_602;

describe("retired tool dispatch", (): void => {
  it("refuses every retired name before connector validation or execution", async (): Promise<void> => {
    expect(new Set(retired).size).toBe(expectedCount);
    const bearer: string = await token();
    await Promise.all(
      retired.map(async (name: string): Promise<void> => {
        const res = await rpc(bearer, "tools/call", {
          arguments: {},
          name,
        });
        const parsed = z.object({ error: z.unknown() }).parse(res.json);
        expect(parsed.error).toMatchObject({
          code: invalidParams,
          message: expect.stringContaining(`Tool ${name} not found`) as unknown,
        });
      })
    );
  });

  for (const role of ["main", undefined] as const) {
    it(`refuses retired names on both ${role ?? "worker"} endpoints`, async (): Promise<void> => {
      const { agentService } = setup();
      const { id } = insertAgent(agentService.db, {
        brief: "Synthetic role",
        role,
        runtime: "fake",
      });
      // The reads door is served on his own Life only.
      const frozen = spyOn(
        await import("../../core/platform"),
        "isOwnLife"
      ).mockReturnValue(true);
      try {
        await Promise.all(
          retired.flatMap((name: string) =>
            (["mcp", "reads"] as const).map(async (path): Promise<void> => {
              const reply: string = await agentToolRpcOf(
                agentService,
                path,
                id,
                {
                  method: "tools/call",
                  params: { arguments: {}, name },
                }
              );
              expect(reply).toContain(`Tool ${name} not found`);
            })
          )
        );
      } finally {
        frozen.mockRestore();
        agentService.db.close();
      }
    });
  }
});
