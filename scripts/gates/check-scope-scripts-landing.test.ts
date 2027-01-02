import { describe, expect, it } from "bun:test";
import { dirname, join, relative } from "node:path";

import { gitOut } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

import { testWorkspace } from "../shared/test-workspace";
import {
  isNonProductionOnly,
  isProductionFile,
  isReleasePath,
  isScriptsIsolatedLanding,
  isStrictReleasePath,
  nonProductionStepsOf,
  SCRIPTS_ISOLATED_LANDING_FILES,
  scopeOf,
} from "./check-scope";
import { SWIFT_SERIAL, swiftTargetsOf } from "./check-swift-targets";
import { directPath } from "./outgoing";

const TS_OR_TSX = /\.(?:ts|tsx)$/u;
const tsScanner = new Bun.Transpiler({ loader: "ts" });
const tsxScanner = new Bun.Transpiler({ loader: "tsx" });

interface ScopeMirror {
  directToMain: string[];
  production: string[];
  strict: string[];
}

const ScopeMirrorSchema = z.object({
  directToMain: z.array(z.string()),
  production: z.array(z.string()),
  strict: z.array(z.string()),
});

const readScopeMirror = async (): Promise<ScopeMirror> =>
  ScopeMirrorSchema.parse(
    await Bun.file(join(LIFE_CODE_DIR, ".work-on-code.json")).json()
  );

const isMirrorMatch = (patterns: string[], path: string): boolean => {
  const last = patterns.findLast((pattern: string): boolean =>
    new Bun.Glob(pattern.startsWith("!") ? pattern.slice(1) : pattern).match(
      path
    )
  );
  return last !== undefined && !last.startsWith("!");
};

const runPushGuard = (
  cwd: string,
  base: string,
  ref: string,
  extraArgs: string[] = []
): Promise<number> => {
  const head = gitOut(cwd, ["rev-parse", "HEAD"]);
  return Bun.spawn(
    [
      process.execPath,
      join(LIFE_CODE_DIR, "scripts/gates/outgoing.ts"),
      ...extraArgs,
    ],
    {
      cwd,
      stderr: "pipe",
      stdin: Buffer.from(`HEAD ${head} refs/heads/${ref} ${base}\n`),
    }
  ).exited;
};

const commitAll = (cwd: string): string => {
  gitOut(cwd, ["add", "."]);
  gitOut(cwd, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  ]);
  return gitOut(cwd, ["rev-parse", "HEAD"]);
};

const findIsolatedImporters = async (file: string): Promise<string[]> => {
  const fullPath = join(LIFE_CODE_DIR, file);
  const transpiler = file.endsWith(".tsx") ? tsxScanner : tsScanner;
  const specs = transpiler
    .scanImports(await Bun.file(fullPath).text())
    .map((entry: { path: string }): string => entry.path)
    .filter((spec: string): boolean => spec.startsWith("."));
  const resolved = await Promise.all(
    specs.map(async (spec: string): Promise<string | undefined> => {
      try {
        const target = relative(
          LIFE_CODE_DIR,
          await Bun.resolve(spec, dirname(fullPath))
        );
        return SCRIPTS_ISOLATED_LANDING_FILES.has(target)
          ? `${file} -> ${target}`
          : undefined;
      } catch {
        return undefined;
      }
    })
  );
  return resolved.filter(
    (hit: string | undefined): hit is string => hit !== undefined
  );
};

const STRICT_RELEASE_SAMPLES = [
  "scripts/release/ota-signing.ts",
  "scripts/release/ota-signing.test.ts",
  "scripts/release/install-phone-ota.ts",
  "scripts/release/install-phone-ota.test.ts",
  "scripts/release/release.ts",
  "scripts/release/testflight.ts",
  "scripts/release/dsyms.ts",
  "scripts/release/new.ts",
];

const NON_ISOLATED_CASES: string[][] = [
  [],
  ["plan/2026-12-13-ota.md"],
  ["scripts/release/install-phone-ota.ts"],
  ["scripts/release/install-phone-ota.test.ts"],
  ["scripts/release/ota-signing.ts"],
  ["scripts/release/ota-signing.test.ts"],
  ["scripts/release/release.ts"],
  ["scripts/release/new.ts"],
  ["scripts/packaging/app.ts"],
  ["scripts/release/ota-server.ts", "scripts/gates/check.ts"],
  ["scripts/release/ota-server.ts", "scripts/shared/test-workspace.ts"],
  ["scripts/release/ota-server.ts", "scripts/release/install-phone-ota.ts"],
  ["scripts/release/ota-server.ts", "scripts/gates/lint-suppressions.json"],
  ["scripts/release/ota-server.ts", "scripts/release/new.ts"],
];

describe("ota-server bounded production mirror", (): void => {
  it("keeps ota-server in reviewed production while excluding only it from strict", async (): Promise<void> => {
    const mirror = await readScopeMirror();
    for (const otaFile of SCRIPTS_ISOLATED_LANDING_FILES) {
      expect(isProductionFile(otaFile), otaFile).toBe(true);
      expect(isReleasePath(otaFile), otaFile).toBe(true);
      expect(isStrictReleasePath(otaFile), otaFile).toBe(false);
      expect(isMirrorMatch(mirror.production, otaFile), otaFile).toBe(true);
      expect(isMirrorMatch(mirror.directToMain, otaFile), otaFile).toBe(false);
      expect(isMirrorMatch(mirror.strict, otaFile), otaFile).toBe(false);
    }
  });

  it("keeps signing, installer, publishing and future release scripts strict", async (): Promise<void> => {
    const mirror = await readScopeMirror();
    for (const strictFile of STRICT_RELEASE_SAMPLES) {
      expect(isStrictReleasePath(strictFile), strictFile).toBe(true);
      expect(isMirrorMatch(mirror.strict, strictFile), strictFile).toBe(true);
    }
  });
});

describe("ota-server direct push and isolated landing guards", (): void => {
  it("ota-server-direct-push-blocked: both pre-push and --direct refuse ota-server.ts", async (): Promise<void> => {
    using dir = testWorkspace();
    gitOut(dir.path, ["init", "-q"]);
    await Bun.write(join(dir.path, "README.md"), "base");
    const base = commitAll(dir.path);
    await Bun.write(
      join(dir.path, "scripts/release/ota-server.ts"),
      "export const v = 1;\n"
    );
    commitAll(dir.path);
    expect(await runPushGuard(dir.path, base, "main")).toBe(1);
    expect(await runPushGuard(dir.path, base, "main", ["--direct"])).toBe(1);
    expect(await runPushGuard(dir.path, base, "topic")).toBe(0);
  });

  it("scripts-isolated-landing: requires explicit allowlist and rejects mixed or unknown paths", (): void => {
    expect(isScriptsIsolatedLanding(["scripts/release/ota-server.ts"])).toBe(
      true
    );
    expect(
      isScriptsIsolatedLanding([
        "scripts/release/ota-server.ts",
        "scripts/release/ota-server.test.ts",
        "plan/2026-12-13-ota.md",
      ])
    ).toBe(true);
    for (const nonIsolated of NON_ISOLATED_CASES) {
      expect(isScriptsIsolatedLanding(nonIsolated), nonIsolated.join(",")).toBe(
        false
      );
    }
  });

  it("no file in apps/ or packages/ imports any scripts-isolated landing file", async (): Promise<void> => {
    const appFiles = gitOut(LIFE_CODE_DIR, [
      "ls-files",
      "-z",
      "apps",
      "packages",
    ])
      .split("\0")
      .filter((f: string): boolean => TS_OR_TSX.test(f));
    const hits = (
      await Promise.all(appFiles.map(findIsolatedImporters))
    ).flat();
    expect(hits).toStrictEqual([]);
  });
});

describe("bounded utility changes", () => {
  it("runs the unit and caller examples without unrelated integration suites", () => {
    const scope = scopeOf([
      "apps/server/src/core/clip-words.ts",
      "plan/sample.md",
    ]);
    expect(scope?.changed).toBe(false);
    expect(scope?.extra).toContain("./apps/server/src/core/clip-words.test.ts");
    expect(scope?.extra).toContain(
      "./apps/server/src/memory/pages/page-format.test.ts"
    );
    expect(scope?.voice).toBe(false);
    expect(scopeOf(["apps/server/src/core/distance.ts"])?.voice).toBe(true);
  });
});

describe("app contributor guides", (): void => {
  const guides = [
    "apps/ios/AGENTS.md",
    "apps/voice-server/AGENTS.md",
    "apps/voice-identity/AGENTS.md",
  ];

  it("allows guidance while keeping runtime prompts and publication paths protected", (): void => {
    expect(["AGENTS.md", ...guides].every(directPath)).toBe(true);
    expect(directPath("prompts/example.v1.md")).toBe(false);
    expect(directPath("apps/claude-plugin/skills/rebill/SKILL.md")).toBe(false);
    expect(directPath("apps/future/skills/example/guide.md")).toBe(false);
    expect(directPath("scripts/release/example.md")).toBe(false);
  });

  it("selects instruction checks and scrub", (): void => {
    expect(guides.every(isProductionFile)).toBe(true);
    expect(isNonProductionOnly([...guides, "docs/operations.md"])).toBe(true);
    expect(
      nonProductionStepsOf({ scrub: ["bun", "scrub"] }, guides, {
        baseRef: "main",
        isPresent: () => true,
        testStep: (paths: string[]): string[] => ["test", ...paths],
      })
    ).toStrictEqual({
      scrub: ["bun", "scrub", ...guides],
      "tool tests": ["test", "./scripts/gates/instructions-paths.test.ts"],
    });
  });

  it("skips Swift builds for guides and retains checks for mixed changes", (): void => {
    const { isSwiftRead, targets } = swiftTargetsOf();
    expect(guides.some(isSwiftRead)).toBe(false);
    for (const target of SWIFT_SERIAL) {
      expect(guides.some(targets[target])).toBe(false);
    }
    for (const file of [
      "apps/ios/Kit/A.swift",
      "apps/ios/Kit/AGENTS.md",
      "apps/voice-server/src/a.ts",
      "prompts/x.md",
      "fixtures/wire/x.json",
    ]) {
      expect(isNonProductionOnly([...guides, file])).toBe(false);
    }
    expect(scopeOf([...guides, "apps/voice-server/src/a.ts"])?.voice).toBe(
      true
    );
    expect(targets.xcodebuild("apps/ios/Kit/A.swift")).toBe(true);
  });
});
