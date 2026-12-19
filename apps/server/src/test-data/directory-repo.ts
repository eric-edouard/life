import "./only-in-tests";
import { afterAll, beforeAll } from "bun:test";
import { cpSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { git } from "../core/git";
import { OWNER_DATA_DIR } from "../core/paths";
import { TRUTH } from "../memory/identity/read-truth";

// The run's own copy of the made-up data (OWNER_DATA_DIR): backed up, made a repo, put back.
const BACKUP = `${TRUTH}.backup`;
export const file = (p: string): string => readFileSync(join(TRUTH, p), "utf8");
export const directoryLog = (): string =>
  git(OWNER_DATA_DIR, ["log", "--format=%B"]).stdout.toString();

export const setupDirectoryRepo = (): void => {
  beforeAll(() => {
    cpSync(TRUTH, BACKUP, { recursive: true });
    git(OWNER_DATA_DIR, ["init", "-q"]);
    const identity: Record<string, string> = {
      name: "t",
      email: "t@example.test",
    };
    for (const [key, value] of Object.entries(identity)) {
      git(OWNER_DATA_DIR, ["config", `user.${key}`, value]);
    }
    git(OWNER_DATA_DIR, ["add", "truth"]);
    git(OWNER_DATA_DIR, ["commit", "-q", "-m", "start"]);
  });
  afterAll(() => {
    rmSync(join(OWNER_DATA_DIR, ".git"), { force: true, recursive: true });
    rmSync(TRUTH, { force: true, recursive: true });
    cpSync(BACKUP, TRUTH, { recursive: true });
    rmSync(BACKUP, { force: true, recursive: true });
  });
};
