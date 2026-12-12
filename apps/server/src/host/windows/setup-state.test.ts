import { afterEach, describe, expect, it, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  LANGS,
  live,
  phoneOriginProblem,
  S,
  savedStepOf,
  stepNow,
} from "./setup/setup-state.js";
import { createStepsUI, stepAnswerOf } from "./setup/setup-steps.js";

const before = structuredClone(S);
afterEach(() => Object.assign(S, structuredClone(before)));
describe("windows-tray-pair", () => {
  const setupState: Record<string, unknown> = { phoneOriginProblem, S };
  const ui = createStepsUI(setupState);
  it("resumes a saved pairing page and requires setup before showing codes", () => {
    S.current = savedStepOf("phone");
    expect(stepNow()).toBe("pair");
    expect(savedStepOf("backup")).toBe("backup");
    S.app = { started: false };
    expect(ui.pair()).toContain("Pair an app");
    expect(ui.pair()).not.toContain("data-code");
    expect(stepAnswerOf("pair", setupState)).toBe("Set up Life…");
  });
  it("keeps pairing selected while startup status loads", () => {
    S.current = "pair";
    expect(S.app).toBeNull();
    expect(stepAnswerOf(stepNow(), setupState)).toBeNull();
    expect(ui.pair()).not.toContain("data-code");
    S.app = { started: true };
    expect(stepNow()).toBe("pair");
    expect(stepAnswerOf(stepNow(), setupState)).toBeNull();
    expect(ui.pair()).toContain("data-code");
  });
  it("requires a reachable address even after startup", () => {
    S.app = { phonePairProblem: "HTTPS required", started: true };
    expect(stepAnswerOf("pair", setupState)).toBeNull();
    expect(ui.pair()).toContain("HTTPS required");
    expect(ui.pair()).not.toContain("data-code");
    S.pairedAtEntry = true;
    S.app = { started: true };
    expect(ui.pair()).toContain("data-code");
  });
});

test("setup-explicit-known-step: an explicit done or broken step opens exactly there", () => {
  S.app = { started: true };
  S.hasBackup = true;
  S.ints = [{ id: "ai", state: "working" }];
  for (const target of ["ai", "backup"]) {
    S.current = target;
    S.explicitStep = target;
    expect(live()).toContain(target);
    expect(stepNow()).toBe(target);
    S.explicitStep = "";
    expect(live()).not.toContain(target);
  }
  S.ints = [{ id: "ai", state: "broken" }];
  S.current = "ai";
  S.explicitStep = "ai";
  expect(stepNow()).toBe("ai");
  S.explicitStep = "unknown";
  expect(live()).not.toContain("unknown");
});

/** Compile the existing setup action once; inject all its side effects. */
const startVoice = (() => {
  const source = readFileSync(
    new URL("./setup/setup.js", import.meta.url),
    "utf8"
  );
  const body = source
    .split("async function startVoice() {")[1]
    ?.split("\n}\n")[0];
  const AsyncFunction = Object.getPrototypeOf(async () => undefined)
    .constructor as new (
    ...args: string[]
  ) => (...args: unknown[]) => Promise<void>;
  return new AsyncFunction(
    "S",
    "command",
    "draw",
    "writeSetting",
    "go",
    body as string
  );
})();

test("windows-setup-languages-errors: Other is offered and a refused language save shows its reason", async () => {
  expect(LANGS.at(-1)).toBe("Other");
  expect(startVoice).toBeDefined();
  let drawn = 0;
  let advanced = false;
  S.langs = { Other: true };
  await startVoice(
    S,
    (args: string[]) => {
      expect(args).toEqual(["setup-languages", '["Other"]']);
      return { code: 2, error: "The voice server is not answering." };
    },
    () => {
      drawn += 1;
    },
    () => {
      throw new Error("must not write after refusal");
    },
    () => {
      advanced = true;
    }
  );
  expect(S.saveWhy).toBe("The voice server is not answering.");
  expect(drawn).toBe(1);
  expect(advanced).toBe(false);
});

test("windows-voice-sources-failure: a refused sources save redraws without advancing", async () => {
  S.settings = { sources: [] };
  let drawn = 0;
  let advanced = false;
  await startVoice(
    S,
    () => ({ code: 0 }),
    () => {
      drawn += 1;
    },
    (key: string, value: string[]) => {
      expect([key, value]).toEqual(["sources", ["voice"]]);
      return false;
    },
    () => {
      advanced = true;
    }
  );
  expect(drawn).toBe(1);
  expect(advanced).toBe(false);
});
