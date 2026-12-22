// Which system Life runs on is asked in `core/platform.ts`, `host/platform/` and `host/windows/`. Everywhere else asks
// for a capability of the host (`HostPlatform`), which both hosts must answer to compile.
import { expect, test } from "bun:test";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import type { SyntaxNode } from "./gate-source.test";
import {
  nameOf,
  nodesAt,
  nodesIn,
  nodesOf,
  readCode,
  ROOT,
  TEST_FILE,
} from "./gate-source.test";

const HOME_OF_THE_QUESTION =
  /^apps\/server\/src\/(?:core\/platform\.ts$|host\/(?:platform|windows)\/)/u;

/** The files that still ask, only ever fewer (`baselines.ts`). A fixed file leaves this list in the same change. */
const ASKS_THE_PLATFORM: string[] = [
  "apps/server/src/agent-service/main-session/main-session-health.ts",
  "apps/server/src/agent-service/runtimes/t3/default-skills.ts",
  "apps/server/src/agent-service/runtimes/t3/t3-runtime.ts",
  "apps/server/src/agent-service/runtimes/t3/t3-server.ts",
  "apps/server/src/core/chrome.ts",
  "apps/server/src/core/codex-login.ts",
  "apps/server/src/core/git.ts",
  "apps/server/src/core/helper-environment.ts",
  "apps/server/src/core/imessage-automation.ts",
  "apps/server/src/core/log.ts",
  "apps/server/src/core/outputs.ts",
  "apps/server/src/core/proc.ts",
  "apps/server/src/core/process-start.ts",
  "apps/server/src/host/artifacts/artifact-context.ts",
  "apps/server/src/host/backups/backup.ts",
  "apps/server/src/host/cli.ts",
  "apps/server/src/host/commands/voice-command.ts",
  "apps/server/src/host/http/host-update-routes.ts",
  "apps/server/src/host/processes/voice-recordings-export.ts",
  "apps/server/src/host/processes/voice.ts",
  "apps/server/src/host/setup/mac-steps.ts",
  "apps/server/src/host/setup/settings-view.ts",
  "apps/server/src/host/setup/setup-languages.ts",
  "apps/server/src/host/setup/setup-reporting.ts",
  "apps/server/src/host/site-sign-in/one-password-op.ts",
  "apps/server/src/host/site-sign-in/site-sign-in.ts",
  "apps/server/src/host/status/app-answer.ts",
  "apps/server/src/memory/asks/computer-handoff.ts",
  "apps/server/src/memory/asks/sign-in-ready.ts",
  "apps/server/src/memory/units/source-registry.ts",
  "apps/server/src/memory/units/sources.ts",
  "apps/server/src/models/providers/claude.ts",
  "apps/server/src/models/providers/codex/codex-binary.ts",
  "apps/server/src/models/providers/codex/codex-component.ts",
  "apps/server/src/models/providers/codex/codex-sign-in.ts",
  "apps/server/src/models/providers/codex/codex-windows-stage.ts",
  "apps/server/src/models/providers/codex/codex.ts",
  "apps/server/src/sources/whatsapp/whatsapp-export.ts",
  "apps/server/src/todo-list/backend.ts",
  "apps/server/src/voice-server/voice-server-call.ts",
];

const ANSWERS = new Set(["WINDOWS", "isMac", "isWindowsHost"]);
const OS = /^(?:node:)?os$/u;
/** `core/platform.ts`, held whole (`import * as p`). */
const PLATFORM = /\/platform(?:\.ts)?$/u;

const isQuestion = (node: SyntaxNode): boolean => {
  if (node.type === "ImportDeclaration") {
    const from = nameOf(node.source) ?? "";
    return nodesAt(node, "specifiers").some(({ imported, type }) => {
      const name = nameOf(imported) ?? "";
      return type === "ImportSpecifier"
        ? ANSWERS.has(name) || (OS.test(from) && name === "platform")
        : PLATFORM.test(from);
    });
  }
  if (
    node.type === "MemberExpression" ||
    node.type === "OptionalMemberExpression"
  ) {
    const of = nameOf(node.object);
    const asked = nameOf(node.property);
    return (
      (of === "process" && asked === "platform") ||
      (of === "hostPlatform" && asked === "windows") ||
      (of === "os" && asked === "platform")
    );
  }
  // `const { windows } = hostPlatform`
  if (node.type === "VariableDeclarator") {
    const from = nameOf(node.init);
    return nodesIn(node.id).some(
      ({ key, type }) =>
        type === "ObjectProperty" &&
        ((from === "process" && nameOf(key) === "platform") ||
          (from === "hostPlatform" && nameOf(key) === "windows"))
    );
  }
  return false;
};

const asksThePlatform = (text: string, file = "a.ts") =>
  nodesOf(text, file).some(isQuestion);

test("only the host's own files ask which system Life runs on", () => {
  const asking = repoFiles(LIFE_CODE_DIR, [ROOT], [".ts", ".tsx"])
    .filter((f) => !(TEST_FILE.test(f) || HOME_OF_THE_QUESTION.test(f)))
    .filter((f) => asksThePlatform(readCode(f), f))
    .toSorted();
  expect(
    asking,
    "A file listed only here now asks which system it is on: read a capability of the host instead (`HostPlatform`, host/platform/host-platform-contract.ts), adding one if none fits. A file missing here no longer asks: take it off ASKS_THE_PLATFORM."
  ).toEqual(ASKS_THE_PLATFORM);
});

test("every way of asking is seen, and a capability is not one", () => {
  for (const code of [
    'import * as p from "../core/platform";',
    'import { platform } from "node:os";',
    'import os from "node:os"; const x = os.platform();',
    'import { isMac } from "../core/platform";',
    'import { WINDOWS as onPc } from "../core/platform";',
    'const x = process.platform === "win32";',
    'const x = process["platform"];',
    "const x = hostPlatform.windows ? 1 : 2;",
    "const { windows } = hostPlatform;",
    "const { platform } = process;",
  ]) {
    expect(asksThePlatform(code), code).toBe(true);
  }
  for (const code of [
    'import { isOwnLife } from "../core/platform";',
    "const x = hostPlatform.hearsDictation;",
    "const x = hostPlatformFor(windows).keepsVoice;",
    "// isMac, process.platform",
  ]) {
    expect(asksThePlatform(code), code).toBe(false);
  }
});
