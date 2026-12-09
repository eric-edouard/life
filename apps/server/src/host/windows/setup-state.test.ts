import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { LANGS, live, S, stepNow } from "./setup/setup-state.js";

const before = structuredClone(S);
afterEach(() => Object.assign(S, structuredClone(before)));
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

test("windows-setup-languages-errors: Other is offered and a refused language save shows its reason", async () => {
  expect(LANGS.at(-1)).toBe("Other");
  const source = readFileSync(
    new URL("./setup/setup.js", import.meta.url),
    "utf8"
  );
  const body = source
    .split("async function startVoice() {")[1]
    ?.split("\n}\n")[0];
  expect(body).toBeDefined();
  const AsyncFunction = Object.getPrototypeOf(async () => undefined)
    .constructor as new (
    ...args: string[]
  ) => (...args: unknown[]) => Promise<void>;
  const save = new AsyncFunction(
    "S",
    "command",
    "draw",
    "writeSetting",
    "go",
    body as string
  );
  let drawn = 0;
  let advanced = false;
  S.langs = { Other: true };
  await save(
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
