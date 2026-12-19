import { describe, expect, it } from "bun:test";

const DESIGN_TYPES =
  /"design types":\s*\[[\s\S]*?"check",[\s\S]*?"-p",\s*"apps\/design"/u;

describe("workspace TypeScript coverage", (): void => {
  it("workspace-design-typecheck: check covers design through its JSX config", async (): Promise<void> => {
    const config = await Bun.file("apps/design/tsconfig.json").json();
    expect(config.extends).toBe("../../tsconfig.json");
    expect(config.compilerOptions.jsx).toBe("react-jsx");
    expect(config.include).toContain("src");
    expect(config.include).toContain("vite.config.ts");
    expect(await Bun.file("scripts/gates/check-commands.ts").text()).toMatch(
      DESIGN_TYPES
    );
  });
});
