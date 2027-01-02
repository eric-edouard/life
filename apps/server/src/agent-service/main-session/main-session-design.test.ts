import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { agentInRole } from "../../agent-service-reads/agent-service-read";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
} from "../../core/paths";
import { setSettings } from "../../core/settings";
import { designCatalogAt } from "../../host/design/design-catalog-store";
import { readMainBrief } from "../assignments/agent-packet";
import {
  askedOf,
  callAgentToolOf,
  setup,
} from "../test-support/test-agent-service";

const CommandSpec = z.object({
  argv: z.array(z.string()),
  env: z.record(z.string(), z.string()),
});
const CatalogValues = z.record(z.string(), z.object({ value: z.string() }));

const COMMAND = /\(not shell syntax\): (.+?); on Test's words/;

test("Ask Life reads the catalog with the helper and changes it only on his words", async () => {
  const t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  const store = designCatalogAt();
  const before = store.read();
  const words = "Make the answer body font larger.";
  try {
    await askedOf(t, words, async (ref) => {
      const rules = t.fake.said[0]?.rules ?? "";
      const command = CommandSpec.parse(
        JSON.parse(COMMAND.exec(rules)?.[1] ?? "")
      );
      expect(command.env.BUN_BE_BUN).toBe("");
      const result = Bun.spawnSync(command.argv, {
        env: {
          ...process.env,
          BUN_BE_BUN: "1",
          ...command.env,
          LIFE_OWNER_DATA_DIR: OWNER_DATA_DIR,
          NODE_ENV: "development",
        },
      });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      expect(
        CatalogValues.parse(JSON.parse(result.stdout.toString()))[
          "answer.body.size"
        ]?.value
      ).toBe(before.basics["answer.body.size"]);
      const id = agentInRole(t.agentService.db, "main")?.id ?? "";
      const set = { kind: "set", name: "answer.body.size", value: "25" };
      const call = (change: unknown, said: string) =>
        callAgentToolOf(t, id, "change_design", { change, said });
      expect(await call(set, words)).toContain("25");
      expect(store.read().basics["answer.body.size"]).toBe("25");
      expect(await call({ kind: "undo" }, "Undo that change")).toContain(
        before.basics["answer.body.size"] ?? ""
      );
      expect(store.read().basics).toEqual(before.basics);
      t.fake.hear(ref, { kind: "words", text: "Done." });
    });
  } finally {
    rmSync(join(LIFE_STATE_DIR, "design-history.jsonl"), { force: true });
  }
});

test("the installed helper reads the catalog under BUN_BE_BUN", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-design-helper-"));
  try {
    const helper = join(
      dir,
      process.platform === "win32" ? "life.exe" : "life"
    );
    const built = Bun.spawnSync(
      [
        process.execPath,
        "build",
        "--compile",
        "--minify",
        join(LIFE_CODE_DIR, "apps/server/src/agent-service/life-entry.ts"),
        "--outfile",
        helper,
      ],
      { env: { ...process.env, NODE_ENV: "development" } }
    );
    expect(built.exitCode, built.stderr.toString()).toBe(0);
    const command = CommandSpec.parse(
      JSON.parse(COMMAND.exec(readMainBrief())?.[1] ?? "")
    );
    const result = Bun.spawnSync([helper, ...command.argv.slice(-2)], {
      env: {
        ...process.env,
        BUN_BE_BUN: "1",
        ...command.env,
        LIFE_STATE_DIR: dir,
        NODE_ENV: "development",
      },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(
      CatalogValues.parse(JSON.parse(result.stdout.toString()))[
        "answer.body.size"
      ]?.value
    ).toBe("17");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
