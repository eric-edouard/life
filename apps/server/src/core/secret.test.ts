import { expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  loadSignInKeys,
  publishPrivate,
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

test("publishPrivate create creates atomically once, returns an existing valid winner, and rejects an invalid existing file", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-secret-create-"));
  const path = join(dir, "backup.key");
  const parse = (raw: string) => raw.trim() || undefined;
  try {
    expect(publishPrivate(path, "first-key", "create", parse)).toBe(
      "first-key"
    );
    expect(readFileSync(path, "utf8")).toBe("first-key");
    // A concurrent creator loses linkSync(EEXIST) and receives the winner without overwriting it.
    expect(publishPrivate(path, "second-key", "create", parse)).toBe(
      "first-key"
    );
    expect(readFileSync(path, "utf8")).toBe("first-key");
    // An existing whitespace-only file is never silently replaced.
    writeFileSync(path, "  \n");
    expect(() => publishPrivate(path, "third-key", "create", parse)).toThrow();
    expect(readFileSync(path, "utf8")).toBe("  \n");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
