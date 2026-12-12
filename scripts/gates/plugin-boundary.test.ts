import { describe, expect, it } from "bun:test";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { readCode, TEST_FILE } from "./gate-source.test";

// The plugin and Life's runtimes share the door's contract (`apps/claude-plugin/agent-tool-wire.ts`) and nothing else
// (`connector.modularity.door-wire`): no server file imports the plugin's hooks, the plugin imports nothing of the server,
// and the desk builds a door URL only with `doorUrlsOf`.

const HOOKS_IMPORT = /from\s+"[^"]*claude-plugin\/hooks\//u;
const SERVER_IMPORT =
  /from\s+"[^"]*(?:apps\/server\/|@life\/server|\.\.\/server\/)/u;
const URL_BY_HAND = /\.replace\(\s*"\/mcp\/"/u;

/** What breaks the boundary in `code`, a file of `side`. */
const breachesOf = (code: string, side: "plugin" | "server"): string[] => {
  const checks: [boolean, string][] =
    side === "server"
      ? [
          [HOOKS_IMPORT.test(code), "imports the plugin's hooks"],
          [URL_BY_HAND.test(code), "builds a door URL by hand"],
        ]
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
  it("plugin-boundary: the server and the plugin share only the door's wire", () => {
    expect([
      ...foundIn(["apps/server/src"], "server"),
      ...foundIn(["apps/claude-plugin"], "plugin"),
    ]).toStrictEqual([]);
    // Rejecting fixtures: a server file importing a hook; a door URL by hand; the plugin importing the server.
    expect(
      breachesOf(
        'import { callRegisteredAgentTool } from "../../claude-plugin/hooks/door";',
        "server"
      )
    ).toStrictEqual(["imports the plugin's hooks"]);
    expect(
      breachesOf('const u = door.url.replace("/mcp/", "/reads/");', "server")
    ).toStrictEqual(["builds a door URL by hand"]);
    expect(
      breachesOf('import { x } from "../../server/src/core/paths";', "plugin")
    ).toStrictEqual(["imports the server"]);
    expect(
      breachesOf('import { x } from "../apps/server/src/core/paths";', "plugin")
    ).toStrictEqual(["imports the server"]);
  });
});
