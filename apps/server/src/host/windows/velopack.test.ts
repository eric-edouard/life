import { expect, test } from "bun:test";

import { runVelopackHook } from "./velopack";

// Velopack starts the exe with a hook first: only the uninstall has work, and this start is never Life's.

test("the uninstall hook takes Life out of the Run key, so nothing starts it again", async () => {
  let removed = 0;
  const remove = () => {
    removed += 1;
  };
  expect([
    await runVelopackHook(["--veloapp-uninstall"], remove),
    removed,
  ]).toEqual([true, 1]);
  // Its other hooks only let the installer's files land.
  for (const hook of [
    "--veloapp-install",
    "--veloapp-updated",
    "--veloapp-obsolete",
  ]) {
    expect([await runVelopackHook([hook], remove), removed]).toEqual([true, 1]);
  }
});

test("Life's own start is no hook", async () => {
  let removed = 0;
  const remove = () => {
    removed += 1;
  };
  expect(await runVelopackHook(["memory", "nightly"], remove)).toBe(false);
  expect(await runVelopackHook([], remove)).toBe(false);
  expect(removed).toBe(0);
});
