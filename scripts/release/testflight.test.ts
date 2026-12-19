import { describe, expect, test as it } from "bun:test";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";

const executable = 0o700;
const stub = async (cwd: string, name: string, code: string): Promise<void> => {
  const file = join(cwd, name);
  await writeFile(file, `#!/bin/sh\nset -eu\n${code}\n`);
  await chmod(file, executable);
};

const fakeAsc = `
case "$1 $2" in
  'apps list'|'testflight groups') echo '{"data":[{"id":"fixture","attributes":{"name":"Example"}}]}' ;;
  'xcode archive')
    echo archive >> "$HOME/events"
    while [ "$1" != --archive-path ]; do shift; done
    mkdir -p "$2/dSYMs/Life.dSYM"
    ;;
  'xcode export')
    echo export >> "$HOME/events"
    while [ "$1" != --ipa-path ]; do shift; done
    touch "$2"
    ;;
  'publish testflight')
    while [ "$1" != --ipa ]; do shift; done
    test -f "$2"
    test -f "$HOME/Library/Application Support/Life/voice/dsyms/12345678-1234-1234-1234-123456789ABC/build.json"
    echo publish >> "$HOME/events"
    ;;
  *) exit 1 ;;
esac`;
const simulate = async (
  mode: "complete" | "empty" | "partial" | "error"
): Promise<{ code: number; stderr: string; events: string[] }> => {
  using ws = testWorkspace();
  const home = ws.path;
  await stub(home, "bun", "exit 0");
  await stub(home, "asc", fakeAsc);
  await stub(
    home,
    "dwarfdump",
    `
case "$2" in
  */Life.app/Life) echo "UUID: 12345678-1234-1234-1234-123456789ABC (arm64) $2"; exit 0 ;;
esac
case "$MODE" in
  empty) exit 0 ;;
  partial) echo "UUID: 00000000-1234-1234-1234-123456789ABC (arm64) $2/Contents/Resources/DWARF/Widget" ;;
  *) echo "UUID: 12345678-1234-1234-1234-123456789ABC (arm64) $2/Contents/Resources/DWARF/Life" ;;
esac
if [ "$MODE" = error ]; then exit 1; fi`
  );
  const env = Object.fromEntries([
    ["MODE", mode],
    ["HOME", home],
    ["PATH", `${home}:/usr/bin:/bin`],
    ["HEAVY_HELD", "1"],
  ]);
  const result = execSyncResult(
    [process.execPath, join(import.meta.dir, "testflight.ts")],
    { env }
  );
  return {
    code: result.code,
    stderr: result.stderr,
    events: (await readFile(join(home, "events"), "utf8")).trim().split("\n"),
  };
};
describe("private TestFlight symbols", () => {
  it("retains symbols before an IPA can reach testers", async () => {
    const result = await simulate("complete");
    expect(result.code, result.stderr).toBe(0);
    expect(result.events).toStrictEqual(["archive", "export", "publish"]);
  });
  it("does not export or upload a build without symbols", async () => {
    const result = await simulate("empty");
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("no dSYMs");
    expect(result.events).toStrictEqual(["archive"]);
  });
  it.each(["partial", "error"] as const)(
    "stops before export on %s symbol extraction",
    async (mode) => {
      const result = await simulate(mode);
      expect(result.code).not.toBe(0);
      expect(result.events).toStrictEqual(["archive"]);
    }
  );
});
