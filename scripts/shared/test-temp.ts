// Preloaded by every `bun test` (`bunfig.toml`): its temp folders go in one folder, removed when its tests end. A killed
// run leaves only that `life-tests-*` folder.
import { afterAll, afterEach, setSystemTime } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

const inherited = process.env.TMPDIR;
const dir = mkdtempSync(join(tmpdir(), "life-tests-"));
process.env.TMPDIR = dir;

afterEach(() => {
  setSystemTime();
});

afterAll(() => {
  if (inherited === undefined) {
    delete process.env.TMPDIR;
  } else {
    process.env.TMPDIR = inherited;
  }
  try {
    rmSync(dir, { force: true, recursive: true });
  } catch {
    // A file still open (Windows) or written by a dying child: never a failed test.
  }
});
