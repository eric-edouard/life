import { describe, expect, test as it } from "bun:test";
import { ROOT, readCode } from "./gate-source.test";

const hasSqlLimit = (code: string): boolean =>
  code.toLowerCase().includes("limit ?");

describe("bounded scale reads", () => {
  it("capture-bounded-ingest: instagram held reads and screen byte cap", () => {
    expect(
      hasSqlLimit(readCode(`${ROOT}sources/instagram/instagram-export-copy.ts`))
    ).toBe(true);
    expect(readCode(`${ROOT}sources/screen/screen-copy.ts`)).toContain(
      "SCREEN_FILE_MAX_BYTES"
    );
  });

  it("desk-spend-thread-reads-bounded: desk SQL paginates turns and thread entries", () => {
    expect(hasSqlLimit(readCode(`${ROOT}desk-reads/desk-turn-reads.ts`))).toBe(
      true
    );
    expect(hasSqlLimit(readCode(`${ROOT}desk-reads/thread-reads.ts`))).toBe(
      true
    );
  });

  it("connector-budgets-and-no-cast: finite MCP budgets, no infinity hatch", () => {
    const connector = readCode(`${ROOT}host/http/mcp-tool.ts`);
    expect(connector).not.toContain("Number.POSITIVE_INFINITY");
    for (const token of [
      "READ_BUDGET",
      "HIS_READ_BUDGET",
      "PAGE_DEFAULT_LIMIT",
      "toolCallBudget",
    ] as const) {
      expect(connector).toContain(token);
    }
  });
});
