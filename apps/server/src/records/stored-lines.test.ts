import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { z } from "zod";
import { HISTORICAL_STORED_LINES } from "../test-data/stored-record-fixtures";
import { ROWS } from "../test-data/stored-record-schemas";

// Follow the actual input schemas by identity, including fields inside unions and wrappers.
const uncoveredOf = (entries: [string, unknown][]): string[] => {
  const covered = new Set<z.core.$ZodType>();
  for (const { schema } of ROWS) {
    z.toJSONSchema(schema, {
      io: "input",
      override: ({ zodSchema }: { zodSchema: z.core.$ZodType }) => {
        covered.add(zodSchema);
      },
      unrepresentable: "any",
    });
  }
  return entries
    .filter(([, value]) => value instanceof z.ZodType && !covered.has(value))
    .map(([name]) => name)
    .sort((a, b) => a.localeCompare(b));
};

describe("stored lines", () => {
  test("every stored root retains its literal pre-B-BASE line and rejects its malformed counterpart", () => {
    expect(
      [...new Set<string>(HISTORICAL_STORED_LINES.map((f) => f.name))].sort()
    ).toEqual(ROWS.map((r) => r.name).sort());
    for (const fixture of HISTORICAL_STORED_LINES) {
      const stored = ROWS.find((r) => r.name === fixture.name);
      expect(stored).toBeDefined();
      if (!stored) {
        throw new Error(fixture.name);
      }
      expect([
        fixture.name,
        stored.schema.safeParse(JSON.parse(fixture.line)).success,
      ]).toEqual([fixture.name, true]);
      expect([
        fixture.name,
        stored.schema.safeParse(JSON.parse(fixture.reject)).success,
      ]).toEqual([fixture.name, false]);
    }
  });

  for (const r of ROWS) {
    test(`${r.name} accepts its line and refuses it with a required field broken`, () => {
      expect(r.schema.safeParse(r.valid).success).toBe(true);
      expect(r.schema.safeParse(r.invalid).success).toBe(false);
    });
  }
});

describe("stored schema coverage", () => {
  test("only non-record validators fall outside the stored schemas", async () => {
    const files = readdirSync(import.meta.dir).filter(
      (file) => file.endsWith(".ts") && !file.endsWith(".test.ts")
    );
    const modules = await Promise.all(files.map((file) => import(`./${file}`)));
    const schemas = modules.flatMap((module) => Object.entries(module));
    expect(uncoveredOf(schemas)).toStrictEqual([
      "AgentChange", // Agent service store command
      "AgentWait", // Agent service store state
      "MatterControl", // Control input
      "MatterControlAxis", // Projected matter state
      "MatterLifecycle", // Projected matter state
      "MatterMode", // Matter presentation
      "NamedVoice", // Voice guesses are stored as unknown values
      "QuietLine", // Agent output
      "WaitFilter", // Part of AgentWait
      "WritableCorrection", // Writer validation
    ]);
    // The separate persistence inventory checks these six outside records/.
    const byName = new Map(schemas);
    expect(
      ROWS.filter((r) => byName.get(r.name) !== r.schema)
        .map((r) => r.name)
        .sort((a, b) => a.localeCompare(b))
    ).toStrictEqual([
      "ComplaintRow",
      "DecisionLine",
      "Intent",
      "OwnerInstruction",
      "StyleWant",
      "WakePointer",
    ]);
  });

  test("an independent export needs a row even if its shape matches a covered schema", () => {
    const schema = ROWS[0]?.schema.clone();
    expect(uncoveredOf([["NewRoot", schema]])).toStrictEqual(["NewRoot"]);
  });
});
