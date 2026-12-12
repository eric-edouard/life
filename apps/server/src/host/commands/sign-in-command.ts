import { Command } from "commander";
import { signInCodex } from "../../models/runtime-auth";
import type { SignInResult } from "../messaging/sign-in";
import {
  installClaude,
  signInClaude,
  signInOpenRouter,
} from "../messaging/sign-in";
import type { ExitSlot } from "./cli-output";
import { setExit } from "./cli-output";

export function buildSignInCommand(slot: ExitSlot): Command {
  const cmd = new Command("sign-in").description(
    "Sign in to OpenRouter, Codex or Claude in his browser"
  );
  cmd
    .command("openrouter")
    .description("Sign in to OpenRouter")
    .action(
      setExit(slot, async () =>
        resultCode(await signInOpenRouter((url) => console.log(`open: ${url}`)))
      )
    );
  cmd
    .command("codex")
    .description("Sign in to Codex")
    .action(setExit(slot, signInCodex));
  const claude = cmd.command("claude").description("Sign in or install Claude");
  claude
    .command("login", { hidden: true, isDefault: true })
    .description("Sign in to Claude")
    .action(setExit(slot, runClaudeSignIn));
  claude
    .command("install")
    .description("Install Claude Code")
    .action(
      setExit(slot, async () =>
        resultCode(await installClaude(() => console.log("installing")))
      )
    );
  return cmd;
}

function resultCode(result: SignInResult): number {
  if (result.error) {
    console.error(result.error);
  }
  return result.exitCode ?? Number(!result.ok);
}
async function runClaudeSignIn(): Promise<number> {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  try {
    return resultCode(await signInClaude(controller.signal));
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}
