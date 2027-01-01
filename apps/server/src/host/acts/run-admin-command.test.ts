import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WINDOWS } from "../../core/platform";
import { fakeSudo } from "../../test-data/fake-sudo";
import {
  checkAdminPassword,
  passwordProblemOf,
  runAdminCommand,
} from "./run-admin-command";

// The one place Life runs sudo, against a made-up sudo: the password goes in only after this run's own prompt, one
// attempt, and never comes back out.

const PASSWORD = "made-up pässword 91d2";
const PROMPT = /^life-[0-9a-f]{32}: $/u;
const COMMAND = ["/usr/bin/true", "--all"];
const CLEAN = { LC_ALL: "C", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };

describe.skipIf(WINDOWS)("the admin command's sudo", () => {
  test("the check and the run each call sudo once, with its own prompt, a clean environment and the password on one line", async () => {
    const sudo = fakeSudo({ output: "installed\n", password: PASSWORD });
    const options = { sudo: sudo.path };
    expect(await checkAdminPassword(PASSWORD, options)).toBe("accepted");
    expect(await runAdminCommand(COMMAND, PASSWORD, options)).toMatchObject({
      exitCode: 0,
      lastLine: "installed",
      output: "installed\n",
      result: "done",
    });
    const [check, run] = sudo.calls();
    const prompts = [check, run].map((c) => c?.args[3] ?? "");
    expect(check?.args).toEqual(["-k", "-S", "-p", prompts[0] ?? "", "-v"]);
    expect(run?.args).toEqual([
      "-k",
      "-S",
      "-p",
      prompts[1] ?? "",
      "--",
      ...COMMAND,
    ]);
    for (const call of [check, run]) {
      expect(call?.stdin).toBe(`${PASSWORD}\n`);
      expect(call?.cwd).toBe("/");
      expect(call?.env).toMatchObject(CLEAN);
      expect(call?.env.HOME).toBeUndefined();
    }
    expect(prompts[0]).toMatch(PROMPT);
    expect(prompts[1]).not.toBe(prompts[0]);
  });

  test("a wrong password is refused after one attempt, whether sudo allows three or one", async () => {
    for (const tries of [3, 1]) {
      const sudo = fakeSudo({ password: PASSWORD, tries });
      expect(await checkAdminPassword("wrong one", { sudo: sudo.path })).toBe(
        "refused"
      );
      expect(sudo.calls()).toHaveLength(1);
      expect(sudo.calls()[0]?.stdin).toBe("wrong one\n");
    }
  });

  test("a sudo that never asks is sent no password, whether it succeeds or waits", async () => {
    for (const asks of ["silent", "mute"] as const) {
      const sudo = fakeSudo({ asks, password: PASSWORD });
      expect(
        await checkAdminPassword(PASSWORD, { promptMs: 300, sudo: sudo.path })
      ).toBe("notAsked");
      expect(sudo.calls()[0]?.stdin).toBe("");
    }
  });

  test("a command this account may not run, and one that fails, end as failed with their last line", async () => {
    const refused = fakeSudo({ isNotAllowed: true, password: PASSWORD });
    expect(
      await runAdminCommand(COMMAND, PASSWORD, { sudo: refused.path })
    ).toMatchObject({
      exitCode: 1,
      lastLine: "Sorry, user is not allowed to execute this command.",
      result: "failed",
    });
    const failed = fakeSudo({ exitCode: 4, password: PASSWORD });
    expect(
      await runAdminCommand(COMMAND, PASSWORD, { sudo: failed.path })
    ).toMatchObject({ exitCode: 4, result: "failed" });
  });

  test("only the last 4 KB of a huge output is kept, and an echoed password is scrubbed from it", async () => {
    const sudo = fakeSudo({
      echoesPassword: true,
      output: `${"x".repeat(3000)} ${PASSWORD} ${"y".repeat(3000)}\nlast ${PASSWORD}\n`,
      password: PASSWORD,
    });
    const ran = await runAdminCommand(COMMAND, PASSWORD, { sudo: sudo.path });
    expect(Buffer.byteLength(ran.output)).toBeLessThanOrEqual(4096);
    expect(ran.lastLine).toBe("last •••");
    expect(ran.output).not.toContain(PASSWORD);
    expect(ran.output).not.toContain("91d2");
  });

  test("the encryption approval ends a stuck command at its own deadline", async () => {
    const slow = fakeSudo({
      password: PASSWORD,
      waitFor: join(tmpdir(), crypto.randomUUID()),
    });
    const result = await runAdminCommand(COMMAND, PASSWORD, {
      commandTimeoutMs: 500,
      sudo: slow.path,
    });
    expect(result.result).toBe("failed");
    expect(result.output).not.toContain(PASSWORD);
  });

  test("a command is waited for however long it takes, past the check's limits", async () => {
    const release = join(mkdtempSync(join(tmpdir(), "life-admin-")), "release");
    const slow = fakeSudo({ password: PASSWORD, waitFor: release });
    let isEnded = false;
    const run = runAdminCommand(COMMAND, PASSWORD, {
      giveUpMs: 50,
      promptMs: 2000,
      sudo: slow.path,
    }).then((r) => {
      isEnded = true;
      return r;
    });
    await Bun.sleep(2500);
    expect(isEnded).toBe(false);
    writeFileSync(release, "");
    expect((await run).result).toBe("done");
  });

  test("an empty, multi-line, control-character or over-long password is never used", () => {
    for (const bad of ["", "a\nb", "a\rb", "a\u0000b", "é".repeat(128)]) {
      expect(passwordProblemOf(bad)).not.toBe(false);
    }
    for (const good of [PASSWORD, "é".repeat(127), " spaces $`' "]) {
      expect(passwordProblemOf(good)).toBe(false);
    }
  });
});
