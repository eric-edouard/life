import { describe, expect, it } from "bun:test";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { readCode, TEST_FILE } from "./gate-source.test";

// The plugin imports nothing of the server (`connector.modularity.door-wire`), and the agent service builds an agent tool
// server URL only with `agentToolUrlsOf`.

const SERVER_IMPORT =
  /from\s+"[^"]*(?:apps\/server\/|@life\/server|\.\.\/server\/)/u;
const URL_BY_HAND = /\.replace\(\s*"\/mcp\/"/u;

/** What breaks the boundary in `code`, a file of `side`. */
const breachesOf = (code: string, side: "plugin" | "server"): string[] => {
  const checks: [boolean, string][] =
    side === "server"
      ? [[URL_BY_HAND.test(code), "builds an agent tool server URL by hand"]]
      : [[SERVER_IMPORT.test(code), "imports the server"]];
  return checks.filter(([hit]) => hit).map(([, breach]) => breach);
};

/** Each non-test file under `dirs` and what it breaks as a file of `side`. */
const foundIn = (
  dirs: readonly string[],
  side: "plugin" | "server"
): string[] =>
  repoFiles(LIFE_CODE_DIR, [...dirs], [".ts"])
    .filter((f) => !TEST_FILE.test(f))
    .flatMap((f) => breachesOf(readCode(f), side).map((b) => `${f}: ${b}`));

describe("the plugin's boundary", () => {
  it("plugin-boundary: the plugin imports nothing of the server", () => {
    expect([
      ...foundIn(["apps/server/src"], "server"),
      ...foundIn(["apps/claude-plugin"], "plugin"),
    ]).toStrictEqual([]);
    // Rejecting fixtures: an agent tool server URL by hand; the plugin importing the server.
    expect(
      breachesOf('const u = door.url.replace("/mcp/", "/reads/");', "server")
    ).toStrictEqual(["builds an agent tool server URL by hand"]);
    expect(
      breachesOf('import { x } from "../../server/src/core/paths";', "plugin")
    ).toStrictEqual(["imports the server"]);
    expect(
      breachesOf('import { x } from "../apps/server/src/core/paths";', "plugin")
    ).toStrictEqual(["imports the server"]);
  });
});
