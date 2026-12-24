import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  checkAdminPassword,
  runAdminCommand,
} from "../../apps/server/src/host/admin/run-admin-command";
import { readAdminUses } from "../../apps/server/src/memory/asks/admin-command";

// The admin command's real run path against macOS's own sudo (`bun run e2e:admin`), as the current user with their
// password from LIFE_E2E_ADMIN_PASSWORD. Only on a machine made to be thrown away, never the owner's: it runs only
// with LIFE_E2E_ADMIN_THROWAWAY_MACHINE=yes. The user needs a sudoers rule that asks (a hosted Mac's never does).

const password = process.env.LIFE_E2E_ADMIN_PASSWORD ?? "";
if (process.env.LIFE_E2E_ADMIN_THROWAWAY_MACHINE !== "yes" || password === "") {
  process.stderr.write(
    "Refused: set LIFE_E2E_ADMIN_THROWAWAY_MACHINE=yes and LIFE_E2E_ADMIN_PASSWORD, on a machine to be thrown away.\n"
  );
  process.exit(2);
}
delete process.env.LIFE_E2E_ADMIN_PASSWORD;

let failures = 0;
const check = (what: string, isTrue: boolean) => {
  process.stdout.write(`${isTrue ? "ok  " : "FAIL"} ${what}\n`);
  failures += isTrue ? 0 : 1;
};
/** A path only root can make, read back apart from what sudo said. */
const mark = () => `/Library/life-e2e-${randomBytes(6).toString("hex")}`;
const sudoNeedsPassword = () =>
  spawnSync("/usr/bin/sudo", ["-n", "/usr/bin/true"], { env: {} }).status !== 0;

process.stdout.write(`as ${userInfo().username}\n`);
check("`sudo -n` is refused before anything", sudoNeedsPassword());

const wrong = `not-${randomBytes(6).toString("hex")}`;
check(
  "a wrong password is refused by the check",
  (await checkAdminPassword(wrong)) === "refused"
);
const refusedMark = mark();
const refused = await runAdminCommand(["/usr/bin/touch", refusedMark], wrong);
check(
  "a wrong password runs nothing, after one attempt",
  refused.result === "failed" &&
    refused.output.includes("1 incorrect password attempt") &&
    !existsSync(refusedMark)
);

check(
  "the right password is accepted by the check",
  (await checkAdminPassword(password)) === "accepted"
);
const made = mark();
const run = await runAdminCommand(["/usr/bin/touch", made], password);
check(
  "the command ran, and its effect reads back as root's",
  run.result === "done" && run.exitCode === 0 && statSync(made).uid === 0
);
check("the password is in no result", !JSON.stringify(run).includes(password));
check("`sudo -n` is still refused right after", sudoNeedsPassword());
const again = mark();
check(
  "a second command right after needs the password again",
  (await runAdminCommand(["/usr/bin/touch", again], wrong)).result ===
    "failed" && !existsSync(again)
);

const file = join(mkdtempSync(join(tmpdir(), "life-admin-")), "used.sh");
writeFileSync(file, "echo one\n");
const command = ["/bin/sh", file];
const asked = await readAdminUses(command);
check(
  "a file the command uses is hashed",
  asked.some((use) => use.path.endsWith("used.sh") && use.sha256 !== undefined)
);
writeFileSync(file, "echo two\n");
check(
  "once changed, it no longer matches what was asked",
  !isDeepStrictEqual(await readAdminUses(command), asked)
);

process.stdout.write(
  `${failures === 0 ? "all passed" : `${failures} failed`}\n`
);
process.exit(failures === 0 ? 0 : 1);
