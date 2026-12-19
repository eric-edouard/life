import { describe, expect, it, onTestFinished } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { jobArgsOf } from "../processes/voice";
import { applyExitOverride } from "./cli-output";
import { buildVoiceCommand, signInVoiceChatgpt } from "./voice-command";

/** What a checkout answers once `voice run` reached its action: a child runs only in Life.app's helper. */
const NOT_THE_HELPER = 2;
const OCTAL_RADIX = 8;

const makeVoiceCodexHome = async (
  prefix: string,
  authContent: string
): Promise<{ authFile: string; codexHome: string }> => {
  const root = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const codexHome = join(root, "codex");
  await mkdir(codexHome, { mode: 0o700, recursive: true });
  const authFile = join(codexHome, "auth.json");
  await writeFile(authFile, authContent, { mode: 0o600 });
  return { authFile, codexHome };
};

// Demo, 11 Dec 2026: launchd runs `voice run <child> --build=… --launch=…`; the command refused both as unknown
// options, so no voice child started.
describe("voice run", (): void => {
  it("voice-run-takes-launchd-stamps: the arguments launchd's plist carries parse as `voice run <child>`", async (): Promise<void> => {
    const launch = { args: [], binary: "/app/Helpers/voice-quiet", env: {} };
    const args = jobArgsOf("quiet", launch, "b1");
    const slot = { code: 0 };
    // A refused parse throws.
    await applyExitOverride(buildVoiceCommand(slot)).parseAsync(
      args.slice(args.indexOf("voice") + 1),
      { from: "user" }
    );
    expect(slot.code).toBe(NOT_THE_HELPER);
  });

  it("parses `voice sign-in-chatgpt` through commander", async (): Promise<void> => {
    const slot = { code: 0 };
    await applyExitOverride(buildVoiceCommand(slot)).parseAsync(
      ["sign-in-chatgpt"],
      { from: "user" }
    );
    expect(slot.code).toBe(NOT_THE_HELPER);
  });
});

describe("voice sign-in-chatgpt", (): void => {
  it("voice-sign-in-managed-preserves-login: ensures managed Codex first, passes dedicated CODEX_HOME, and preserves existing login files", async (): Promise<void> => {
    const existing = '{"token":"existing-voice-login"}\n';
    const { authFile, codexHome } = await makeVoiceCodexHome(
      "voice-signin-",
      existing
    );
    const calls: {
      args: string[];
      codexHome: string | undefined;
      path: string;
    }[] = [];
    const verifiedBinary: string = "/managed/versions/abc/codex";
    await signInVoiceChatgpt({
      codexHome,
      ensureCodex: (): Promise<string> => Promise.resolve(verifiedBinary),
      execve: (
        path: string,
        args: string[],
        env: Record<string, string>
      ): void => {
        calls.push({ args, codexHome: env.CODEX_HOME, path });
      },
    });
    expect(calls).toStrictEqual([
      { args: [verifiedBinary, "login"], codexHome, path: verifiedBinary },
    ]);
    expect(await readFile(authFile, "utf8")).toBe(existing);
    expect((await stat(codexHome)).mode.toString(OCTAL_RADIX)).toEndWith("700");
  });

  it("voice-sign-in-managed-failure-preserves-login: failed managed Codex install returns 1 without execve or touching login", async (): Promise<void> => {
    const existing = '{"token":"kept-on-failure"}\n';
    const { authFile, codexHome } = await makeVoiceCodexHome(
      "voice-signin-fail-",
      existing
    );
    let didExec = false;
    const errors: string[] = [];
    const code = await signInVoiceChatgpt({
      codexHome,
      ensureCodex: (): Promise<string> =>
        Promise.reject(new Error("Managed Codex download failed")),
      execve: (): void => {
        didExec = true;
      },
      onError: (message: string): void => {
        errors.push(message);
      },
    });
    expect([
      code,
      didExec,
      errors,
      await readFile(authFile, "utf8"),
    ]).toStrictEqual([1, false, ["Managed Codex download failed"], existing]);
  });
});
