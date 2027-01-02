import { afterEach, describe, expect, jest, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_STATE_DIR } from "../../core/paths";
import { readSettings, setSettings } from "../../core/settings";
import {
  createSetupReporter,
  STALL_MS,
  setupCaptureOf,
  setupCommandOf,
} from "./setup-reporting";

// Setup's progress report (`reporting.setup`): fixed words and numbers alone, only while setup is unfinished and the switch
// is on, a stall said once at 2 minutes of silence and then every 10.

afterEach((): void => {
  jest.useRealTimers();
});

interface Sent {
  event: string;
  properties: Record<string, unknown>;
}

/** A reporter over a fake settings value, clock and network. */
const fakeReporter = (opts: {
  finished?: boolean;
  firstStallMs?: number;
  everyStallMs?: number;
  stored?: unknown;
}) => {
  const sent: Sent[] = [];
  const state = { finished: opts.finished ?? false, stored: opts.stored };
  const reporter = createSetupReporter({
    everyStallMs: opts.everyStallMs ?? 60_000,
    firstStallMs: opts.firstStallMs ?? 60_000,
    isFinished: () => state.finished,
    now: () => 1_000_000,
    read: () => state.stored,
    send: (payload) => {
      sent.push(payload);
    },
    write: (value) => {
      state.stored = value;
    },
  });
  const enable = () => {
    state.stored = [crypto.randomUUID(), 1_000_000];
    reporter.started();
  };
  return { enable, reporter, sent, state };
};

const FIXED = new Set([
  "$app_version",
  "$geoip_disable",
  "$ip",
  "$process_person_profile",
  "command",
  "distinct_id",
  "error",
  "exit_code",
  "outcome",
  "platform",
  "seconds",
  "stage",
  "step",
]);
const isFixedValue = (key: string, value: unknown) =>
  typeof value === "number" ||
  typeof value === "boolean" ||
  (typeof value === "string" &&
    (key === "distinct_id" || key === "$app_version" || key === "$ip"
      ? true
      : /^[a-z0-9_-]{1,32}$/u.test(value)));

describe("setup reporting", () => {
  test("payloads carry only fixed fields: enums, whole numbers, the release and the switch's ID", () => {
    const { enable, reporter, sent } = fakeReporter({});
    enable();
    reporter.step("computer");
    const run = reporter.command([
      "init",
      "--name",
      "Avery Example",
      "--email",
      "avery@example.com",
    ]);
    run.line();
    run.end({
      code: 2,
      isAborted: false,
      isReadOnly: false,
    });
    const refused = reporter.command(["connect-google", "avery@example.com"]);
    refused.end({
      code: 1,
      isAborted: false,
      isReadOnly: false,
      isRefused: true,
    });
    expect(sent.map((s) => s.event)).toEqual([
      "setup_started",
      "setup_step",
      "setup_command",
      "setup_command",
    ]);
    for (const { properties } of sent) {
      for (const [key, value] of Object.entries(properties)) {
        expect([key, FIXED.has(key), isFixedValue(key, value)]).toEqual([
          key,
          true,
          true,
        ]);
      }
    }
    expect(JSON.stringify(sent)).not.toContain("Avery");
    expect(JSON.stringify(sent)).not.toContain("example.com");
    expect(sent[2]?.properties).toMatchObject({
      command: "init",
      exit_code: 2,
      outcome: "failed",
      step: "computer",
    });
    expect(sent[3]?.properties).toMatchObject({
      command: "connect-google",
      error: "job_refused",
    });
  });

  test("a step outside setup's pages, a free word or an unknown field never leaves", () => {
    const { reporter, sent } = fakeReporter({});
    expect(reporter.step("Avery's notes")).toBe(false);
    expect(reporter.step({ step: "pair" })).toBe(false);
    expect(sent).toEqual([]);
    const id = crypto.randomUUID();
    expect(setupCaptureOf(id, "setup_step", { step: "pair" })).toBeDefined();
    // The closing screen is a step a report may name (setup finished without a phone: he chose to pair later).
    expect(setupCaptureOf(id, "setup_step", { step: "done" })).toBeDefined();
    expect(setupCaptureOf(id, "setup_step", { step: "nope" })).toBeUndefined();
    expect(setupCaptureOf(id, "setup_step", { note: "words" })).toBeUndefined();
    expect(setupCaptureOf(id, "free_event", {})).toBeUndefined();
  });

  test("the supervisor's stages and failures leave as fixed words, each once per start, and only while setup is unfinished", () => {
    const { enable, reporter, sent, state } = fakeReporter({});
    enable();
    reporter.step("computer");
    sent.length = 0;
    reporter.supervisor("supervisor_stage", "started");
    reporter.supervisor("supervisor_stage", "started");
    reporter.supervisor("supervisor_error", "minute");
    reporter.supervisor("supervisor_error", "minute");
    reporter.supervisor("supervisor_stage", "gateway_started");
    expect(sent.map((s) => [s.event, s.properties.stage])).toEqual([
      ["supervisor_stage", "started"],
      ["supervisor_error", "minute"],
      ["supervisor_stage", "gateway_started"],
    ]);
    for (const { properties } of sent) {
      for (const [key, value] of Object.entries(properties)) {
        expect([key, FIXED.has(key), isFixedValue(key, value)]).toEqual([
          key,
          true,
          true,
        ]);
      }
    }
    const id = crypto.randomUUID();
    expect(
      setupCaptureOf(id, "supervisor_error", { stage: "C:\\Users\\Avery" })
    ).toBeUndefined();
    expect(
      setupCaptureOf(id, "supervisor_error", {
        error: "ENOENT",
        stage: "quit",
      })
    ).toBeUndefined();
    state.finished = true;
    reporter.supervisor("supervisor_stage", "menu_told");
    expect(sent).toHaveLength(3);
  });

  test("nothing leaves and no ID is drawn before Start; a step that still fails after it is said", () => {
    const { enable, reporter, sent, state } = fakeReporter({});
    reporter.supervisor("supervisor_stage", "started");
    reporter.supervisor("supervisor_error", "minute");
    reporter.step("permissions");
    reporter
      .command(["computer"])
      .end({ code: 1, isAborted: false, isReadOnly: true });
    expect(sent).toEqual([]);
    reporter.step("computer");
    reporter.mac(["computer"]);
    reporter.supervisor("supervisor_error", "minute");
    expect(sent).toEqual([]);
    expect(state.stored).toBeUndefined();
    enable();
    reporter.step("computer");
    reporter.supervisor("supervisor_error", "minute");
    expect(sent.map((s) => s.event)).toEqual([
      "setup_started",
      "setup_step",
      "supervisor_error",
    ]);
  });

  test("command names are their fixed first words, never an argument", () => {
    expect(setupCommandOf(["sign-in", "claude", "install"])).toBe(
      "sign-in-claude-install"
    );
    expect(setupCommandOf(["sign-in", "codex", "model", "gpt-x"])).toBe(
      "sign-in-codex-model"
    );
    expect(setupCommandOf(["backup", "start", "C:\\Users\\avery"])).toBe(
      "backup-start"
    );
    expect(setupCommandOf(["install-speech", "ultra"])).toBe("install-speech");
    expect(
      setupCommandOf(["settings", "set", "sources", "[]", "--setup"])
    ).toBe("settings");
    expect(setupCommandOf(["ai", "claude"])).toBe("ai");
    expect(setupCommandOf(["anything"])).toBe("other");
  });

  test("nothing sends when he turned it off, or once setup is finished", () => {
    const off = fakeReporter({ stored: false });
    off.reporter.step("permissions");
    off.reporter
      .command(["init", "--name", "A"])
      .end({ code: 0, isAborted: false, isReadOnly: false });
    off.reporter.progress();
    expect(off.sent).toEqual([]);
    expect(off.state.stored).toBe(false);

    const done = fakeReporter({ finished: true });
    done.reporter.step("pair");
    done.reporter.progress();
    expect(done.sent).toEqual([]);
    // A finished setup draws no ID, and its switch turns off: it never re-arms.
    expect(done.state.stored).toBe(false);
  });

  test("Start draws the ID once; the finish reports its seconds and turns the switch off", () => {
    const { enable, reporter, sent, state } = fakeReporter({});
    enable();
    reporter.step("computer");
    reporter.step("permissions");
    const id = sent[0]?.properties.distinct_id;
    expect(state.stored).toEqual([id, 1_000_000]);
    expect(sent.filter((s) => s.event === "setup_started")).toHaveLength(1);
    expect(new Set(sent.map((s) => s.properties.distinct_id))).toEqual(
      new Set([id])
    );
    state.stored = [String(id), 1_000_000 - 90_000];
    state.finished = true;
    reporter.progress();
    reporter.progress();
    expect(sent.at(-1)).toMatchObject({
      event: "setup_finished",
      properties: { seconds: 90 },
    });
    expect(sent.filter((s) => s.event === "setup_finished")).toHaveLength(1);
    expect(state.stored).toBe(false);
  });

  test("a read-only command that succeeds is not reported; one cancelled is", () => {
    const { enable, reporter, sent } = fakeReporter({});
    enable();
    reporter.step("computer");
    sent.length = 0;
    reporter
      .command(["computer"])
      .end({ code: 0, isAborted: false, isReadOnly: true });
    expect(sent).toEqual([]);
    reporter
      .command(["install-speech", "ultra"])
      .end({ code: 1, isAborted: true, isReadOnly: false });
    expect(sent.at(-1)?.properties).toMatchObject({
      command: "install-speech",
      outcome: "cancelled",
    });
  });

  test("a stall is said at 2 minutes of silence, then every 10", () => {
    expect(STALL_MS).toEqual({ every: 600_000, first: 120_000 });
  });

  test("a silent command stalls once at the first mark, then at each later one; a line or its end resets it", () => {
    jest.useFakeTimers();
    const { enable, reporter, sent } = fakeReporter({
      everyStallMs: 60,
      firstStallMs: 20,
    });
    enable();
    reporter.step("computer");
    const run = reporter.command(["install-speech", "ultra"]);
    jest.advanceTimersByTime(35);
    const stalls = () => sent.filter((s) => s.event === "setup_stalled");
    expect(stalls()).toHaveLength(1);
    expect(stalls()[0]?.properties).toMatchObject({
      command: "install-speech",
    });
    jest.advanceTimersByTime(30);
    // Not again before the later mark.
    expect(stalls()).toHaveLength(1);
    jest.advanceTimersByTime(50);
    expect(stalls()).toHaveLength(2);
    run.end({ code: 0, isAborted: false, isReadOnly: false });
    jest.advanceTimersByTime(80);
    expect(stalls()).toHaveLength(2);

    const talking = reporter.command(["voice", "start"]);
    for (let i = 0; i < 4; i += 1) {
      jest.advanceTimersByTime(10);
      talking.line();
    }
    talking.end({ code: 0, isAborted: false, isReadOnly: false });
    expect(stalls()).toHaveLength(2);
  });

  test("his no, landing between the read and the first ID, is never overwritten and nothing sends", () => {
    setSettings((now) => ({ reporting: { ...now.reporting, setup: false } }));
    const sent: Sent[] = [];
    const reporter = createSetupReporter({
      isFinished: () => false,
      // Read as unset, as if before his no.
      read: () => undefined,
      send: (payload) => {
        sent.push(payload);
      },
    });
    reporter.step("computer");
    expect(sent).toStrictEqual([]);
    expect(readSettings().reporting?.setup).toBe(false);
    setSettings((now) => {
      const { setup: _, ...rest } = now.reporting ?? {};
      return { reporting: rest };
    });
  });

  test("on the supervisor's loop, a settings lock another live process holds skips the write at once; the next /app writes it", () => {
    const lock = join(LIFE_STATE_DIR, "settings.lock");
    const other = Bun.spawn([
      process.execPath,
      "-e",
      "setTimeout(() => {}, 60_000)",
    ]);
    mkdirSync(LIFE_STATE_DIR, { recursive: true });
    const sent: Sent[] = [];
    const reporter = createSetupReporter({
      isFinished: () => true,
      now: () => 1_000_000,
      read: () => readSettings().reporting?.setup,
      send: (payload) => {
        sent.push(payload);
      },
    });
    try {
      setSettings((now) => ({
        reporting: {
          ...now.reporting,
          setup: ["0b5c6a1e-6f4e-4c4b-9a53-0f6a8d1c2e3f", 0],
        },
      }));
      // Written under the lock before the other process took it; now it holds it.
      writeFileSync(lock, `${other.pid}\nholder\nowner`);
      const started = performance.now();
      reporter.progress();
      expect(performance.now() - started).toBeLessThan(1000);
      expect(sent).toStrictEqual([]);
      rmSync(lock, { force: true });
      reporter.progress();
      expect(sent.map((s) => s.event)).toStrictEqual(["setup_finished"]);
      expect(readSettings().reporting?.setup).toBe(false);
    } finally {
      other.kill();
      rmSync(lock, { force: true });
      setSettings((now) => {
        const { setup: _, ...rest } = now.reporting ?? {};
        return { reporting: rest };
      });
    }
  });
});

test("Mac waits for Start, rejects arbitrary fields and stops even pending work on opt-out or pairing", () => {
  for (const paired of [true, false]) {
    const { enable, reporter, sent, state } = fakeReporter({});
    expect(reporter.mac(["status"])).toBe("off");
    reporter.mac(["sources"]);
    reporter.mac(["computer", "extra"]);
    expect(sent).toEqual([]);
    enable();
    reporter.mac(["computer"]);
    reporter.mac(["sources"]);
    for (const fields of [
      ["sources", "private@example.test", "ok", "2"],
      ["sources", "sources-save", "error text", "2"],
      ["sources", "sources-save", "ok", "/folder"],
      ["sources", "sources-save", "ok", "2", "extra"],
      ["unknown"],
    ]) {
      expect(reporter.mac(fields)).toBe("invalid");
    }
    reporter.mac(["sources", "sources-save", "failed", "3"]);
    reporter.mac(["messaging", "whatsapp-qr", "stalled", "120"]);
    state.finished = paired;
    if (!paired) {
      state.stored = false;
    }
    reporter.mac(["messaging", "whatsapp-qr", "ok", "123"]);
    reporter.mac(["computer"]);
    expect(state.stored).toBe(false);
    expect(
      sent.map(({ event, properties: p }) => [
        event,
        p.step,
        p.command,
        p.outcome,
        p.seconds,
      ])
    ).toEqual([
      ["setup_started", undefined, undefined, undefined, undefined],
      ["setup_step", "computer", undefined, undefined, undefined],
      ["setup_step", "sources", undefined, undefined, undefined],
      ["setup_command", "sources", "sources-save", "failed", 3],
      ["setup_stalled", "messaging", "whatsapp-qr", undefined, 120],
    ]);
  }
});

test("Mac setup reporting ends at pairing confirmation: finish emits setup_finished and retires, and post-pair address events never send", () => {
  const { enable, reporter, sent, state } = fakeReporter({});
  enable();
  reporter.mac(["computer"]);
  reporter.mac(["pair"]);
  state.finished = true;

  // Finish emits setup_finished with elapsed time and retires the switch immediately at pairing confirmation.
  state.stored = [String(sent[0]?.properties.distinct_id), 1_000_000 - 45_000];
  expect(reporter.mac(["finish"])).toBe("finished");
  expect(state.stored).toBe(false);
  expect(reporter.mac(["address"])).toBe("off");
  expect(reporter.mac(["pair", "web-address-read", "failed", "4"])).toBe("off");

  expect(
    sent.map(({ event, properties: p }) => [
      event,
      p.step,
      p.command,
      p.outcome,
      p.seconds,
    ])
  ).toEqual([
    ["setup_started", undefined, undefined, undefined, undefined],
    ["setup_step", "computer", undefined, undefined, undefined],
    ["setup_step", "pair", undefined, undefined, undefined],
    ["setup_finished", undefined, undefined, undefined, 45],
  ]);

  // Even if finish hasn't run yet, post-pair address / web-address-read events never transmit and silently retire.
  const stray = fakeReporter({});
  stray.enable();
  stray.reporter.mac(["computer"]);
  stray.reporter.mac(["pair"]);
  stray.state.finished = true;
  expect(stray.reporter.mac(["pair", "web-address-read", "failed", "4"])).toBe(
    "paired"
  );
  expect(stray.state.stored).toBe(false);
  expect(stray.reporter.mac(["address"])).toBe("off");
  expect(stray.sent.map((s) => s.event)).toEqual([
    "setup_started",
    "setup_step",
    "setup_step",
  ]);
});

test("a later failed off suppresses even an earlier successful enable until explicit recovery", () => {
  const { reporter, sent, state } = fakeReporter({
    stored: [crypto.randomUUID(), 1_000_000],
  });
  const enable = reporter.choosing(true);
  const off = reporter.choosing(false);
  enable(true);
  reporter.step("computer");
  off(false);
  reporter
    .command(["settings", "set", "reporting.setup", "false", "--setup"])
    .end({ code: 1, isAborted: false, isReadOnly: false, isRefused: false });
  reporter.step("sources");
  expect(sent).toEqual([]);
  reporter.choosing(true)(true);
  reporter.step("sources");
  expect(sent.map((it) => it.event)).toEqual(["setup_step"]);
  reporter.choosing(false)(false);
  state.finished = true;
  reporter.progress();
  expect(state.stored).toBe(false);
  expect(sent).toHaveLength(1);
});
