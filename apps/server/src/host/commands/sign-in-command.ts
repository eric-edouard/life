import { Command } from "commander";
import {
  installClaude,
  signInClaude,
  signInOpenRouter,
} from "../messaging/sign-in";
import type { ExitSlot } from "./cli-output";
import { setExit } from "./cli-output";
/** Builds `bun life sign-in` (`openrouter | claude [install]`). Zero options on `sign-in` itself. */
export function buildSignInCommand(slot: ExitSlot): Command {
  const cmd = new Command("sign-in").description(
    "Sign in to OpenRouter or Claude in his browser"
  );
  cmd
    .command("openrouter")
    .description("Sign in to OpenRouter")
    .action(setExit(slot, () => signInOpenRouter()));
  const claude = cmd.command("claude").description("Sign in or install Claude");
  claude
    .command("login", { hidden: true, isDefault: true })
    .description("Sign in to Claude")
    .action(setExit(slot, () => signInClaude()));
  claude
    .command("install")
    .description("Install Claude Code")
    .action(setExit(slot, () => installClaude()));
  return cmd;
}
