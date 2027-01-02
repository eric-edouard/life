import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { nodesOf, TEST_FILE, textOf } from "./gate-source.test";

const ENDPOINT =
  /\/(?:v\d+\/)?(?:chat\/completions|responses)(?:[/?#]|$)|\/v\d+\/messages(?:[/?#]|$)/u;

const code = async (): Promise<(readonly [string, string])[]> =>
  await Promise.all(
    repoFiles(LIFE_CODE_DIR, ["apps/server/src"], [".ts"])
      .filter((file) => !TEST_FILE.test(file))
      .map(async (file): Promise<readonly [string, string]> => [
        file,
        await Bun.file(join(LIFE_CODE_DIR, file)).text(),
      ])
  );

/** An import of the embedded T3's own files from outside `runtimes/`, whatever its form; a path named in words is none. */
const T3_IMPORT = /^(?:\.{1,2}|@life\/server)\/.*\bruntimes\/t3(?:\/|$)/u;
/** Who starts T3, routes its port and reads its sign-ins. Everyone else takes a `Runtime` (`runtimes/contract.ts`). */
const T3_ENTRIES = [
  "apps/server/src/agent-service/agent-service.ts",
  "apps/server/src/agent-service/agent-tool-port.ts",
  "apps/server/src/agent-service/main-session/main-session-health.ts",
  "apps/server/src/agent-service/t3-turn-admission.ts",
  // Replays a past turn on a sealed copy with the settings and prompt T3 gives a live one.
  "scripts/evals/replay-turns.ts",
];
const T3_FOLDER = "runtimes/t3";
// Named, so this file's made-up imports are none for the gates that read imports as text.
const AGENT_SERVICE = "agent-service";
const importsT3 = (file: string, text: string): boolean =>
  text.includes(T3_FOLDER) &&
  nodesOf(text, file).some((node) => T3_IMPORT.test(textOf(node) ?? ""));

describe("model and runtime boundaries", () => {
  it("t3-behind-runtimes: only runtimes/ and the named entry files import the embedded T3's files", async (): Promise<void> => {
    const files = repoFiles(
      LIFE_CODE_DIR,
      ["apps", "packages", "scripts"],
      [".ts", ".tsx"]
    ).filter(
      (file) =>
        !(
          TEST_FILE.test(file) ||
          file.startsWith("apps/server/src/agent-service/runtimes/")
        )
    );
    const importers = await Promise.all(
      files.map(async (file) =>
        importsT3(file, await Bun.file(join(LIFE_CODE_DIR, file)).text())
          ? [file]
          : []
      )
    );
    expect(importers.flat().toSorted()).toStrictEqual(T3_ENTRIES);
  });

  for (const source of [
    `import { x } from "../${T3_FOLDER}/t3-client";`,
    `import type { X } from "../${AGENT_SERVICE}/${T3_FOLDER}/t3-wire";`,
    `export { x } from "./${T3_FOLDER}/t3-runtime";`,
    `const x = await import("../${T3_FOLDER}/t3-server");`,
    `const x = require("@life/server/src/agent-service/${T3_FOLDER}/t3-server");`,
  ]) {
    it(`t3-behind-runtimes finds a made-up ${source}`, () => {
      expect(importsT3("made-up.ts", source)).toBe(true);
    });
  }

  it("t3-behind-runtimes lets a path named in words pass", () => {
    expect(
      importsT3(
        "made-up.ts",
        'const entry = "agent-service/runtimes/t3/t3-server";'
      )
    ).toBe(false);
  });

  it("models-http-provider-only: model HTTP endpoints belong only to model providers", async (): Promise<void> => {
    const offenders = (await code())
      .filter(
        ([file, text]) =>
          !file.startsWith("apps/server/src/models/providers/") &&
          nodesOf(text, file).some((node) => {
            const value = textOf(node);
            return value !== undefined && ENDPOINT.test(value);
          })
      )
      .map(([file]) => file);
    expect(offenders).toStrictEqual([]);
  });
});
