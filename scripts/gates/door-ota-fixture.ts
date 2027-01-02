import { onTestFinished } from "bun:test";

import { recordPassed } from "./check-trees";
import {
  focusedReviewOf,
  makeCommandHarness,
} from "./door-hardening-fixture.test";

const commandFixture = makeCommandHarness();
type Fixture = ReturnType<typeof commandFixture>;
type Check = (
  files: string[],
  isWrongBase?: boolean
) => ReturnType<Fixture["run"]>;

const OTA_FILE = "scripts/release/ota-server.ts";
const COMMAND_TIMEOUT = 30_000;

const commitOtaBranch = (f: Fixture): string => {
  f.git("checkout", "-q", "topic");
  f.write(OTA_FILE, "export const page = 1;\n");
  const head = f.commit();
  f.git("update-ref", "refs/pull/7/head", head);
  f.config.pr.headRefOid = head;
  f.config.pr.body = focusedReviewOf({ base: f.base, head, mergeBase: f.base });
  return f.git("rev-parse", "HEAD^{tree}");
};

export { COMMAND_TIMEOUT, OTA_FILE };

export const otaBranch = (): Check => {
  const f = commandFixture();
  onTestFinished(() => f.cleanup());
  const tree = commitOtaBranch(f);
  return (files: string[], isWrongBase = false): ReturnType<Fixture["run"]> => {
    recordPassed(f.dir, tree, {
      full: false,
      platform: process.platform,
      base: isWrongBase ? tree : f.base,
      scope: "ota",
      swift: false,
    });
    f.config.files = files;
    return f.run("merge-pr.ts", ["7", "--check-only"]);
  };
};
