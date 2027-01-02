import { describe, expect, test } from "bun:test";

import {
  clearSpeechRecord,
  readSpeechRecord,
} from "../platform/speech-install";
import { speechPaths } from "../platform/speech-windows";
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
    ["setup-languages", '["Thai"]', "hybrid"],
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
    undefined,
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

test("the unsaved key and its I saved it are setup's, with nothing after them", () => {
  for (const verb of ["unsaved-key", "key-saved"]) {
    expect(isSetupCommand(["backup", verb])).toBe(true);
    expect(isSetupCommand(["backup", verb, "extra"])).toBe(false);
  }
});

test("a backup may wait for the phone paired next, and takes no other flag", () => {
  expect(isSetupCommand(["backup", "start", "G:\\Drive"])).toBe(true);
  for (const [args, allowed] of [
    [["start", "G:\\Drive", "--until-paired"], true],
    [["start", "G:\\Drive", "--other"], false],
    [["start", "", "--until-paired"], false],
    [["folders", "x", "--until-paired"], false],
  ] as const) {
    expect(isSetupCommand(["backup", ...args])).toBe(allowed);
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

describe("voice recognition follows the choice of cloud transcription", () => {
  const bench = () => {
    const b = {
      ends: [] as ((result: { code: number; error?: string }) => void)[],
      installed: false,
      now: 0,
      opened: 0,
      reconciled: 0,
      saved: undefined as "ultra" | "v3" | undefined,
      signals: [] as (AbortSignal | undefined)[],
      started: [] as string[],
      transcriber: "mai" as "local" | "mai",
    };
    const job = speechInstallation(
      (args, _input, _line, signal) => {
        b.started.push(args[1] ?? "");
        b.signals.push(signal);
        return new Promise((resolve) => {
          b.ends.push(resolve);
        });
      },
      quietReporter(),
      () => {
        b.reconciled += 1;
      },
      () => {
        b.opened += 1;
      },
      () => b.transcriber === "local",
      {
        isInstalled: () => b.installed,
        isWanted: () => b.transcriber === "mai",
      },
      () => b.now,
      () => b.saved
    );
    const end = async (result: { code: number; error?: string }) => {
      b.ends.at(-1)?.(result);
      await Bun.sleep(0);
    };
    return { b, end, job };
  };

  test("it installs by itself, once, and tells the supervisor when it is there", async () => {
    const { b, end, job } = bench();
    job.keepSpeech();
    job.keepSpeech();
    expect(b.started).toEqual(["recognition"]);
    expect(job.status()?.line).toBe("Preparing voice recognition…");
    b.installed = true;
    await end({ code: 0 });
    expect(b.reconciled).toBe(1);
    expect(job.status()).toMatchObject({
      line: "Voice recognition installed.",
      state: "installed",
    });
    job.keepSpeech();
    expect(b.started).toHaveLength(1);
  });

  test("a failed download is tried again later and later, and at once when he asks", async () => {
    const { b, end, job } = bench();
    const wait = async (minutes: number) => {
      await end({ code: 1, error: "No connection" });
      expect(job.status()).toMatchObject({
        line: "No connection",
        state: "failed",
      });
      const tries = b.started.length;
      b.now += (minutes - 1) * 60_000;
      job.keepSpeech();
      expect(b.started).toHaveLength(tries);
      b.now += 60_000;
      job.keepSpeech();
      expect(b.started).toHaveLength(tries + 1);
    };
    job.keepSpeech();
    await wait(5);
    await wait(10);
    await wait(20);
    await end({ code: 1 });
    expect(job.command("retry-speech", job.status()?.id ?? "")).toBeUndefined();
    expect(b.started).toHaveLength(5);
  });

  test("one he cancelled stays off until he retries or chooses cloud transcription again", async () => {
    const { b, end, job } = bench();
    job.keepSpeech();
    job.command("cancel-speech", job.status()?.id ?? "");
    expect(b.signals[0]?.aborted).toBe(true);
    await end({ code: 1 });
    expect(job.status()?.state).toBe("cancelled");
    b.now += 24 * 3_600_000;
    job.keepSpeech();
    expect(b.started).toHaveLength(1);
    job.choseCloud();
    job.keepSpeech();
    expect(b.started).toHaveLength(2);
    // Choosing it once more never cuts the download under way.
    job.choseCloud();
    expect(b.signals[1]?.aborted).toBe(false);
  });

  test("local speech chosen while it downloads waits for it to stop, and the other way round", async () => {
    const { b, end, job } = bench();
    job.keepSpeech();
    b.transcriber = "local";
    expect(job.command("install-speech", "ultra")).toBeUndefined();
    expect(b.signals[0]?.aborted).toBe(true);
    expect(b.started).toEqual(["recognition"]);
    expect(job.status()).toMatchObject({ model: "ultra", state: "running" });
    await end({ code: 1 });
    expect(b.started).toEqual(["recognition", "ultra"]);
    job.keepSpeech();
    expect(b.signals[1]?.aborted).toBe(false);

    b.transcriber = "mai";
    job.choseCloud();
    expect(b.signals[1]?.aborted).toBe(true);
    job.keepSpeech();
    expect(b.started).toHaveLength(2);
    await end({ code: 1 });
    job.keepSpeech();
    expect(b.started).toEqual(["recognition", "ultra", "recognition"]);
  });

  test("teach-voice-while-installing: an install is on record from the moment it is asked for", () => {
    const { home } = speechPaths();
    clearSpeechRecord(home);
    const job = speechInstallation(
      () => Promise.withResolvers<never>().promise,
      quietReporter(),
      undefined,
      undefined,
      () => true
    );
    expect(job.command("install-speech", "ultra")).toBeUndefined();
    expect(readSpeechRecord(home)).toMatchObject({
      line: "Preparing local speech…",
      state: "installing",
    });
    clearSpeechRecord(home);
  });

  const updated = () => {
    const at = bench();
    at.b.transcriber = "local";
    at.b.saved = "ultra";
    return at;
  };

  test("windows-speech-recheck: an update's check of the saved model runs by itself, once at a time, and transcription resumes", async () => {
    const { b, end, job } = updated();
    job.keepSpeech();
    job.keepSpeech();
    expect(b.started).toEqual(["ultra"]);
    expect(job.command("install-speech", "ultra")).toBeUndefined();
    expect(b.started).toHaveLength(1);
    b.saved = undefined;
    await end({ code: 0 });
    expect(job.status()?.state).toBe("installed");
    expect(b.reconciled).toBe(1);
    job.keepSpeech();
    expect(b.started).toHaveLength(1);
    expect(b.opened).toBe(0);
  });

  test("windows-speech-recheck: a failed check opens Languages once, with its reason and his retry", async () => {
    const { b, end, job } = updated();
    job.keepSpeech();
    expect(b.opened).toBe(0);
    await end({ code: 1, error: "Not enough space" });
    expect(b.opened).toBe(1);
    expect(job.status()).toMatchObject({
      line: "Not enough space",
      state: "failed",
    });
    b.now += 24 * 3_600_000;
    job.keepSpeech();
    expect(b.started).toHaveLength(1);
    // His own retry is on the page already: failing again opens no second one.
    expect(job.command("retry-speech", job.status()?.id ?? "")).toBeUndefined();
    await end({ code: 1 });
    expect(b.started).toHaveLength(2);
    expect(b.opened).toBe(1);
  });

  test("windows-speech-recheck: quitting halfway opens nothing, and the next start checks again", async () => {
    const { b, end, job } = updated();
    job.keepSpeech();
    job.cancel();
    await end({ code: 1 });
    expect(job.status()?.state).toBe("cancelled");
    job.keepSpeech();
    expect(b.started).toHaveLength(1);
    expect(b.opened).toBe(0);
    const next = updated();
    next.job.keepSpeech();
    expect(next.b.started).toEqual(["ultra"]);
  });

  test("windows-speech-recheck: another model he picks meanwhile replaces the check", async () => {
    const { b, end, job } = updated();
    job.keepSpeech();
    expect(job.command("install-speech", "v3")).toBeUndefined();
    expect(b.signals[0]?.aborted).toBe(true);
    await end({ code: 1 });
    expect(b.started).toEqual(["ultra", "v3"]);
    expect(b.opened).toBe(0);
  });

  test("windows-speech-recheck: on cloud transcription the saved local model is left alone", () => {
    const { b, job } = updated();
    b.transcriber = "mai";
    b.installed = true;
    job.keepSpeech();
    expect(b.started).toEqual([]);
    expect(b.opened).toBe(0);
  });

  test("a choice that can't be read never stops the supervisor", () => {
    const job = speechInstallation(
      () => Promise.resolve({ code: 0 }),
      quietReporter(),
      undefined,
      undefined,
      () => false,
      {
        isInstalled: () => false,
        isWanted: () => {
          throw new Error("unreadable settings");
        },
      }
    );
    expect(() => job.keepSpeech()).not.toThrow();
  });
});
