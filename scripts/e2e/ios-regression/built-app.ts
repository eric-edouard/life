import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { exec } from "@life/server/src/core/proc";
import { z } from "zod";

import { parseScriptArgs } from "../../shared/script-cli";

// Inspects and compares two built iPhone `.app` bundles: Info.plist (device family, background modes, usage strings),
// entitlements, embedded extensions and Watch app, and linked frameworks.

const INSPECT_TIMEOUT_MS = 30_000;
const jsonRecordSchema = z.record(z.string(), z.unknown());

export type CmdRunner = (
  cmd: string[],
  opts?: { stdin?: string; timeout?: number }
) => Promise<{ code: number; stderr: string; stdout: string }>;

export interface ExtensionInfo {
  deviceFamily: number[];
  entitlements: Record<string, unknown>;
  extensionPoint: string;
  name: string;
  signed: boolean;
}

export interface WatchAppInfo {
  bundleId: string;
  deviceFamily: number[];
  name: string;
}

export interface BuiltAppInspection {
  backgroundModes: string[];
  deviceFamily: number[];
  embeddedFrameworks: string[];
  entitlements: Record<string, unknown>;
  extensions: ExtensionInfo[];
  linkedFrameworks: string[];
  signed: boolean;
  usageDescriptions: Record<string, string>;
  watchApps: WatchAppInfo[];
}

export interface AppDiffEntry {
  after: unknown;
  before: unknown;
  item: string;
  section: string;
}

const defaultRun: CmdRunner = async (cmd, opts) => {
  if (opts?.stdin !== undefined) {
    const proc = Bun.spawn(cmd, {
      stderr: "pipe",
      stdin: Buffer.from(opts.stdin),
      stdout: "pipe",
    });
    const timer = setTimeout(
      () => proc.kill(),
      opts.timeout ?? INSPECT_TIMEOUT_MS
    );
    try {
      const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { code, stderr, stdout };
    } finally {
      clearTimeout(timer);
    }
  }
  return await exec(cmd, { timeout: opts?.timeout ?? INSPECT_TIMEOUT_MS });
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringValue = (value: unknown): string =>
  typeof value === "string" ? value : "";

const readPlistJson = async (
  plistPath: string,
  run: CmdRunner
): Promise<Record<string, unknown>> => {
  const res = await run(["plutil", "-convert", "json", "-o", "-", plistPath], {
    timeout: INSPECT_TIMEOUT_MS,
  });
  if (res.code !== 0) {
    throw new Error(`plutil failed on ${plistPath}: ${res.stderr.trim()}`);
  }
  return jsonRecordSchema.parse(JSON.parse(res.stdout));
};

const sortKeys = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, isRecord(v) ? sortKeys(v) : v])
  );

const readEntitlements = async (
  bundlePath: string,
  run: CmdRunner
): Promise<{ entitlements: Record<string, unknown>; signed: boolean }> => {
  const res = await run(
    ["codesign", "-d", "--entitlements", "-", "--xml", bundlePath],
    { timeout: INSPECT_TIMEOUT_MS }
  );
  if (res.code !== 0) {
    if (res.stderr.includes("not signed at all")) {
      return { entitlements: {}, signed: false };
    }
    throw new Error(`codesign failed on ${bundlePath}: ${res.stderr.trim()}`);
  }
  const xmlStart = res.stdout.indexOf("<?xml");
  if (xmlStart === -1) {
    return { entitlements: {}, signed: true };
  }
  const xml = res.stdout.slice(xmlStart);
  const converted = await run(["plutil", "-convert", "json", "-o", "-", "-"], {
    stdin: xml,
    timeout: INSPECT_TIMEOUT_MS,
  });
  if (converted.code !== 0) {
    throw new Error(
      `plutil failed on entitlements of ${bundlePath}: ${converted.stderr.trim()}`
    );
  }
  return {
    entitlements: sortKeys(
      jsonRecordSchema.parse(JSON.parse(converted.stdout))
    ),
    signed: true,
  };
};

const numberArray = (value: unknown): number[] =>
  Array.isArray(value)
    ? value
        .map(Number)
        .filter((n) => !Number.isNaN(n))
        .sort((a, b) => a - b)
    : [];

const stringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.map(String).sort((a, b) => a.localeCompare(b))
    : [];

const readLinkedFrameworks = async (
  binaryPath: string,
  run: CmdRunner
): Promise<string[]> => {
  const res = await run(["otool", "-L", binaryPath], {
    timeout: INSPECT_TIMEOUT_MS,
  });
  if (res.code !== 0) {
    throw new Error(`otool -L failed on ${binaryPath}: ${res.stderr.trim()}`);
  }
  const libs = new Set<string>();
  for (const line of res.stdout.split("\n").slice(1)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const stripped = trimmed.replace(/\s+\(compatibility version .*$/u, "");
    libs.add(stripped);
  }
  return [...libs].sort((a, b) => a.localeCompare(b));
};

/** Inspects a built `.app` bundle on disk. */
export const inspectBuiltApp = async (
  appPath: string,
  run: CmdRunner = defaultRun
): Promise<BuiltAppInspection> => {
  const plistPath = join(appPath, "Info.plist");
  if (!existsSync(plistPath)) {
    throw new Error(`Missing Info.plist in ${appPath}`);
  }
  const plist = await readPlistJson(plistPath, run);
  const executable = stringValue(plist.CFBundleExecutable);
  if (!executable) {
    throw new Error(`Missing CFBundleExecutable in ${plistPath}`);
  }

  const usageDescriptions: Record<string, string> = {};
  for (const [key, value] of Object.entries(plist).sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    if (key.endsWith("UsageDescription")) {
      usageDescriptions[key] = stringValue(value);
    }
  }

  const [{ entitlements, signed }, linkedFrameworks] = await Promise.all([
    readEntitlements(appPath, run),
    readLinkedFrameworks(join(appPath, executable), run),
  ]);

  const pluginsDir = join(appPath, "PlugIns");
  const extensions: ExtensionInfo[] = [];
  if (existsSync(pluginsDir)) {
    const appexes = readdirSync(pluginsDir)
      .filter((name) => name.endsWith(".appex"))
      .sort((a, b) => a.localeCompare(b));
    for (const name of appexes) {
      const extPath = join(pluginsDir, name);
      const extPlist = await readPlistJson(join(extPath, "Info.plist"), run);
      const extEnt = await readEntitlements(extPath, run);
      const nsExt = isRecord(extPlist.NSExtension)
        ? extPlist.NSExtension
        : undefined;
      extensions.push({
        deviceFamily: numberArray(extPlist.UIDeviceFamily),
        entitlements: extEnt.entitlements,
        extensionPoint: stringValue(nsExt?.NSExtensionPointIdentifier),
        name,
        signed: extEnt.signed,
      });
    }
  }

  const watchDir = join(appPath, "Watch");
  const watchApps: WatchAppInfo[] = [];
  if (existsSync(watchDir)) {
    const apps = readdirSync(watchDir)
      .filter((name) => name.endsWith(".app"))
      .sort((a, b) => a.localeCompare(b));
    for (const name of apps) {
      const wPlist = await readPlistJson(
        join(watchDir, name, "Info.plist"),
        run
      );
      watchApps.push({
        bundleId: stringValue(wPlist.CFBundleIdentifier),
        deviceFamily: numberArray(wPlist.UIDeviceFamily),
        name,
      });
    }
  }

  const frameworksDir = join(appPath, "Frameworks");
  const embeddedFrameworks = existsSync(frameworksDir)
    ? readdirSync(frameworksDir).sort((a, b) => a.localeCompare(b))
    : [];

  return {
    backgroundModes: stringArray(plist.UIBackgroundModes),
    deviceFamily: numberArray(plist.UIDeviceFamily),
    embeddedFrameworks,
    entitlements,
    extensions,
    linkedFrameworks,
    signed,
    usageDescriptions,
    watchApps,
  };
};

const equalJson = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const diffRecord = (
  section: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  diffs: AppDiffEntry[]
) => {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of [...keys].sort((a, b) => a.localeCompare(b))) {
    if (!equalJson(before[key], after[key])) {
      diffs.push({
        after: after[key],
        before: before[key],
        item: key,
        section,
      });
    }
  }
};

const diffNamedList = <T extends { name: string }>(
  section: string,
  before: readonly T[],
  after: readonly T[],
  diffs: AppDiffEntry[]
) => {
  const beforeMap = new Map(before.map((item) => [item.name, item]));
  const afterMap = new Map(after.map((item) => [item.name, item]));
  const names = new Set([...beforeMap.keys(), ...afterMap.keys()]);
  for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
    const b = beforeMap.get(name);
    const a = afterMap.get(name);
    if (!equalJson(b, a)) {
      diffs.push({ after: a, before: b, item: name, section });
    }
  }
};

/** Returns every structural difference between two built iPhone `.app` inspections. */
export const diffBuiltApps = (
  before: BuiltAppInspection,
  after: BuiltAppInspection
): AppDiffEntry[] => {
  const diffs: AppDiffEntry[] = [];
  if (!equalJson(before.deviceFamily, after.deviceFamily)) {
    diffs.push({
      after: after.deviceFamily,
      before: before.deviceFamily,
      item: "UIDeviceFamily",
      section: "Info.plist",
    });
  }
  if (!equalJson(before.backgroundModes, after.backgroundModes)) {
    diffs.push({
      after: after.backgroundModes,
      before: before.backgroundModes,
      item: "UIBackgroundModes",
      section: "Info.plist",
    });
  }
  diffRecord(
    "Info.plist usage strings",
    before.usageDescriptions,
    after.usageDescriptions,
    diffs
  );
  if (before.signed !== after.signed) {
    diffs.push({
      after: after.signed,
      before: before.signed,
      item: "signed",
      section: "Entitlements",
    });
  }
  diffRecord("Entitlements", before.entitlements, after.entitlements, diffs);
  diffNamedList(
    "Embedded extensions",
    before.extensions,
    after.extensions,
    diffs
  );
  diffNamedList("Watch app", before.watchApps, after.watchApps, diffs);
  if (!equalJson(before.linkedFrameworks, after.linkedFrameworks)) {
    const beforeSet = new Set(before.linkedFrameworks);
    const afterSet = new Set(after.linkedFrameworks);
    for (const lib of before.linkedFrameworks) {
      if (!afterSet.has(lib)) {
        diffs.push({
          after: undefined,
          before: lib,
          item: lib,
          section: "Linked frameworks",
        });
      }
    }
    for (const lib of after.linkedFrameworks) {
      if (!beforeSet.has(lib)) {
        diffs.push({
          after: lib,
          before: undefined,
          item: lib,
          section: "Linked frameworks",
        });
      }
    }
  }
  if (!equalJson(before.embeddedFrameworks, after.embeddedFrameworks)) {
    diffs.push({
      after: after.embeddedFrameworks,
      before: before.embeddedFrameworks,
      item: "Frameworks/",
      section: "Embedded frameworks",
    });
  }
  return diffs;
};

/** Formats built-app differences for terminal and markdown report output. */
export const formatAppDiff = (diffs: readonly AppDiffEntry[]): string => {
  if (diffs.length === 0) {
    return "No differences in built iPhone app.";
  }
  return diffs
    .map(
      (d) =>
        `- [${d.section}] ${d.item}: before=${JSON.stringify(d.before)} after=${JSON.stringify(d.after)}`
    )
    .join("\n");
};

if (import.meta.main) {
  const { positionals } = parseScriptArgs({
    allowPositionals: true,
    usage:
      "Usage: bun scripts/e2e/ios-regression/built-app.ts <before.app> <after.app>",
  });
  const [beforePath, afterPath] = positionals;
  if (
    beforePath === undefined ||
    beforePath === "" ||
    afterPath === undefined ||
    afterPath === ""
  ) {
    process.stderr.write(
      "Usage: bun scripts/e2e/ios-regression/built-app.ts <before.app> <after.app>\n"
    );
    process.exit(2);
  }
  const [before, after] = await Promise.all([
    inspectBuiltApp(beforePath),
    inspectBuiltApp(afterPath),
  ]);
  const diffs = diffBuiltApps(before, after);
  process.stdout.write(`${formatAppDiff(diffs)}\n`);
  process.exit(diffs.length === 0 ? 0 : 1);
}
