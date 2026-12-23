import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  readSettings,
  SETTINGS,
  settings,
  writeSettings,
} from "../../../core/settings";
import { whatsappLive } from "../../platform/whatsapp-live";
import { overviewActions } from "./overview-actions";

// What a press does when another is still under way. Every action's own effect is in `overview-page.test.ts`.

const BEFORE = readSettings();
afterEach(() => writeSettings(SETTINGS, BEFORE));

test("two sources turned on at once are both on", async () => {
  writeSettings(SETTINGS, { ...BEFORE, sources: [] });
  const press = overviewActions({
    onMutate: undefined,
    // The settings command: it writes the whole list it was given, after a while.
    run: async (args) => {
      const value = args[3] ?? "";
      await Bun.sleep(20);
      writeSettings(SETTINGS, {
        ...BEFORE,
        sources: JSON.parse(value) as unknown,
      });
      return { code: 0 };
    },
    whatsapp: undefined,
  });
  const turnOn = (integration: string) =>
    press({ integration, kind: "turn_on" }, new AbortController().signal);
  expect(
    await Promise.all([turnOn("source:gmail"), turnOn("source:voice")])
  ).toEqual([{}, {}]);
  expect(settings().sources).toEqual(["gmail", "voice"]);
});

test("WhatsApp tried again: with no archive to hold it the archive starts and the link stays down; coming back or back, nothing more is done", async () => {
  const dir = mkdtempSync(join(tmpdir(), "whatsapp-retry-"));
  const file = join(dir, "live.json");
  writeFileSync(file, JSON.stringify("sync"));
  const live = whatsappLive(
    () => Promise.resolve(),
    file,
    () => true
  );
  const restarted: string[] = [];
  let id = 0;
  const child = {
    send: (asked: { id: number }) => {
      ({ id } = asked);
    },
  };
  const press = overviewActions({
    onMutate: undefined,
    retry: (part) => {
      restarted.push(part);
      return Promise.resolve(true);
    },
    run: () => Promise.resolve({ code: 0 }),
    whatsapp: live,
  });
  const retry = () =>
    press({ kind: "retry", part: "whatsapp" }, new AbortController().signal);
  try {
    live.detached(child);
    expect(live.failure()).toBe("down");
    expect(await retry()).toEqual({});
    expect([restarted, live.failure()]).toEqual([["archive"], "down"]);

    // The archive is back, its device not yet answering.
    const archive = { send: child.send };
    live.receive({ type: "ready" }, archive);
    live.receive({ id, type: "error" }, archive);
    expect(live.failure()).toBe("down");
    expect(await retry()).toEqual({});
    expect(live.status().state).toBe("starting");
    expect(await retry()).toEqual({});
    live.receive({ id, type: "connected" }, archive);
    expect(live.status().state).toBe("connected");
    expect(await retry()).toEqual({});
    expect(restarted).toEqual(["archive"]);
  } finally {
    await live.command("pause");
    rmSync(dir, { force: true, recursive: true });
  }
});
