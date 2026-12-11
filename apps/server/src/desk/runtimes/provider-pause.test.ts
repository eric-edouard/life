import { afterAll, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeTurnOutcomeOf } from "./claude/claude-sdk-runtime";
import { isCodexProviderError } from "./codex/codex-app-runtime";
import { isPiProviderError } from "./pi/pi-connection";
import { isProviderFailure, providerPause } from "./provider-pause";

afterAll(() => setSystemTime());

const fileOf = () =>
  join(mkdtempSync(join(tmpdir(), "pause-")), "provider-pause.json");

test("a provider error opens a window per model, never widened while open; a good run closes it; a restart keeps it", () => {
  const at = Date.UTC(2026, 0, 1);
  setSystemTime(at);
  const file = fileOf();
  const pause = providerPause("pi", file);
  expect(pause.block("m")).toBeUndefined();
  pause.heard("m", "provider");
  expect(pause.block("m")).toContain("2026-01-01T00:00:30");
  // Runs that started before the window fail together: no doubling while it is open.
  pause.heard("m", "provider");
  expect(pause.block("m")).toContain("2026-01-01T00:00:30");
  // Another model, and another runtime on the same model, are not paused.
  expect(pause.block("other")).toBeUndefined();
  expect(providerPause("codex", file).block("m")).toBeUndefined();
  setSystemTime(at + 31_000);
  expect(pause.block("m")).toBeUndefined();
  pause.heard("m", "provider");
  // Read again from disk, as after a restart: the second window doubles.
  expect(providerPause("pi", file).block("m")).toContain("2026-01-01T00:01:31");
  pause.heard("m", "other");
  expect(pause.block("m")).toContain("2026-01-01T00:01:31");
  pause.heard("m", "ok");
  expect(pause.block("m")).toBeUndefined();
  pause.heard(null, "provider");
  expect(pause.block(null)).toContain("2026-01-01T00:01:01");
});

test("only the provider's failures count: by status first (a 429 is a rate limit), else by words (bug C)", () => {
  expect(isProviderFailure(429, "context length exceeded")).toBe(true);
  expect(isProviderFailure(503)).toBe(true);
  expect(isProviderFailure(400, "rate limit")).toBe(false);
  expect(isProviderFailure(413)).toBe(false);
  expect(isProviderFailure(undefined, "fetch failed")).toBe(true);
  expect(isProviderFailure(undefined, "prompt is too long")).toBe(false);
  expect(isPiProviderError("429 Too Many Requests")).toBe(true);
  expect(isPiProviderError("400 status code (no body)")).toBe(false);
  expect(isPiProviderError("Request failed with status code 502")).toBe(true);
  expect(isCodexProviderError("rateLimitExceeded")).toBe(true);
  expect(isCodexProviderError("contextWindowExceeded")).toBe(false);
  expect(isCodexProviderError("badRequest")).toBe(false);
  expect(
    isCodexProviderError({
      responseStreamDisconnected: { httpStatusCode: null },
    })
  ).toBe(true);
  expect(
    isCodexProviderError({ httpConnectionFailed: { httpStatusCode: 400 } })
  ).toBe(false);
  expect(isCodexProviderError(null)).toBe(false);
});

test("a frozen copy's pause still clears after its real duration: it runs on the Mac's time, never the frozen clock", () => {
  const script = `
    const { clock } = require("../../core/clock");
    const pause = require("./provider-pause").providerPause("pi", ${JSON.stringify(fileOf())});
    pause.heard("m", "provider");
    const armed = pause.block("m") !== undefined;
    const at = new Date().getTime();
    Date.now = () => at + 31_000;
    console.log(JSON.stringify([clock().toISOString(), armed, pause.block("m")]));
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

test("Claude: an overload or an API end is its provider's, a max-turns end is not; an error it recovered from is forgotten (R2)", () => {
  const failed = (terminal_reason?: string) =>
    ({
      errors: ["x"],
      subtype: "error_during_execution",
      terminal_reason,
    }) as never;
  const heard = { first: null, last: null };
  expect(
    claudeTurnOutcomeOf(failed(), { ...heard, apiError: "overloaded" })
      .isProviderError
  ).toBe(true);
  expect(claudeTurnOutcomeOf(failed("api_error"), heard).isProviderError).toBe(
    true
  );
  expect(claudeTurnOutcomeOf(failed("max_turns"), heard).isProviderError).toBe(
    false
  );
  expect(
    claudeTurnOutcomeOf(failed(), { ...heard, apiError: "invalid_request" })
      .isProviderError
  ).toBe(false);
});
