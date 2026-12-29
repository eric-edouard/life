import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  EMBEDDED_T3_BASE,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
} from "../../core/paths";
import {
  APP_MACHINE_DIR,
  isMac,
  LOGS,
  MACHINE_DIR,
  WINDOWS,
} from "../../core/platform";
import { expand, settings } from "../../core/settings";
import { ARCHIVE } from "../../sources/archive/archived";
import { readMacVolumes } from "./storage-mac";
import { readWindowsVolumes } from "./storage-windows";

/** A volume check describes only the named roots. Never infer the contents of nested mounts. */
export function protectionStatusOf(states: string[]) {
  const known = new Set(
    states.filter((s) => s !== "unknown" && s !== "unavailable")
  );
  if (known.size > 1) return "mixed";
  if (states.every((s) => s === "unavailable")) return "unavailable";
  if (states.includes("unknown") || states.includes("unavailable"))
    return "unknown";
  return states[0] ?? "unavailable";
}

/** No path, disk identifier or native tool output crosses the owner app boundary. */
export async function readStorageProtection(staging: string) {
  const platform = WINDOWS ? "windows" : isMac ? "mac" : "unknown";
  let repository: string | undefined;
  try {
    repository = settings().backup?.repository;
  } catch {
    return { locations: {}, platform, status: "unavailable" };
  }
  const voice = join(APP_MACHINE_DIR, "voice");
  const roots = {
    agents: EMBEDDED_T3_BASE,
    archive: ARCHIVE,
    audio: join(voice, "audio"),
    ...(repository !== undefined && repository !== ""
      ? { backup: expand(repository) }
      : {}),
    data: OWNER_DATA_DIR,
    logs: LOGS,
    machine: MACHINE_DIR,
    staging,
    state: LIFE_STATE_DIR,
    temp: tmpdir(),
    voice,
  };
  const paths = Object.values(roots);
  const unsupported = () => paths.map(() => "unavailable");
  const states = await (
    WINDOWS
      ? readWindowsVolumes(paths)
      : isMac
        ? readMacVolumes(paths)
        : Promise.resolve(unsupported())
  ).catch(unsupported);
  return {
    locations: Object.fromEntries(
      Object.keys(roots).map((key, i) => [key, states[i]])
    ),
    platform,
    status: protectionStatusOf(states),
  };
}
