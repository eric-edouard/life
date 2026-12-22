import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_STATE_DIR } from "../../core/paths";
import { voiceRun } from "./voice";

const folder = join(LIFE_STATE_DIR, "host-update");
const version = process.env.LIFE_VERSION;

afterEach(() => {
  rmSync(folder, { force: true, recursive: true });
  if (version === undefined) {
    delete process.env.LIFE_VERSION;
  } else {
    process.env.LIFE_VERSION = version;
  }
});

test("launchd's own start of the voice server opens no database before an update may convert data", async () => {
  process.env.LIFE_VERSION = "0.15.0";
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "transaction.json"),
    JSON.stringify({
      id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      phase: "preflight",
      recoveryProtocol: 2,
      shape: "a",
      target: "0.15.0",
      targetShape: "b",
    })
  );
  expect(await voiceRun("server")).toEqual({
    reason: "an update is starting",
    state: "refused",
  });
});
