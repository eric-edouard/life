import { existsSync, readFileSync } from "node:fs";

import { exec } from "../../core/proc";
import { hasPairedPhone } from "../connector/oauth-store";
import { hostPlatform } from "../platform/host-platform";

// Whether this computer can run a command he approves on his phone, checked at the ask and again right before the run.
// sudo must ask for the password first: a step before it (Touch ID, a security key) would leave Life waiting on the
// computer he isn't at.

/** macOS' own `auth` lines in /etc/pam.d/sudo, in its own order. */
const APPLE_AUTH = [
  "auth include sudo_local",
  "auth sufficient pam_smartcard.so",
  "auth required pam_opendirectory.so",
];

/** The lines of a PAM file that do something, their spacing made one. */
const activeLines = (path: string): string[] =>
  existsSync(path)
    ? readFileSync(path, "utf-8")
        .split("\n")
        .map((l) => l.trim().replaceAll(/\s+/gu, " "))
        .filter((l) => l !== "" && !l.startsWith("#"))
    : [];

/** What `adminRunProblem` reads of the computer: a test's made-up one. */
export interface AdminHost {
  groups: () => Promise<string>;
  hasPhone: () => boolean;
  isOffered: boolean;
  pamDir: string;
}

const thisComputer = (): AdminHost => ({
  groups: async () => (await exec(["/usr/bin/id", "-Gn"])).stdout,
  hasPhone: hasPairedPhone,
  isOffered: hostPlatform.runsAdminCommands,
  pamDir: "/etc/pam.d",
});

/** Why no command can be run as administrator here, in words; false when one can. */
export const adminRunProblem = async (
  host: AdminHost = thisComputer()
): Promise<string | false> => {
  if (!host.isOffered) {
    return "Life runs no administrator command on this computer: only on a Mac";
  }
  if (!host.hasPhone()) {
    return "no phone is paired, so no one could approve it";
  }
  if (!(await host.groups()).trim().split(/\s+/u).includes("admin")) {
    return "this computer's account isn't an administrator";
  }
  const hasOtherStep =
    activeLines(`${host.pamDir}/sudo_local`).length > 0 ||
    activeLines(`${host.pamDir}/sudo`).some(
      (l) => l.startsWith("auth ") && !APPLE_AUTH.includes(l)
    );
  return (
    hasOtherStep &&
    "sudo on this computer has another step before the password (Touch ID, a key or a custom rule), which Life can't answer"
  );
};
