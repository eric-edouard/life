import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readChangeStamp } from "../../core/file-stamp";
import { gitOut } from "../../core/git";
import { sha256Hex } from "../../core/hash";
import { appMachineDir } from "../../core/helper-environment";
import { inferred } from "../../test-data/record-fixtures";

const old = "@line__u3:beeper.local";
const row = (...handles: string[]) =>
  JSON.stringify(inferred("inf_test", handles));
const change = (before: string, after: string, line = 1) => ({
  after,
  afterSha256: sha256Hex(after),
  before,
  beforeSha256: sha256Hex(before),
  line,
});
const first = change(row(old), row(old, "_u3"));
const second = change(row("_u4"), row("_u4", "@line__u4:beeper.local"), 2);
const original = first.before + "\n" + second.before + "\n";
const converted = first.after + "\n" + second.after + "\n";

test("the approved startup conversion refuses drift, preserves new work and recovers after replacement", () => {
  const home = mkdtempSync(join(tmpdir(), "handle-step-"));
  try {
    const app = appMachineDir(process.platform, { LOCALAPPDATA: home }, home);
    const dir = join(app, "inferred-handles-v1");
    const data = join(home, "copy");
    const memory = join(data, "memory");
    const file = join(memory, "people-inferred.jsonl");
    const state = join(home, "state");
    const done = join(dir, "done");
    const backup = join(dir, "before.jsonl");
    for (const folder of [dir, memory, state])
      mkdirSync(folder, { recursive: true });
    for (const name of ["corrections", "people-contacts"])
      writeFileSync(join(memory, name + ".jsonl"), "");
    const git = (...args: string[]) => gitOut(data, args);
    git("init", "-q");
    git("config", "user.name", "Synthetic");
    git("config", "user.email", "pilot@example.invalid");
    git("config", "commit.gpgsign", "false");
    const start = (busy = false, useAppState = false) => {
      const script = `import {convertHandlesAtStart as run} from "./apps/server/src/memory/people/convert-inferred-handles";import {locked} from "./apps/server/src/memory/store/memory-lock";console.log(String(await ${busy ? "locked(run)" : "run()"}));`;
      const r = Bun.spawnSync(["bun", "--no-env-file", "-e", script], {
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          LOCALAPPDATA: home,
          LIFE_CODE_DIR: process.cwd(),
          LIFE_MACHINE_DIR: app,
          LIFE_OWNER_DATA_DIR: data,
          LIFE_STATE_DIR: useAppState ? join(app, "state") : state,
          NODE_ENV: "production",
        },
      });
      expect(r.exitCode, r.stderr.toString()).toBe(0);
      return r.stdout.toString().trim();
    };
    const approve = (changes = [first, second], version = 1) => {
      const text = JSON.stringify({ changes, minimumLineCount: 2 });
      writeFileSync(join(dir, "changes.json"), text);
      writeFileSync(
        join(dir, "approval.json"),
        JSON.stringify({
          changes: sha256Hex(text),
          contacts: sha256Hex(""),
          corrections: sha256Hex(""),
          dataInode: String(statSync(data).ino),
          directory: readChangeStamp([join(data, "truth")]),
          version,
        })
      );
    };
    expect(start()).toBe("undefined");
    writeFileSync(file, original);
    approve([first, second], 2);
    expect(start()).toBe("incomplete");
    for (const bad of [
      change(first.before, row(old, "wrong")),
      change(first.before, first.after.replace("plumber", "baker")),
      second,
    ]) {
      approve([bad, second]);
      expect(start()).toBe("incomplete");
    }
    approve();
    expect(start(true)).toBe("null");
    expect(start(false, true)).toBe("incomplete");
    for (const text of [
      original + row("_U3") + "\n",
      original.replace("inf_test", "inf_else"),
      first.after + "\n" + second.before + "\n",
      original + "{\n",
    ]) {
      writeFileSync(file, text);
      expect(start()).toBe("incomplete");
      expect(readFileSync(file, "utf8")).toBe(text);
    }
    expect(existsSync(backup)).toBe(false);
    const more = row("someone else") + "\n";
    writeFileSync(file, original + more);
    git("add", "memory/people-inferred.jsonl");
    git("commit", "-qm", "Before");
    // An interrupted Git commit after the atomic replacement.
    writeFileSync(join(data, ".git", "index.lock"), "");
    expect(start()).toBe("incomplete");
    expect(readFileSync(file, "utf8")).toBe(converted + more);
    expect(readFileSync(backup, "utf8")).toBe(original + more);
    expect(existsSync(done)).toBe(false);
    rmSync(join(data, ".git", "index.lock"));
    const inode = statSync(file).ino;
    expect(start()).toBe("complete");
    rmSync(done);
    expect(start()).toBe("complete");
    expect(start()).toBe("undefined");
    expect(statSync(file).ino).toBe(inode);
    expect(git("rev-list", "--count", "HEAD")).toBe("2");
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
}, 20000);
