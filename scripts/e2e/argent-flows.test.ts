import { describe, expect, test as it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { YAML } from "bun";
import { z } from "zod";

const E2E_DIR = join(LIFE_CODE_DIR, ".argent/e2e");
const SUITE_CONFIG_PATH = join(E2E_DIR, "suite.config.yaml");

const GOLDEN_FLOWS = [
  "onboarding-mac",
  "onboarding-windows",
  "onboarding-phone",
  "core-question",
  "core-reply",
  "core-promise",
  "core-delegate",
  "safety-privacy",
  "pendant-free-and-zdr",
  "plugins-and-peers",
] as const;

const PLATFORMS = ["ios", "android", "chromium", "vega", "macos"] as const;
const DIRECTIVES = new Set([
  "launch",
  "tap",
  "long-press",
  "swipe",
  "type",
  "scroll-to",
  "pinch",
  "rotate",
  "fold",
  "system-settings",
  "await",
  "assert",
  "wait",
  "snapshot",
  "run",
  "script",
  "when",
  "echo",
  "tool",
]);

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const URL_PATTERN = /\b(?:https?|wss?):\/\/([^\s/"'<>]+)/giu;

const platformSchema = z.enum(PLATFORMS);

const suiteConfigSchema = z.strictObject({
  continueOnFailure: z.boolean().optional(),
  tests: z.array(z.string().regex(/^[A-Za-z0-9_-]+$/u)).min(1),
});

const requiresSchema = z
  .strictObject({
    platform: z
      .union([platformSchema, z.array(platformSchema).min(1)])
      .optional(),
    runtimeKind: z.enum(["mobile", "tv"]).optional(),
  })
  .refine(
    (value) => value.platform !== undefined || value.runtimeKind !== undefined,
    { message: "requires must declare platform or runtimeKind" }
  );

const stepSchema: z.ZodType<Record<string, unknown>> = z.lazy(() =>
  z.record(z.string(), z.unknown()).superRefine((step, ctx) => {
    const keys = Object.keys(step);
    if ("when" in step) {
      if (keys.some((key) => key !== "when" && key !== "steps")) {
        ctx.addIssue({
          code: "custom",
          message: `unexpected keys alongside when: ${keys.join(", ")}`,
        });
      }
      const nested = z.array(stepSchema).min(1).safeParse(step.steps);
      if (!nested.success) {
        ctx.addIssue({
          code: "custom",
          message: "when step must have a non-empty steps array",
        });
      }
      return;
    }
    if (keys.length !== 1 || !DIRECTIVES.has(keys[0] ?? "")) {
      ctx.addIssue({
        code: "custom",
        message: `step must have one valid argent directive, got: ${keys.join(", ")}`,
      });
    }
  })
);

const flowSchema = z.strictObject({
  version: z.union([z.literal(1), z.literal(2)]).optional(),
  executionPrerequisite: z.string().min(1).optional(),
  requires: requiresSchema,
  vars: z.record(z.string(), z.string()).optional(),
  steps: z.array(stepSchema).min(1),
  shutdown: z.array(stepSchema).optional(),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const requiredPlatformsOf = (
  platform: z.infer<typeof requiresSchema>["platform"]
): (typeof PLATFORMS)[number][] => {
  if (platform === undefined) {
    return [];
  }
  return Array.isArray(platform) ? platform : [platform];
};

const launchCoversPlatforms = (
  launch: unknown,
  platforms: (typeof PLATFORMS)[number][]
): boolean => {
  if (typeof launch === "string") {
    return launch.length > 0;
  }
  if (!isRecord(launch)) {
    return false;
  }
  return platforms.every(
    (platform) =>
      launch[platform] !== undefined ||
      (platform !== "chromium" && launch.native !== undefined)
  );
};

const walkSteps = (
  steps: Record<string, unknown>[]
): Record<string, unknown>[] =>
  steps.flatMap((step) =>
    Array.isArray(step.steps)
      ? [step, ...walkSteps(step.steps.filter(isRecord))]
      : [step]
  );

const danglingRefsIn = (
  flowPath: string,
  steps: Record<string, unknown>[]
): string[] => {
  const dir = dirname(flowPath);
  const missing: string[] = [];
  for (const step of walkSteps(steps)) {
    if (typeof step.run === "string") {
      const target = step.run.endsWith(".yaml") ? step.run : `${step.run}.yaml`;
      if (!existsSync(resolve(dir, target))) {
        missing.push(`run:${step.run}`);
      }
    }
    if (isRecord(step.script) && typeof step.script.path === "string") {
      if (!existsSync(resolve(dir, step.script.path))) {
        missing.push(`script:${step.script.path}`);
      }
    }
  }
  return missing;
};

const nonLoopbackUrlsIn = (text: string): string[] => {
  const bad: string[] = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    const rawHost = (match[1] ?? "").replace(/:\d+$/u, "").toLowerCase();
    const host =
      rawHost.startsWith("[") && rawHost.endsWith("]")
        ? rawHost.slice(1, -1)
        : rawHost;
    if (!LOOPBACK_HOSTS.has(host)) {
      bad.push(match[0]);
    }
  }
  return bad;
};

describe("argent E2E golden flows", () => {
  it("suite.config.yaml lists all 10 Golden Flows and every listed test exists on disk", () => {
    expect(existsSync(SUITE_CONFIG_PATH)).toBe(true);
    const raw = readFileSync(SUITE_CONFIG_PATH, "utf-8");
    expect(nonLoopbackUrlsIn(raw)).toStrictEqual([]);

    const suite = suiteConfigSchema.parse(YAML.parse(raw));
    expect(new Set(suite.tests).size).toBe(suite.tests.length);
    for (const name of GOLDEN_FLOWS) {
      expect(suite.tests).toContain(name);
    }
    for (const name of suite.tests) {
      expect(existsSync(join(E2E_DIR, `${name}.yaml`))).toBe(true);
    }

    const yamlFiles = readdirSync(E2E_DIR)
      .filter((file) => file.endsWith(".yaml") && file !== "suite.config.yaml")
      .map((file) => file.slice(0, -".yaml".length))
      .toSorted();
    expect(yamlFiles).toStrictEqual(suite.tests.toSorted());
  });

  it("every flow has valid requires, steps, launch targets, no dangling refs, and loopback-only URLs", () => {
    const suite = suiteConfigSchema.parse(
      YAML.parse(readFileSync(SUITE_CONFIG_PATH, "utf-8"))
    );
    for (const name of suite.tests) {
      const flowPath = join(E2E_DIR, `${name}.yaml`);
      const raw = readFileSync(flowPath, "utf-8");
      const flow = flowSchema.parse(YAML.parse(raw));
      const allSteps = [...flow.steps, ...(flow.shutdown ?? [])];

      const firstAction = flow.steps.find(
        (step) =>
          !("echo" in step || "script" in step || "system-settings" in step)
      );
      expect(firstAction, `${name}: first action must be launch`).toBeDefined();
      expect(
        firstAction && "launch" in firstAction,
        `${name}: standalone golden flow must start with launch`
      ).toBe(true);
      expect(
        launchCoversPlatforms(
          firstAction?.launch,
          requiredPlatformsOf(flow.requires.platform)
        ),
        `${name}: launch must cover every requires.platform target`
      ).toBe(true);
      expect(
        danglingRefsIn(flowPath, allSteps),
        `${name}: dangling fragment or script references`
      ).toStrictEqual([]);
      expect(
        nonLoopbackUrlsIn(raw),
        `${name}: non-loopback URLs`
      ).toStrictEqual([]);
    }
  });

  it("helpers reject dangling fragment/script refs and non-loopback URLs", () => {
    const samplePath = join(E2E_DIR, "onboarding-mac.yaml");
    expect(
      danglingRefsIn(samplePath, [
        { run: "missing-fragment" },
        { script: { path: "./missing-helper.ts" } },
      ])
    ).toStrictEqual(["run:missing-fragment", "script:./missing-helper.ts"]);
    expect(
      nonLoopbackUrlsIn(
        "http://127.0.0.1:4173/setup http://localhost:8080 https://example.com/hook"
      )
    ).toStrictEqual(["https://example.com"]);
  });
});
