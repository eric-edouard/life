import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "../../core/paths";
import {
  calledOf,
  codeNameOf,
  importedFileOf,
  nodesOf,
  parseCode,
  readGateCode,
} from "../../test-data/architecture-gate";

const HOST = "apps/server/src/host/";
const COMPOSITION = `${HOST}platform/host-platform.ts`;
const files = readGateCode([HOST]);
const known = new Set(files.map((f) => f.file));
const CONFIG = JSON.parse(
  readFileSync(join(LIFE_CODE_DIR, ".fallowrc.json"), "utf8")
) as {
  boundaries: {
    zones: { name: string; patterns: string[] }[];
    rules: { from: string; allow: string[] }[];
  };
};
function zoneProblems(families: string[], zones = CONFIG.boundaries.zones) {
  return families.filter(
    (f) =>
      !zones.some(
        (zone) =>
          zone.name === `host-${f}` && zone.patterns.includes(`${HOST}${f}/**`)
      )
  );
}
function importProblems(file: string, source: string) {
  const problems: string[] = [];
  for (const node of parseCode(source, file)) {
    if (node.type !== "ImportDeclaration") {
      continue;
    }
    const to = importedFileOf(file, codeNameOf(node.source), known);
    if (!to) {
      continue;
    }
    if (
      to.startsWith(`${HOST}commands/`) &&
      file !== `${HOST}cli.ts` &&
      !file.startsWith(`${HOST}commands/`)
    ) {
      problems.push("job imports command");
    }
    if (
      to.startsWith(`${HOST}windows/`) &&
      file !== COMPOSITION &&
      !(file === `${HOST}cli.ts` && to === `${HOST}windows/supervise.ts`) &&
      !file.startsWith(`${HOST}windows/`)
    ) {
      problems.push("shared host imports Windows implementation");
    }
  }
  return problems;
}
function presentationProblems(source: string) {
  return parseCode(source).flatMap((n) => {
    if (n.type === "MemberExpression" && codeNameOf(n.object) === "console") {
      return ["console in job"];
    }
    if (
      n.type === "ImportDeclaration" &&
      codeNameOf(n.source) === "commander"
    ) {
      return ["Commander in job"];
    }
    if (
      n.type === "MemberExpression" &&
      codeNameOf(n.object) === "process" &&
      ["argv", "exit"].includes(codeNameOf(n.property))
    ) {
      return ["process I/O in job"];
    }
    return [];
  });
}

test("host-boundaries: every host family has its own zone and command/Windows imports follow the selected seam", () => {
  const families = readdirSync(join(LIFE_CODE_DIR, HOST), {
    withFileTypes: true,
  })
    .filter((f) => f.isDirectory())
    .map((f) => f.name);
  expect(zoneProblems(families)).toEqual([]);
  expect(
    files.flatMap((f) =>
      importProblems(f.file, f.source).map((p) => `${f.file}: ${p}`)
    )
  ).toEqual([]);
  expect(zoneProblems([...families, "new-family"])).toEqual(["new-family"]);
  expect(
    zoneProblems(
      ["windows"],
      CONFIG.boundaries.zones.filter((z) => z.name !== "host-windows")
    )
  ).toEqual(["windows"]);
  expect(
    importProblems(
      `${HOST}watcher/watch.ts`,
      'import {WINDOWS_HOST} from "../windows/host-platform-windows"'
    )
  ).toEqual(["shared host imports Windows implementation"]);
  expect(
    importProblems(
      `${HOST}watcher/watch.ts`,
      'import {buildMemoryCommand} from "../commands/memory-command"'
    )
  ).toEqual(["job imports command"]);
});
test("host-job-boundaries: jobs never parse argv, exit the process, or rebuild a Commander tree", () => {
  expect(
    files
      .filter(
        (f) =>
          f.file !== `${HOST}cli.ts` &&
          !f.file.includes("/commands/") &&
          !f.file.includes("/http/") &&
          !f.file.includes("/windows/")
      )
      .flatMap((f) =>
        presentationProblems(f.source).map((p) => `${f.file}: ${p}`)
      )
  ).toEqual([]);
  expect(
    presentationProblems(
      'import {Command} from "commander"; process.exit(1); console.log("bad");'
    )
  ).toEqual(["Commander in job", "process I/O in job", "console in job"]);
  const domain =
    files.find((f) => f.file === `${HOST}night/processing-steps.ts`)?.source ??
    "";
  expect(
    parseCode(domain).filter(
      (n) =>
        n.type === "ObjectProperty" &&
        ["cliOptions", "cliSilent", "cliPublishUnits", "spendsOnCli"].includes(
          codeNameOf(n.key)
        )
    )
  ).toEqual([]);
});
test("host-platform-seam: platform selection occurs only in the composition or its implementations", () => {
  const shared = files.filter(
    (f) =>
      !(
        f.file.startsWith(`${HOST}platform/`) ||
        f.file.startsWith(`${HOST}windows/`)
      )
  );
  const branching = (source: string) =>
    parseCode(source).filter(
      (n) =>
        (n.type === "Identifier" && codeNameOf(n) === "WINDOWS") ||
        (n.type === "MemberExpression" &&
          codeNameOf(n.object) === "process" &&
          codeNameOf(n.property) === "platform")
    );
  expect(shared.flatMap((f) => branching(f.source).map(() => f.file))).toEqual(
    []
  );
  expect(branching('if (process.platform === "win32") run();')).toHaveLength(1);
});

function startupProblems(source: string) {
  const main = parseCode(source).find(
    (n) => n.type === "FunctionDeclaration" && codeNameOf(n.id) === "main"
  );
  const calls = nodesOf(main)
    .filter((n) => n.type === "CallExpression")
    .map((n) => calledOf(n.callee));
  return calls.filter((n) => n === "prepareVoiceSecrets").length === 1 &&
    calls.indexOf("prepareVoiceSecrets") < calls.indexOf("runCli")
    ? []
    : ["voice token prepared after a read"];
}
test("voice-token-minted-before-first-read, voice-status-omits-unused-recorded: the real main prepares once before CLI dispatch", () => {
  const source = files.find((f) => f.file === `${HOST}cli.ts`)?.source ?? "";
  expect(startupProblems(source)).toEqual([]);
  expect(
    startupProblems(source.replace("prepareVoiceSecrets();", ""))
  ).not.toEqual([]);
  const moved = source
    .replace("prepareVoiceSecrets();", "")
    .replace(
      "process.exit(await runCli(userArgs, extra));",
      "await runCli(userArgs, extra); prepareVoiceSecrets();"
    );
  expect(startupProblems(moved)).not.toEqual([]);
  const voice =
    files.find((f) => f.file === `${HOST}processes/voice.ts`)?.source ?? "";
  expect(
    parseCode(voice).filter(
      (n) => n.type === "ObjectProperty" && codeNameOf(n.key) === "recorded"
    )
  ).toEqual([]);
});

const OLD_SYMBOLS = new Set(["checkWithEventZones", "automaticTranscriberOf"]);
function nameProblems(file: string, source: string) {
  const found = parseCode(source).flatMap((n) => {
    if (n.type === "Identifier" && OLD_SYMBOLS.has(codeNameOf(n))) {
      return [codeNameOf(n)];
    }
    if (
      file.endsWith("/status/snapshot.ts") &&
      n.type === "ObjectProperty" &&
      codeNameOf(n.key) === "id" &&
      ["reminders", "check"].includes(codeNameOf(n.value))
    ) {
      return [codeNameOf(n.value)];
    }
    return [];
  });
  if (
    ["inbound.ts", "hear.ts", "matter-waits.ts"].some((old) =>
      file.endsWith(`/${old}`)
    )
  ) {
    found.push(file);
  }
  return found;
}
test("host-glossary-names: retired symbols, files and status ids cannot return", () => {
  expect(files.flatMap((f) => nameProblems(f.file, f.source))).toEqual([]);
  expect(
    nameProblems(
      `${HOST}watcher/inbound.ts`,
      "automaticTranscriberOf(); checkWithEventZones();"
    )
  ).toHaveLength(3);
  expect(
    nameProblems(
      `${HOST}status/snapshot.ts`,
      'const cards = [{id: "reminders"}, {id: "check"}]'
    )
  ).toHaveLength(2);
});
