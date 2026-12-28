import { describe, expect, test as it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { dataGitOut } from "@life/server/src/core/git";

import { testWorkspace } from "../shared/test-workspace";
import {
  compileGlobs,
  featureDirOf,
  findMissingCoverage,
  findUnassignedPaths,
  formatMarkdownReport,
  getFloorplanCommitDelta,
  hasDrift,
  matchesAnyGlob,
} from "./drift-sweeper";
import type { ProductArchitecture } from "./drift-sweeper";

describe("drift-sweeper path matching", () => {
  it("matches globs and normalizes Windows separators", () => {
    const globs = compileGlobs([
      "apps/server/src/plugins/**",
      "apps/ios/Life/Items/Matter*.swift",
    ]);
    expect(
      matchesAnyGlob("apps/server/src/plugins/plugin-process.ts", globs)
    ).toBe(true);
    expect(matchesAnyGlob("apps\\server\\src\\plugins\\loader.ts", globs)).toBe(
      true
    );
    expect(
      matchesAnyGlob("apps/ios/Life/Items/MatterFullScreenView.swift", globs)
    ).toBe(true);
    expect(matchesAnyGlob("apps/server/src/other/file.ts", globs)).toBe(false);
  });

  it("groups unassigned files into compact feature directories", () => {
    expect(featureDirOf("apps/server/src/plugins/loader.ts")).toBe(
      "apps/server/src/plugins"
    );
    expect(featureDirOf("apps/ios/Life/Search/SearchTab.swift")).toBe(
      "apps/ios/Life/Search"
    );
    expect(
      featureDirOf("apps/ios/Kit/Sources/LifeNavigation/BackupAI.swift")
    ).toBe("apps/ios/Kit/Sources/LifeNavigation");
    expect(
      featureDirOf(
        "apps/android/app/src/main/kotlin/com/ericedouard/life/matters/MatterPage.kt"
      )
    ).toBe("apps/android/app/src/main/kotlin/com/ericedouard/life/matters");
  });
});

describe("drift-sweeper unassigned path detection", () => {
  const arch: ProductArchitecture = {
    ignore: ["**/*.test.ts", "apps/server/src/records/**"],
    nodes: [
      {
        exclude: ["apps/server/src/plugins/internal/**"],
        id: "agents.plugins",
        paths: ["apps/server/src/plugins/**"],
      },
      {
        id: "remote.peers",
        paths: ["apps/server/src/host/connector/peer-*.ts"],
      },
    ],
  };

  it("flags unassigned apps/ files while honoring ignore and node exclude globs", () => {
    const result = findUnassignedPaths(
      [
        "apps/server/src/plugins/loader.ts",
        "apps/server/src/plugins/loader.test.ts",
        "apps/server/src/plugins/internal/scratch.ts",
        "apps/server/src/records/ignored.ts",
        "apps/server/src/host/connector/peer-link.ts",
        "apps/server/src/unowned/alpha.ts",
        "apps/server/src/unowned/beta.ts",
        "scripts/e2e/drift-sweeper.ts",
      ],
      arch
    );

    expect(result.unassignedFiles).toStrictEqual([
      "apps/server/src/plugins/internal/scratch.ts",
      "apps/server/src/unowned/alpha.ts",
      "apps/server/src/unowned/beta.ts",
    ]);
    expect(result.unassignedDirs).toStrictEqual([
      { count: 2, dir: "apps/server/src/unowned" },
      { count: 1, dir: "apps/server/src/plugins" },
    ]);
  });
});

describe("drift-sweeper missing coverage detection", () => {
  it("reports all steps and features as missing when coverage map is absent", () => {
    const result = findMissingCoverage({
      coverageMap: null,
      productFeatureIds: ["agents.plugins", "remote.peers"],
      setupStepIds: ["page:ai", "mac-step:pair"],
    });
    expect(result).toStrictEqual({
      missingFeatures: ["agents.plugins", "remote.peers"],
      missingSetupSteps: ["mac-step:pair", "page:ai"],
    });
  });

  it("supports both array and object coverage-map formats and skips empty entries", () => {
    const result = findMissingCoverage({
      coverageMap: {
        features: {
          "agents.plugins": ["tests/plugins.e2e.ts"],
          "remote.peers": [],
        },
        setupSteps: ["page:ai"],
      },
      productFeatureIds: ["agents.plugins", "remote.peers", "ask.conversation"],
      setupStepIds: ["page:ai", "mac-step:pair"],
    });
    expect(result).toStrictEqual({
      missingFeatures: ["ask.conversation", "remote.peers"],
      missingSetupSteps: ["mac-step:pair"],
    });
  });
});

describe("drift-sweeper git commit delta & markdown formatting", () => {
  it("counts first-parent commits since floorplan/product/architecture.json was last touched", () => {
    using dir = testWorkspace();
    const root = dir.path;
    dataGitOut(root, ["init", "-q"]);
    dataGitOut(root, ["config", "user.email", "test@example.com"]);
    dataGitOut(root, ["config", "user.name", "Test"]);

    mkdirSync(join(root, "floorplan/product"), { recursive: true });
    writeFileSync(
      join(root, "floorplan/product/architecture.json"),
      JSON.stringify({ nodes: [] })
    );
    dataGitOut(root, ["add", "."]);
    dataGitOut(root, ["commit", "-q", "-m", "chore: initial floorplan"]);
    const baseSha = dataGitOut(root, ["rev-parse", "HEAD"]);

    writeFileSync(join(root, "note.txt"), "hello\n");
    dataGitOut(root, ["add", "."]);
    dataGitOut(root, ["commit", "-q", "-m", "feat: follow-up change"]);

    const delta = getFloorplanCommitDelta(root);
    expect(delta.lastFloorplanCommit).toBe(baseSha);
    expect(delta.commitsSinceFloorplan).toHaveLength(1);
    expect(delta.commitsSinceFloorplan[0]?.subject).toBe(
      "feat: follow-up change"
    );

    const md = formatMarkdownReport({
      architecturePath: "floorplan/product/architecture.json",
      commitsSinceFloorplan: delta.commitsSinceFloorplan,
      coverageMapPath: "fixtures/e2e/coverage-map.json",
      coverageMapPresent: false,
      lastFloorplanCommit: delta.lastFloorplanCommit,
      missingFeatures: ["agents.plugins"],
      missingSetupSteps: ["page:ai"],
      setupCatalogCounts: {
        allPages: 1,
        firstRunPages: 1,
        fixedMacSteps: 0,
        outsidePages: 0,
      },
      unassignedDirs: [{ count: 1, dir: "apps/server/src/unowned" }],
      unassignedFiles: ["apps/server/src/unowned/a.ts"],
    });
    expect(md).toContain("# E2E & Floorplan Drift Report");
    expect(md).toContain("feat: follow-up change");
    expect(md).toContain("apps/server/src/unowned");
    expect(md).toContain("agents.plugins");
    expect(
      hasDrift({
        architecturePath: "floorplan/product/architecture.json",
        commitsSinceFloorplan: [],
        coverageMapPath: "fixtures/e2e/coverage-map.json",
        coverageMapPresent: true,
        lastFloorplanCommit: baseSha,
        missingFeatures: [],
        missingSetupSteps: [],
        setupCatalogCounts: {
          allPages: 0,
          firstRunPages: 0,
          fixedMacSteps: 0,
          outsidePages: 0,
        },
        unassignedDirs: [],
        unassignedFiles: [],
      })
    ).toBe(false);
  });
});
