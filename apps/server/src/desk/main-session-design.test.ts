import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "../core/paths";
import { setSettings } from "../core/settings";
import { designCatalogAt } from "../host/design-catalog";
import { askedOf, setup } from "./test-desk";

const COMMAND = /run the Life helper directly: (.+?) list;/;

test("Ask Life's own words can change the live design without a connector write", async () => {
  const t = setup();
  t.desk.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
  const { answer } = await askedOf(
    t,
    "Make the answer body font larger.",
    (ref) => {
      const rules = t.fake.said[0]?.rules ?? "";
      expect(rules).toContain("design");
      expect(rules).toContain("set <name> <value>");
      const command = rules.match(COMMAND)?.[1];
      expect(command).toBeDefined();
      const result = Bun.spawnSync(
        ["sh", "-c", `${command} set answer.body.size 25`],
        {
          env: {
            ...process.env,
            LIFE_OWNER_DATA_DIR: OWNER_DATA_DIR,
            NODE_ENV: "development",
          },
        }
      );
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      t.fake.hear(ref, { kind: "words", text: "The answer text is larger." });
    }
  );
  expect(answer).toMatchObject({
    kind: "reply",
    text: "The answer text is larger.",
  });
  expect(designCatalogAt().read().basics["answer.body.size"]).toBe("25");
  rmSync(join(LIFE_STATE_DIR, "design-history.jsonl"), { force: true });
});
