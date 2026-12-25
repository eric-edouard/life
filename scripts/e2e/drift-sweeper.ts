#!/usr/bin/env bun
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  ALL_SETUP_PAGES,
  FIXED_MAC_STEPS,
  SETUP_CATALOG,
} from "@life/server/src/wire/settings/mac-step-catalog";
import { Glob } from "bun";
import { z } from "zod";

import { execSyncResult, parseScriptArgs } from "../shared/script-cli";

export interface ProductNode {
  exclude?: string[];
  id: string;
  label?: string;
  parent?: string;
  paths?: string[];
}

export interface ProductArchitecture {
  ignore?: string[];
  nodes: ProductNode[];
}

export interface CommitEntry {
  sha: string;
  subject: string;
}

export interface UnassignedDir {
  count: number;
  dir: string;
}

export interface CoverageMap {
  features?: Record<string, unknown> | string[];
  setupSteps?: Record<string, unknown> | string[];
}

export interface DriftReport {
  architecturePath: string;
  commitsSinceFloorplan: CommitEntry[];
  coverageMapPath: string;
  coverageMapPresent: boolean;
  lastFloorplanCommit: string | null;
  missingFeatures: string[];
  missingSetupSteps: string[];
  setupCatalogCounts: {
    allPages: number;
    firstRunPages: number;
    fixedMacSteps: number;
    outsidePages: number;
  };
  unassignedDirs: UnassignedDir[];
  unassignedFiles: string[];
}

const DEFAULT_ROOT = resolve(import.meta.dirname, "../..");
const ARCH_REL_PATH = "floorplan/product/architecture.json";
const COVERAGE_MAP_REL_PATH = "fixtures/e2e/coverage-map.json";
const SOURCE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".swift",
  ".kt",
  ".rs",
  ".go",
  ".py",
];

const normalizePath = (p: string): string => p.replaceAll("\\", "/");

export const compileGlobs = (patterns: readonly string[]): Glob[] =>
  patterns.map((pattern) => new Glob(pattern));

export const matchesAnyGlob = (
  filePath: string,
  globs: readonly Glob[]
): boolean => {
  const normalized = normalizePath(filePath);
  return globs.some((glob) => glob.match(normalized));
};

/** Groups an `apps/...` file path into its top-level feature directory for compact reporting. */
export const featureDirOf = (filePath: string): string => {
  const parts = normalizePath(filePath).split("/");
  if (parts[0] !== "apps" || parts.length < 3) {
    return parts.slice(0, -1).join("/") || ".";
  }
  if (parts[2] === "src" && parts.length >= 4) {
    return parts.slice(0, 4).join("/");
  }
  if (
    parts[1] === "ios" &&
    parts[2] === "Kit" &&
    parts[3] === "Sources" &&
    parts.length >= 5
  ) {
    return parts.slice(0, 5).join("/");
  }
  if (parts[1] === "ios" && parts.length >= 4) {
    return parts.slice(0, 4).join("/");
  }
  if (parts[1] === "android" && parts.includes("life")) {
    const lifeIdx = parts.indexOf("life");
    if (lifeIdx !== -1 && parts.length > lifeIdx + 1) {
      return parts.slice(0, lifeIdx + 2).join("/");
    }
  }
  return parts.slice(0, 3).join("/");
};

export const findUnassignedPaths = (
  candidateFiles: readonly string[],
  arch: ProductArchitecture
): { unassignedDirs: UnassignedDir[]; unassignedFiles: string[] } => {
  const ignoreGlobs = compileGlobs(arch.ignore ?? []);
  const compiledNodes = arch.nodes
    .filter((node) => (node.paths?.length ?? 0) > 0)
    .map((node) => ({
      exclude: compileGlobs(node.exclude ?? []),
      paths: compileGlobs(node.paths ?? []),
    }));

  const unassignedFiles: string[] = [];
  for (const rawFile of candidateFiles) {
    const file = normalizePath(rawFile);
    if (!file.startsWith("apps/")) {
      continue;
    }
    if (matchesAnyGlob(file, ignoreGlobs)) {
      continue;
    }
    const owned = compiledNodes.some(
      (node) =>
        matchesAnyGlob(file, node.paths) && !matchesAnyGlob(file, node.exclude)
    );
    if (!owned) {
      unassignedFiles.push(file);
    }
  }
  unassignedFiles.sort();

  const counts = new Map<string, number>();
  for (const file of unassignedFiles) {
    const dir = featureDirOf(file);
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  const unassignedDirs = [...counts.entries()]
    .map(([dir, count]) => ({ count, dir }))
    .sort((a, b) => b.count - a.count || a.dir.localeCompare(b.dir));

  return { unassignedDirs, unassignedFiles };
};

const coveredSetOf = (
  entries: Record<string, unknown> | string[] | undefined
): Set<string> => {
  if (!entries) {
    return new Set();
  }
  if (Array.isArray(entries)) {
    return new Set(entries.filter((item) => typeof item === "string"));
  }
  const covered = new Set<string>();
  for (const [key, value] of Object.entries(entries)) {
    if (value === null || value === undefined || value === false) {
      continue;
    }
    if (Array.isArray(value) && value.length === 0) {
      continue;
    }
    covered.add(key);
  }
  return covered;
};

export const findMissingCoverage = (input: {
  coverageMap: CoverageMap | null;
  productFeatureIds: readonly string[];
  setupStepIds: readonly string[];
}): { missingFeatures: string[]; missingSetupSteps: string[] } => {
  const coveredSteps = coveredSetOf(input.coverageMap?.setupSteps);
  const coveredFeatures = coveredSetOf(input.coverageMap?.features);
  const missingSetupSteps = [...new Set(input.setupStepIds)]
    .filter((id) => !coveredSteps.has(id))
    .sort();
  const missingFeatures = [...new Set(input.productFeatureIds)]
    .filter((id) => !coveredFeatures.has(id))
    .sort();
  return { missingFeatures, missingSetupSteps };
};

const GIT_TIMEOUT_MS = 30_000;

const runGit = (root: string, args: string[]): string => {
  const res = execSyncResult(["git", "-C", root, ...args], {
    timeout: GIT_TIMEOUT_MS,
  });
  if (res.code !== 0) {
    throw new Error(
      `git ${args[0] ?? ""} failed (${res.code}): ${res.stderr.trim()}`
    );
  }
  return res.stdout.trim();
};

const listRepoSourceFiles = (
  root: string,
  dirs: readonly string[],
  extensions: readonly string[]
): string[] => {
  const res = execSyncResult(
    [
      "git",
      "-C",
      root,
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...dirs,
    ],
    { timeout: GIT_TIMEOUT_MS }
  );
  if (res.code !== 0) {
    throw new Error(`git ls-files failed (${res.code}): ${res.stderr.trim()}`);
  }
  return res.stdout
    .split("\0")
    .filter(
      (file) =>
        file.length > 0 &&
        extensions.some((ext) => file.endsWith(ext)) &&
        statSync(join(root, file), { throwIfNoEntry: false })?.isFile() === true
    );
};

export const getFloorplanCommitDelta = (
  root: string,
  archRelPath = ARCH_REL_PATH
): {
  commitsSinceFloorplan: CommitEntry[];
  lastFloorplanCommit: string | null;
} => {
  const lastSha = runGit(root, [
    "log",
    "-n",
    "1",
    "--format=%H",
    "--",
    archRelPath,
  ]);
  if (!lastSha) {
    return { commitsSinceFloorplan: [], lastFloorplanCommit: null };
  }
  const rawLog = runGit(root, [
    "log",
    "--first-parent",
    "--format=%H%x09%s",
    `${lastSha}..HEAD`,
  ]);
  if (!rawLog) {
    return { commitsSinceFloorplan: [], lastFloorplanCommit: lastSha };
  }
  const commitsSinceFloorplan = rawLog
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha = "", subject = ""] = line.split("\t");
      return { sha, subject };
    });
  return { commitsSinceFloorplan, lastFloorplanCommit: lastSha };
};

const ProductArchitectureSchema = z.object({
  ignore: z.array(z.string()).optional(),
  nodes: z.array(
    z.object({
      exclude: z.array(z.string()).optional(),
      id: z.string(),
      paths: z.array(z.string()).optional(),
    })
  ),
});

const CoverageMapSchema = z.object({
  features: z
    .union([z.array(z.string()), z.record(z.string(), z.unknown())])
    .optional(),
  setupSteps: z
    .union([z.array(z.string()), z.record(z.string(), z.unknown())])
    .optional(),
});

export const buildDriftReport = (root: string): DriftReport => {
  const archAbs = join(root, ARCH_REL_PATH);
  const arch: ProductArchitecture = ProductArchitectureSchema.parse(
    JSON.parse(readFileSync(archAbs, "utf-8"))
  );
  const { commitsSinceFloorplan, lastFloorplanCommit } =
    getFloorplanCommitDelta(root, ARCH_REL_PATH);

  const candidateFiles = listRepoSourceFiles(root, ["apps"], SOURCE_EXTENSIONS);
  const { unassignedDirs, unassignedFiles } = findUnassignedPaths(
    candidateFiles,
    arch
  );

  const coverageAbs = join(root, COVERAGE_MAP_REL_PATH);
  const coverageMapPresent = existsSync(coverageAbs);
  const coverageMap: CoverageMap | null = coverageMapPresent
    ? CoverageMapSchema.parse(JSON.parse(readFileSync(coverageAbs, "utf-8")))
    : null;

  const setupStepIds = [
    ...ALL_SETUP_PAGES.map((page) => `page:${page}`),
    ...FIXED_MAC_STEPS.map((step) => `mac-step:${step.id}`),
  ];
  const productFeatureIds = arch.nodes
    .filter((node) => (node.paths?.length ?? 0) > 0)
    .map((node) => node.id);

  const { missingFeatures, missingSetupSteps } = findMissingCoverage({
    coverageMap,
    productFeatureIds,
    setupStepIds,
  });

  return {
    architecturePath: ARCH_REL_PATH,
    commitsSinceFloorplan,
    coverageMapPath: COVERAGE_MAP_REL_PATH,
    coverageMapPresent,
    lastFloorplanCommit,
    missingFeatures,
    missingSetupSteps,
    setupCatalogCounts: {
      allPages: ALL_SETUP_PAGES.length,
      firstRunPages: SETUP_CATALOG.firstRunPages.length,
      fixedMacSteps: FIXED_MAC_STEPS.length,
      outsidePages: SETUP_CATALOG.outsidePages.length,
    },
    unassignedDirs,
    unassignedFiles,
  };
};

export const hasDrift = (report: DriftReport): boolean =>
  report.unassignedFiles.length > 0 ||
  report.missingSetupSteps.length > 0 ||
  report.missingFeatures.length > 0;

export const formatMarkdownReport = (report: DriftReport): string => {
  const lines: string[] = [
    "# E2E & Floorplan Drift Report",
    "",
    "## Floorplan Freshness",
    `- Architecture: \`${report.architecturePath}\``,
    `- Last touching commit: ${report.lastFloorplanCommit !== null && report.lastFloorplanCommit !== "" ? `\`${report.lastFloorplanCommit.slice(0, 10)}\`` : "none"}`,
    `- First-parent commits since then: **${report.commitsSinceFloorplan.length}**`,
  ];
  if (report.commitsSinceFloorplan.length > 0) {
    lines.push("");
    for (const commit of report.commitsSinceFloorplan.slice(0, 20)) {
      lines.push(`- \`${commit.sha.slice(0, 10)}\` ${commit.subject}`);
    }
    if (report.commitsSinceFloorplan.length > 20) {
      lines.push(
        `- ... and ${report.commitsSinceFloorplan.length - 20} more commits`
      );
    }
  }

  lines.push(
    "",
    "## Unassigned Source Paths (`apps/`)",
    `- Unassigned files: **${report.unassignedFiles.length}** across **${report.unassignedDirs.length}** directories`
  );
  if (report.unassignedDirs.length > 0) {
    lines.push("");
    for (const entry of report.unassignedDirs.slice(0, 25)) {
      lines.push(`- \`${entry.dir}\` (${entry.count})`);
    }
    if (report.unassignedDirs.length > 25) {
      lines.push(
        `- ... and ${report.unassignedDirs.length - 25} more directories`
      );
    }
  }

  lines.push(
    "",
    "## E2E Coverage Map",
    `- Coverage map (\`${report.coverageMapPath}\`): ${report.coverageMapPresent ? "present" : "not found"}`,
    `- Setup catalog: ${report.setupCatalogCounts.allPages} pages (${report.setupCatalogCounts.firstRunPages} first-run, ${report.setupCatalogCounts.outsidePages} outside), ${report.setupCatalogCounts.fixedMacSteps} fixed Mac steps`,
    `- Missing setup step coverage: **${report.missingSetupSteps.length}**`,
    `- Missing product feature coverage: **${report.missingFeatures.length}**`
  );
  if (report.missingSetupSteps.length > 0) {
    lines.push("", "### Missing Setup Steps");
    for (const step of report.missingSetupSteps) {
      lines.push(`- \`${step}\``);
    }
  }
  if (report.missingFeatures.length > 0) {
    lines.push("", "### Missing Product Features");
    for (const feature of report.missingFeatures) {
      lines.push(`- \`${feature}\``);
    }
  }
  return `${lines.join("\n")}\n`;
};

const USAGE = `Usage: bun scripts/e2e/drift-sweeper.ts [--json | --markdown] [--fail-on-drift] [--root <dir>]

Mechanical drift report comparing floorplan/product/architecture.json, apps/ source paths,
SETUP_CATALOG, and fixtures/e2e/coverage-map.json (if present). Exits 0 by default.`;

if (import.meta.main) {
  const { values } = parseScriptArgs({
    options: {
      "fail-on-drift": { default: false, type: "boolean" },
      json: { default: false, type: "boolean" },
      markdown: { default: false, type: "boolean" },
      root: { type: "string" },
    },
    usage: USAGE,
  });

  const root = values.root ?? DEFAULT_ROOT;
  const report = buildDriftReport(root);
  if (values.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(formatMarkdownReport(report));
  }
  if (values["fail-on-drift"] && hasDrift(report)) {
    process.exit(1);
  }
}
