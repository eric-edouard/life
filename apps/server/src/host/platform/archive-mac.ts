import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { exec } from "../../core/proc";
import type { Archived } from "../../memory/units/sources";
import { keptStores } from "../../memory/units/sources";

const REOPEN_MS = 600_000;

const openedAt = new Map<string, number>();

export const appsToOpen = (
  running: string[],
  now: number,
  opened = openedAt,
  stores: Archived[] = keptStores()
) =>
  stores
    .flatMap((s) =>
      s.store.app !== undefined && s.store.app !== "" ? [s.store.app] : []
    )
    .filter(
      (app) =>
        !running.includes(app) && now - (opened.get(app) ?? 0) >= REOPEN_MS
    );

export const keepAppsOpen = async () => {
  const apps = new Set(
    keptStores().flatMap((s) =>
      s.store.app !== undefined && s.store.app !== "" ? [s.store.app] : []
    )
  );
  for (const app of openedAt.keys()) {
    if (!apps.has(app)) {
      openedAt.delete(app);
    }
  }
  const now = clock().getTime();
  const running = (await exec(["ps", "-axco", "comm="])).stdout.split("\n");
  await Promise.all(
    appsToOpen(running, now).map(async (app) => {
      openedAt.set(app, now);
      const { code, stderr } = await exec(["open", "-g", "-j", "-a", app], {
        timeout: 5000,
      });
      log(code ? "run.error" : "run.end", {
        app,
        step: "archive.open-app",
        ...(code ? { error: stderr.trim() } : {}),
      });
    })
  );
};
