import { expect, test } from "bun:test";

import { createSetupReporter } from "../setup/setup-reporting";
import { isSetupCommand } from "./setup-server";
import { optionCard } from "./setup/setup-steps.js";
import { speechInstallation } from "./speech-installation";

const quietReporter = () => {
  let stored: unknown;
  return createSetupReporter({
    isFinished: () => false,
    read: () => stored,
    send: () => undefined,
    write: (value) => {
      stored = value;
    },
  });
};

test("local speech requires the bundled service and a single known model", () => {
  for (const args of [
    ["install-speech", "v3"],
    ["install-speech", "ultra"],
    ["setup-languages", '["English"]', "local"],
  ]) {
    expect(isSetupCommand(args, () => true)).toBe(true);
    expect(isSetupCommand(args, () => false)).toBe(false);
  }
  for (const args of [
    ["install-speech"],
    ["install-speech", "other"],
    ["install-speech", "ultra", "other"],
  ]) {
    expect(isSetupCommand(args, () => true)).toBe(false);
  }
});

test("Windows setup option card spaces its title from Life's pick", () => {
  const html = optionCard({
    chosen: false,
    data: "",
    pick: true,
    text: "",
    title: "The last year",
  });
  expect(html).toContain("<b>The last year <em>Life's pick</em></b>");
});

test("speech survives the request, serializes installs and reconciles only a current success", async () => {
  let local = true;
  let reconciled = 0;
  let signal: AbortSignal | undefined;
  let finish: (result: { code: number; error?: string }) => void = () =>
    undefined;
  let starts = 0;
  const job = speechInstallation(
    (_args, _input, line, abort) => {
      starts += 1;
      signal = abort;
      line("Downloading…");
      line("exit: 0");
      line("open: ignored");
      line("error: ignored");
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    quietReporter(),
    () => {
      reconciled += 1;
    },
    () => local
  );
  const start = () => job.command("install-speech", "v3");
  expect(start()).toBeUndefined();
  expect(job.status()?.line).toBe("Downloading…");
  expect(start()).toBeUndefined();
  expect(job.command("install-speech", "ultra")).toContain("Cancel");
  expect(starts).toBe(1);
  const status = job.status();
  expect(status).toBeDefined();
  if (!status) {
    throw new Error("expected speech status");
  }
  const { id } = status;
  expect(isSetupCommand(["cancel-speech", id])).toBe(true);
  job.command("cancel-speech", id);
  expect(signal?.aborted).toBe(true);
  finish({ code: 0 });
  await Promise.resolve();
  expect(job.status()?.state).toBe("cancelled");
  expect(isSetupCommand(["retry-speech", id])).toBe(true);
  job.command("retry-speech", id);
  job.command("cancel-speech", id);
  expect(signal?.aborted).toBe(false);
  finish({ code: 1, error: "Disk full" });
  await Promise.resolve();
  expect(job.status()?.line).toBe("Disk full");
  expect(job.command("retry-speech", id)).toContain("changed");
  start();
  local = false;
  finish({ code: 0 });
  await Promise.resolve();
  expect(job.status()).toBeUndefined();
  expect(start()).toContain("local");
  expect(reconciled).toBe(0);
  local = true;
  start();
  finish({ code: 0 });
  await Promise.resolve();
  expect(job.status()?.state).toBe("installed");
  expect(reconciled).toBe(1);
});

test("Windows address commands admit only status, random pick and single valid labels", () => {
  for (const args of [
    ["status"],
    ["pick"],
    ["pick", "garden"],
    ["check", "garden"],
    ["change", "garden"],
  ]) {
    expect(isSetupCommand(["web-address", ...args])).toBe(true);
  }
  for (const args of [
    ["status", "extra"],
    ["change"],
    ["own-domain", "example.org"],
    ["pick", "-a"],
    ["check", "two--words"],
    ["change", "garden.com"],
    ["pick", "name", "extra"],
  ]) {
    expect(isSetupCommand(["web-address", ...args])).toBe(false);
  }
});

test("Windows backup check command is allowlisted with zero extra arguments", () => {
  expect(isSetupCommand(["backup", "check"])).toBe(true);
  expect(isSetupCommand(["backup", "check", "extra"])).toBe(false);
});

test("the voice step's commands: only its four, each with its own words, and none that could be a flag", () => {
  for (const args of [
    ["owner-state"],
    ["owner-turns", "2026-12-22T10:00:00.000Z"],
    ["owner-clip", "00000000-0000-4000-8000-000000000001", "0"],
    ["owner-confirm", "{}"],
  ]) {
    expect(isSetupCommand(["voice", ...args])).toBe(true);
    expect(isSetupCommand(["voice", ...args, "extra"])).toBe(false);
  }
  for (const args of [
    ["owner-turns"],
    ["owner-turns", "--help"],
    ["owner-clip", "a"],
    ["owner-confirm", ""],
    ["export", "a"],
    ["constructor"],
  ]) {
    expect(isSetupCommand(["voice", ...args])).toBe(false);
  }
});
