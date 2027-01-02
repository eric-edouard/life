import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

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
/** The Windows implementation: its folder, and its half of `platform/`, which `host-platform.ts` alone selects. */
const WINDOWS_CODE =
  /\/host\/(?:windows\/|platform\/(?:[a-z-]+-windows|children|job-object|phone-link)\.ts$)/u;
const files = readGateCode([HOST]);
const known = new Set(files.map((f): string => f.file));
const FallowConfig = z.object({
  boundaries: z.object({
    rules: z.array(z.object({ allow: z.array(z.string()), from: z.string() })),
    zones: z.array(
      z.object({ name: z.string(), patterns: z.array(z.string()) })
    ),
  }),
});
const CONFIG = FallowConfig.parse(
  JSON.parse(readFileSync(join(LIFE_CODE_DIR, ".fallowrc.json"), "utf8"))
);
const zoneProblems = (
  families: string[],
  zones = CONFIG.boundaries.zones
): string[] =>
  families.filter(
    (f): boolean =>
      !zones.some(
        (zone): boolean =>
          zone.name === `host-${f}` && zone.patterns.includes(`${HOST}${f}/**`)
      )
  );
const importProblems = (file: string, source: string): string[] =>
  parseCode(source, file)
    .filter((node) => node.type === "ImportDeclaration")
    .flatMap((node) => {
      const to = importedFileOf(file, codeNameOf(node.source), known);
      if (to === undefined || to === "") {
        return [];
      }
      if (
        to.startsWith(`${HOST}commands/`) &&
        file !== `${HOST}cli.ts` &&
        !file.startsWith(`${HOST}commands/`)
      ) {
        return ["job imports command"];
      }
      return WINDOWS_CODE.test(to) &&
        file !== COMPOSITION &&
        !(file === `${HOST}cli.ts` && to === `${HOST}windows/supervise.ts`) &&
        !WINDOWS_CODE.test(file)
        ? ["shared host imports Windows implementation"]
        : [];
    });
const presentationProblems = (source: string): string[] =>
  parseCode(source).flatMap((n): string[] => {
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

test("host-boundaries: every host family has its own zone and command/Windows imports follow the selected seam", (): void => {
  const families = readdirSync(join(LIFE_CODE_DIR, HOST), {
    withFileTypes: true,
  })
    .filter((f): boolean => f.isDirectory())
    .map((f): string => f.name);
  expect(zoneProblems(families)).toStrictEqual([]);
  expect(
    files.flatMap((f): string[] =>
      importProblems(f.file, f.source).map((p): string => `${f.file}: ${p}`)
    )
  ).toStrictEqual([]);
  expect(zoneProblems([...families, "new-family"])).toStrictEqual([
    "new-family",
  ]);
  expect(
    zoneProblems(
      ["windows"],
      CONFIG.boundaries.zones.filter((z): boolean => z.name !== "host-windows")
    )
  ).toStrictEqual(["windows"]);
  for (const [file, spec] of [
    ["watcher/watch.ts", "../platform/host-platform-windows"],
    ["watcher/watch.ts", "../platform/children"],
    ["watcher/watch.ts", "../windows/tray"],
    ["platform/never-sleep.ts", "./job-object"],
  ]) {
    expect(
      importProblems(`${HOST}${file}`, `import {x} from "${spec}"`)
    ).toStrictEqual(["shared host imports Windows implementation"]);
  }
  expect(
    importProblems(
      `${HOST}watcher/watch.ts`,
      'import {buildMemoryCommand} from "../commands/memory-command"'
    )
  ).toStrictEqual(["job imports command"]);
});
test("host-job-boundaries: jobs never parse argv, exit the process, or rebuild a Commander tree", (): void => {
  expect(
    files
      .filter(
        (f): boolean =>
          f.file !== `${HOST}cli.ts` &&
          !f.file.includes("/commands/") &&
          !f.file.includes("/http/") &&
          !f.file.includes("/windows/")
      )
      .flatMap((f): string[] =>
        presentationProblems(f.source).map((p): string => `${f.file}: ${p}`)
      )
  ).toStrictEqual([]);
  expect(
    presentationProblems(
      'import {Command} from "commander"; process.exit(1); console.log("bad");'
    )
  ).toStrictEqual(["Commander in job", "process I/O in job", "console in job"]);
  const domain =
    files.find((f): boolean => f.file === `${HOST}night/processing-steps.ts`)
      ?.source ?? "";
  expect(
    parseCode(domain).filter(
      (n): boolean =>
        n.type === "ObjectProperty" &&
        ["cliOptions", "cliSilent", "cliPublishUnits", "spendsOnCli"].includes(
          codeNameOf(n.key)
        )
    )
  ).toStrictEqual([]);
});
test("host-platform-seam: platform selection occurs only in the composition or its implementations", (): void => {
  const shared = files.filter(
    (f): boolean =>
      !(
        f.file.startsWith(`${HOST}platform/`) ||
        f.file.startsWith(`${HOST}windows/`)
      )
  );
  const branching = (source: string) =>
    parseCode(source).filter(
      (n): boolean =>
        (n.type === "Identifier" && codeNameOf(n) === "WINDOWS") ||
        (n.type === "MemberExpression" &&
          codeNameOf(n.object) === "process" &&
          codeNameOf(n.property) === "platform")
    );
  expect(
    shared.flatMap((f): string[] =>
      branching(f.source).map((): string => f.file)
    )
  ).toStrictEqual([]);
  expect(branching('if (process.platform === "win32") run();')).toHaveLength(1);
});

const startupProblems = (source: string): string[] => {
  const main = parseCode(source).find(
    (n): boolean =>
      n.type === "FunctionDeclaration" && codeNameOf(n.id) === "main"
  );
  const calls = nodesOf(main)
    .filter((n): boolean => n.type === "CallExpression")
    .map((n): string => calledOf(n.callee));
  return calls.filter((n): boolean => n === "prepareVoiceSecrets").length ===
    1 && calls.indexOf("prepareVoiceSecrets") < calls.indexOf("runCli")
    ? []
    : ["voice token prepared after a read"];
};
test("voice-token-minted-before-first-read, voice-status-omits-unused-recorded: the real main prepares once before CLI dispatch", (): void => {
  const source =
    files.find((f): boolean => f.file === `${HOST}cli.ts`)?.source ?? "";
  expect(startupProblems(source)).toStrictEqual([]);
  expect(
    startupProblems(source.replace("prepareVoiceSecrets();", ""))
  ).not.toStrictEqual([]);
  const moved = source
    .replace("prepareVoiceSecrets();", "")
    .replace(
      "process.exit(await runCli(userArgs, extra));",
      "await runCli(userArgs, extra); prepareVoiceSecrets();"
    );
  expect(startupProblems(moved)).not.toStrictEqual([]);
  const voice =
    files.find((f): boolean => f.file === `${HOST}processes/voice.ts`)
      ?.source ?? "";
  expect(
    parseCode(voice).filter(
      (n): boolean =>
        n.type === "ObjectProperty" && codeNameOf(n.key) === "recorded"
    )
  ).toStrictEqual([]);
});

const OLD_SYMBOLS = new Set(["automaticTranscriberOf"]);
const nameProblems = (file: string, source: string): string[] => {
  const found = parseCode(source).flatMap((n): string[] => {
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
    ["inbound.ts", "hear.ts"].some((old): boolean => file.endsWith(`/${old}`))
  ) {
    found.push(file);
  }
  return found;
};
test("host-glossary-names: retired symbols, files and status ids cannot return", (): void => {
  expect(
    files.flatMap((f): string[] => nameProblems(f.file, f.source))
  ).toStrictEqual([]);
  expect(
    nameProblems(`${HOST}watcher/inbound.ts`, "automaticTranscriberOf();")
  ).toHaveLength(2);
  expect(
    nameProblems(
      `${HOST}status/snapshot.ts`,
      'const cards = [{id: "reminders"}, {id: "check"}]'
    )
  ).toHaveLength(2);
});
