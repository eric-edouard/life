import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import {
  loadSignInKeys,
  readOpenRouterKey,
  readSignInKeys,
  SECRETS,
  same,
  secretIn,
  writeSignInKey,
} from "./secret";

const KEY = /^[0-9a-f]{64}$/;

test("an empty secret never matches, not even an empty answer; a different length or byte never does", () => {
  expect(same("", "")).toBe(false);
  expect(same("abc", "abc")).toBe(true);
  expect(same("abd", "abc")).toBe(false);
  // As many characters, more bytes: false, never a RangeError.
  expect(same("éé", "ab")).toBe(false);
});

test("a key file is made whole once; an empty or broken one is replaced, never used", () => {
  const path = SECRETS.localKey;
  // The test run's own key, put back after: other tests read it.
  const before = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  try {
    const key = secretIn("localKey");
    expect(key).toMatch(KEY);
    expect(secretIn("localKey")).toBe(key);
    writeFileSync(path, "");
    const fresh = secretIn("localKey");
    expect(fresh).toMatch(KEY);
    expect(readFileSync(path, "utf8")).toBe(fresh);
  } finally {
    if (before === undefined) {
      rmSync(path, { force: true });
    } else {
      writeFileSync(path, before);
    }
  }
});

test("a sign-in's key is merged into its file and loaded over the environment's copy", () => {
  const path = SECRETS.signInKeys;
  const before = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  const old = process.env.OPENROUTER_API_KEY;
  try {
    writeSignInKey("OPENROUTER_API_KEY", "sk-or-one");
    writeSignInKey("OTHER_KEY", "sk-or-two");
    expect(readSignInKeys()).toEqual({
      OPENROUTER_API_KEY: "sk-or-one",
      OTHER_KEY: "sk-or-two",
    });
    process.env.OPENROUTER_API_KEY = "from-the-keychain";
    loadSignInKeys();
    expect(process.env.OPENROUTER_API_KEY).toBe("sk-or-one");
    expect(process.env.OTHER_KEY).toBe("sk-or-two");
    expect(
      readOpenRouterKey(
        { OPENROUTER_API_KEY: " sk-or-signin " },
        { OPENROUTER_API_KEY: "sk-or-env" }
      )
    ).toBe("sk-or-signin");
    expect(readOpenRouterKey({}, { OPENROUTER_API_KEY: " sk-or-env " })).toBe(
      "sk-or-env"
    );
    expect(readOpenRouterKey({}, { OPENROUTER_API_KEY: "  " })).toBeUndefined();
    expect(readOpenRouterKey({}, {})).toBeUndefined();
  } finally {
    if (before === undefined) {
      rmSync(path, { force: true });
    } else {
      writeFileSync(path, before);
    }
    delete process.env.OTHER_KEY;
    if (old === undefined) {
      delete process.env.OPENROUTER_API_KEY;
    } else {
      process.env.OPENROUTER_API_KEY = old;
    }
  }
});
