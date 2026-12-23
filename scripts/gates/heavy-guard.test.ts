import { describe, expect, it } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import claudeSettings from "../../.claude/settings.json" with { type: "json" };
import { testWorkspace } from "../shared/test-workspace";

const REPO = join(import.meta.dir, "../..");

// The hook as Claude Code runs it: the settings' own command line, the call on stdin.
const runHook = (input: string, env: Record<string, string>) => {
  const command = claudeSettings.hooks.PreToolUse[0]?.hooks[0]?.command ?? "";
  const run = Bun.spawnSync(["sh", "-c", command], {
    env: { CLAUDE_PROJECT_DIR: REPO, PATH: process.env.PATH ?? "", ...env },
    stdin: Buffer.from(input),
    timeout: 10_000,
  });
  return { code: run.exitCode, out: run.stdout.toString() };
};
const call = (command: string): string =>
  JSON.stringify({
    tool_input: { command, description: "Do the next step" },
    tool_name: "Bash",
  });
const isRefused = (command: string): boolean => {
  using state = testWorkspace();
  const { code, out } = runHook(call(command), {
    LIFE_RELEASE_STATE: state.path,
  });
  expect(code).toBe(0);
  if (out === "") {
    return false;
  }
  const reason =
    "`gh workflow run portable.yml --ref <branch> -f group=<static|voice|application|linux|apple>`";
  expect(JSON.parse(out)).toHaveProperty(
    "hookSpecificOutput.permissionDecision",
    "deny"
  );
  expect(out).toContain(reason);
  expect(out).toContain(`${REPO}/tools/heavy.sh <command>`);
  expect(out).toContain(`${REPO}/tools/mini.sh run <command>`);
  return true;
};

const REFUSED = [
  "bun test a.test.ts",
  "bun --cwd apps/server test",
  "bun run check",
  "bun run --silent check --fast",
  "bunx tsc --noEmit",
  "bun x tsgo",
  "node_modules/.bin/tsc -p .",
  "cd apps/android && ./gradlew assembleDebug 2>&1 | tail -5",
  "xcodebuild -project Life.xcodeproj -scheme Life build",
  "xcodebuild -scheme Life -showBuildTimingSummary",
  "xcrun xcodebuild test -scheme Life",
  "xcodebuild clean build",
  "swift build",
  "swift test --package-path apps/ios/Kit",
  "FOO=1 BAR='a b' bun test a.test.ts",
  "timeout -k 10 600 env -u CI A=1 bun test",
  "nohup nice -n 10 swift test > out.log 2>&1 &",
  "git status; (cd x; bun test)",
  "for f in a b; do bun test $f; done",
  "if ! bun test a; then echo bad; fi",
  "out=$(bun test a.test.ts 2>&1)",
  'echo "result: $(swift test)"',
  "echo `bun test`",
  "bash -o pipefail -lc 'cd x && bun test | tail'",
  "ls | xargs -I {} bun test {}",
  "cat <<'EOF' > note.txt\nhello\nEOF\nbun test",
  "bun \\\n  test a.test.ts",
  "cd x\nbun test a.test.ts",
  "cd x\n\tswift test",
  "tools/heavy.sh bun test a.test.ts && bun test b.test.ts",
  "echo 'it''s' # note\nbun test",
];
const ALLOWED = [
  "tools/heavy.sh bun test a.test.ts",
  "HEAVY_LANE=sim bash /x/tools/heavy.sh xcodebuild -scheme Life build",
  "tools/heavy.sh bash -c 'cd x && bun test'",
  "grep -rn 'bun test' docs | head",
  'rg "swift build|xcodebuild test" && echo bun test',
  "git commit -m 'Run bun test; swift test'",
  "git commit -m \"$(cat <<'EOF'\nRun it's (tests):\nbun test\nxcodebuild build\nEOF\n)\"",
  "gh pr create --body \"$(cat <<EOF\nswift test\nEOF\n)\" --title 'bun run check'",
  "cat > a.sh <<-EOF\n\tbun test\n\tEOF\necho done",
  "gh workflow run portable.yml --ref b -f group=linux # bun test",
  "ssh host 'bun test'",
  "command -v xcodebuild; which tsc",
  "words=(bun test); echo $((1 << 2))",
  "cat <<< 'x' > swift; ls",
  "bun install && bun check && bun lint a.ts",
  "bun run lint:changed",
  "bun scripts/gates/check.ts",
  "tsc --version; swift --version; bun test --help",
  "swift build --show-bin-path",
  "xcodebuild -showBuildSettings -scheme Life",
  "xcodebuild -list; xcodebuild clean -scheme Life",
  "./gradlew --stop",
  "sed -n 1,5p apps/android/gradlew; ls swift test",
  'echo "unclosed bun test',
  "",
];

describe("heavy guard: an agent's build or test on the owner's Mac goes through the queue", () => {
  it.each(REFUSED)("refuses %j", (command) => {
    expect(isRefused(command)).toBe(true);
  });

  it.each(ALLOWED)("lets %j run", (command) => {
    expect(isRefused(command)).toBe(false);
  });

  it("acts on the owner's Mac alone, and never inside a slot", () => {
    using home = testWorkspace();
    const input = call("bun test");
    expect(runHook(input, { HOME: home.path }).out).toBe("");
    mkdirSync(join(home.path, ".local/state/life-release"), {
      recursive: true,
    });
    expect(runHook(input, { HOME: home.path }).out).toContain("deny");
    expect(runHook(input, { HEAVY_HELD: "1", HOME: home.path }).out).toBe("");
  });

  it("lets go on its own errors: unreadable input, or a checkout without the script", () => {
    using state = testWorkspace();
    const env = { LIFE_RELEASE_STATE: state.path };
    for (const input of ["", "bun test", '{"command": "bun test']) {
      expect(runHook(input, env)).toEqual({ code: 0, out: "" });
    }
    expect(
      runHook(call("bun test"), { ...env, CLAUDE_PROJECT_DIR: state.path })
    ).toEqual({ code: 0, out: "" });
  });
});
