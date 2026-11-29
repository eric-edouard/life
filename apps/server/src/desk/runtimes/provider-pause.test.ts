import { afterAll, expect, setSystemTime, test } from "bun:test";
import { providerPause } from "./provider-pause";

afterAll(() => setSystemTime());

test("each provider error doubles the pause on background turns; a good run lifts it", () => {
  const at = Date.UTC(2026, 0, 1);
  setSystemTime(at);
  const pause = providerPause();
  expect(pause.block()).toBeUndefined();
  pause.heard(true);
  expect(pause.block()).toContain("2026-01-01T00:00:30");
  pause.heard(true);
  expect(pause.block()).toContain("2026-01-01T00:01:00");
  setSystemTime(at + 61_000);
  expect(pause.block()).toBeUndefined();
  pause.heard(true);
  expect(pause.block()).toContain("2026-01-01T00:03:01");
  pause.heard(false);
  expect(pause.block()).toBeUndefined();
  pause.heard(true);
  expect(pause.block()).toContain("2026-01-01T00:01:31");
});

test("a frozen copy's pause still clears after its real duration: it runs on the Mac's time, never the frozen clock", () => {
  const script = `
    const { clock } = require("../../core/clock");
    const pause = require("./provider-pause").providerPause();
    pause.heard(true);
    const armed = pause.block() !== undefined;
    const at = Date.now();
    Date.now = () => at + 31_000;
    console.log(JSON.stringify([clock().toISOString(), armed, pause.block()]));
  `;
  const run = Bun.spawnSync(["bun", "-e", script], {
    cwd: import.meta.dir,
    env: { ...process.env, LIFE_NOW: "2026-03-01T09:30:00.000Z" },
  });
  expect(JSON.parse(run.stdout.toString())).toEqual([
    "2026-03-01T09:30:00.000Z",
    true,
    null,
  ]);
});
