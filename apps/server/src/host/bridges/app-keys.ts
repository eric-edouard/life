import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { LIFE_CODE_DIR } from "../../core/paths";
import { execOk } from "../../core/proc";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Network } from "../../sources/shared/networks";
import { bridgeProgram } from "./bridge-programs";

const { BRIDGES, readYaml } = matrixService;

// A bridge that exits until he fills in his own keys (`appKeys` in `NETWORKS`): which keys are still the example's.

export const configPath = (n: Network) => join(BRIDGES, n.name, "config.yaml");

const valueAt = (c: unknown, path: string) =>
  path
    .split(".")
    .reduce<unknown>(
      (o, k) =>
        typeof o === "object" && o !== null && k in o
          ? Reflect.get(o, k)
          : undefined,
      c
    );

/** The keys still holding the example config's value (a placeholder), and whether that value is a number. */
export const pendingKeysOf = (
  paths: readonly string[],
  config: unknown,
  example: unknown
) =>
  paths
    .filter((p) => valueAt(config, p) === valueAt(example, p))
    .map((path) => ({
      isNumber: typeof valueAt(example, path) === "number",
      path,
    }));

/** Its `appKeys` still the example's: the example is the one the bridge itself writes (`-e`), so Life holds no placeholder. */
export async function pendingAppKeys(n: Network) {
  if (!n.appKeys) {
    return [];
  }
  const tmp = mkdtempSync(join(tmpdir(), "bridge-example-"));
  try {
    const example = join(tmp, "config.yaml");
    await execOk([bridgeProgram(n.name), "-c", example, "-e"], {
      cwd: tmp,
    });
    return pendingKeysOf(
      n.appKeys.paths,
      readYaml(configPath(n)),
      readYaml(example)
    );
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
}

/**
 * Life's own registration with `n`, which a release build carries (`scripts/packaging/telegram-app.ts`), by config path;
 * undefined where the build has none. Keys he put in himself are never replaced by it (`bringUpBridge`).
 */
export function carriedAppKeys(
  n: Network,
  dir = LIFE_CODE_DIR
): Record<string, string> | undefined {
  const file = join(dir, `${n.name}-app.json`);
  if (!(n.appKeys && existsSync(file))) {
    return undefined;
  }
  const app = z
    .record(z.string(), z.union([z.string(), z.number()]))
    .parse(JSON.parse(readFileSync(file, "utf-8")));
  return Object.fromEntries(
    n.appKeys.paths.map((path) => [
      path,
      String(app[path.split(".").pop() ?? path]),
    ])
  );
}

/** Life's own registration where `n` still waits for every one of its keys: whole or not at all, so it never mixes with a key of his. */
export const carriedKeysFor = (
  n: Network,
  pending: readonly { path: string }[],
  readCarried = carriedAppKeys
): Record<string, string> | undefined =>
  pending.length > 0 && pending.length === n.appKeys?.paths.length
    ? readCarried(n)
    : undefined;

/** Whether he must make keys of his own on the network's site before it can be added. */
export const takesOwnKeys = (n: Network) =>
  n.appKeys !== undefined && carriedAppKeys(n) === undefined;

/** A bridge that exits until its keys are filled in: its login can't be waited for (the one job restarts it every 10 s). */
export const needsAppKeys = async (n: Network) =>
  (await pendingAppKeys(n)).length > 0;
