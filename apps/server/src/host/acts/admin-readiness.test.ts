import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AdminHost } from "./admin-readiness";
import { adminRunProblem } from "./admin-readiness";

// Where no administrator command is asked: not a Mac, no paired phone, no administrator, or a sudo that does something
// before it asks for the password.

const APPLE = `# sudo: auth account password session
auth       include        sudo_local
auth       sufficient     pam_smartcard.so
auth       required       pam_opendirectory.so
account    required       pam_permit.so
`;

const host = (
  files: Record<string, string>,
  change: Partial<AdminHost> = {}
): AdminHost => {
  const pamDir = mkdtempSync(join(tmpdir(), "life-pam-"));
  for (const [name, text] of Object.entries({ sudo: APPLE, ...files })) {
    writeFileSync(join(pamDir, name), text);
  }
  return {
    groups: () => Promise.resolve("staff everyone admin\n"),
    hasPhone: () => true,
    isOffered: true,
    pamDir,
    ...change,
  };
};

describe("where an admin command can be run", () => {
  test("a Mac's administrator with a paired phone and Apple's own sudo", async () => {
    expect(await adminRunProblem(host({}))).toBe(false);
    expect(
      await adminRunProblem(
        host({ sudo_local: "# auth sufficient pam_tid.so\n\n" })
      )
    ).toBe(false);
  });

  test.each([
    ["not a Mac", host({}, { isOffered: false }), "only on a Mac"],
    ["no phone", host({}, { hasPhone: () => false }), "no phone is paired"],
    [
      "not an administrator",
      host({}, { groups: () => Promise.resolve("staff _admin") }),
      "isn't an administrator",
    ],
    [
      "Touch ID",
      host({ sudo_local: "auth sufficient pam_tid.so\n" }),
      "another step",
    ],
    [
      "another auth line",
      host({ sudo: `auth sufficient pam_u2f.so\n${APPLE}` }),
      "another step",
    ],
  ])("%s", async (_name, made, why) => {
    expect(await adminRunProblem(made)).toContain(why);
  });
});
