import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WINDOWS } from "./platform";
import { secretIn, writePrivate } from "./secret";

let root: string;
let path: string;
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "private-test-"));
  path = join(root, "key");
});
afterEach(() => fs.rmSync(root, { force: true, recursive: true }));

test("replacement is byte exact and private", () => {
  writePrivate(path, "old");
  const text = "é".repeat(90000);
  writePrivate(path, text);
  expect(fs.readFileSync(path, "utf8")).toBe(text);

  expect(fs.readdirSync(root)).toEqual(["key"]);
});

test.skipIf(WINDOWS)("private file mode limits access to its owner", () => {
  writePrivate(path, "old");
  expect(fs.statSync(path).mode % 0o1000).toBe(0o600);
});

test("exclusive create leaves a colliding sibling intact", () => {
  const open = fs.openSync;
  using _open = spyOn(fs, "openSync").mockImplementationOnce(
    (name, flags, mode) => {
      fs.writeFileSync(name, "other");
      return open(name, flags, mode);
    }
  );
  expect(() => writePrivate(path, "new")).toThrow(/EEXIST/);
  const files = fs.readdirSync(root);
  expect(files).toHaveLength(1);
  expect(fs.readFileSync(join(root, files[0] ?? ""), "utf8")).toBe("other");
});

test("partial writes close the handle and remove only the new sibling", () => {
  writePrivate(path, "old");
  const failure = new Error("write failed");
  using close = spyOn(fs, "closeSync");
  using _write = spyOn(fs, "writeFileSync").mockImplementationOnce((fd) => {
    if (typeof fd === "number") fs.writeSync(fd, "part");
    throw failure;
  });
  expect(() => writePrivate(path, "new")).toThrow(failure);
  expect(close).toHaveBeenCalledTimes(1);
  expect(fs.readdirSync(root)).toEqual(["key"]);
  expect(fs.readFileSync(path, "utf8")).toBe("old");
});

test.each(["closeSync", "chmodSync", "renameSync"] as const)(
  "failed %s preserves the original and clears the sibling",
  (operation) => {
    writePrivate(path, "old");
    const close = fs.closeSync;
    using _failure = spyOn(fs, operation).mockImplementationOnce(
      (arg: unknown) => {
        if (typeof arg === "number") close(arg);
        throw new Error("failed");
      }
    );
    expect(() => writePrivate(path, "new")).toThrow("failed");
    expect(fs.readdirSync(root)).toEqual(["key"]);
    expect(fs.readFileSync(path, "utf8")).toBe("old");
  }
);

test("cleanup failure cannot replace the original publication error", () => {
  using _unlink = spyOn(fs, "unlinkSync").mockImplementationOnce(() => {
    throw new Error("cleanup");
  });
  using _link = spyOn(fs, "linkSync").mockImplementationOnce(() => {
    throw new Error("link failed");
  });
  expect(() => secretIn("localKey", path)).toThrow("link failed");
});

test("a concurrent writer wins with a complete key", () => {
  const winner = "a".repeat(64);
  const link = fs.linkSync;
  using _link = spyOn(fs, "linkSync").mockImplementationOnce((from, to) => {
    fs.writeFileSync(path, winner);
    link(from, to);
  });
  expect(secretIn("localKey", path)).toBe(winner);
  expect(fs.readdirSync(root)).toEqual(["key"]);
});

test.each(WINDOWS ? ["invalid", "missing"] : ["invalid", "missing", "symlink"])(
  "concurrent key publication with %s destination",
  (other) => {
    const winner = "a".repeat(64);
    using _link = spyOn(fs, "linkSync").mockImplementationOnce(() => {
      if (other === "symlink") {
        fs.writeFileSync(join(root, "outside"), winner);
        fs.symlinkSync(join(root, "outside"), path);
      } else if (other !== "missing") fs.writeFileSync(path, "bad");
      throw new Error("link failed");
    });
    expect(() => secretIn("localKey", path)).toThrow("link failed");
    expect(
      fs.readdirSync(root).filter((name) => name.endsWith(".tmp"))
    ).toEqual([]);
  }
);
