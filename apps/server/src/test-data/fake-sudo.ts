import "./only-in-tests";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

// A made-up sudo for tests and the phone proof, answering as sudo 1.9.17 on macOS 27 did (the hosted probe of
// 23 Dec 2026): the prompt on stderr with no newline, three tries, `sudo: no password was provided` once stdin closes.
// It runs nothing as root: what the command "does" is what its script says. It records every call's arguments,
// environment, folder and stdin in its own log.

/** What the fake does. */
export interface SudoScript {
  /** The one password it takes. */
  password: string;
  /** Tries before it gives up: sudo's `passwd_tries`. */
  tries?: number;
  /** `silent`: the user's rules never ask. `mute`: it prints no prompt and waits for stdin to close. */
  asks?: "mute" | "prompt" | "silent";
  /** The command: what it says, its exit code, and a file it waits for before ending. */
  output?: string;
  exitCode?: number;
  waitFor?: string;
  /** It says the password it was given, as a careless command would. */
  echoesPassword?: boolean;
  /** The command is one this user may not run. */
  isNotAllowed?: boolean;
}

/** One call: the arguments after `sudo`, the environment, the folder, and every byte of stdin. */
const SudoCall = z.object({
  args: z.array(z.string()),
  cwd: z.string(),
  env: z.record(z.string(), z.string()),
  stdin: z.string(),
});
export type SudoCall = z.infer<typeof SudoCall>;

const source = (script: SudoScript, log: string) => `#!${process.execPath}
const fs = require("node:fs");
const script = ${JSON.stringify(script)};
const log = ${JSON.stringify(log)};
const args = process.argv.slice(2);
const prompt = args[args.indexOf("-p") + 1];
const isCheck = args.includes("-v");
let stdin = "";
let isClosed = false;
let wake = () => {};
process.stdin.on("data", (chunk) => { stdin += chunk.toString("utf-8"); wake(); });
process.stdin.on("end", () => { isClosed = true; wake(); });
let taken = 0;
const line = async () => {
  for (;;) {
    const end = stdin.indexOf("\\n", taken);
    if (end !== -1) {
      const got = stdin.slice(taken, end);
      taken = end + 1;
      return got;
    }
    if (isClosed) return undefined;
    await new Promise((resolve) => { wake = resolve; });
  }
};
const done = (code) => {
  fs.appendFileSync(log, JSON.stringify({ args, cwd: process.cwd(), env: process.env, stdin }) + "\\n");
  process.exit(code);
};
const say = (text) => fs.writeSync(2, text);
(async () => {
  const asks = script.asks ?? "prompt";
  if (asks === "mute") {
    while (!isClosed) await new Promise((resolve) => { wake = resolve; });
    done(1);
  }
  if (asks === "prompt") {
    let password;
    for (let tried = 1; ; tried += 1) {
      // In two pieces, as a pipe may give it.
      say(prompt.slice(0, 7));
      await Bun.sleep(5);
      say(prompt.slice(7));
      password = await line();
      if (password === script.password) break;
      if (password === undefined) {
        say("\\nsudo: no password was provided\\nsudo: 1 incorrect password attempt\\n");
        done(1);
      }
      if (tried >= (script.tries ?? 3)) {
        say("sudo: " + tried + " incorrect password attempt\\n");
        done(1);
      }
      say("\\nSorry, try again.\\n");
    }
  }
  if (isCheck) done(0);
  if (script.isNotAllowed) {
    say("Sorry, user is not allowed to execute this command.\\n");
    done(1);
  }
  if (script.echoesPassword) fs.writeSync(1, "you typed " + script.password + "\\n");
  fs.writeSync(1, script.output ?? "");
  while (script.waitFor && !fs.existsSync(script.waitFor)) await Bun.sleep(10);
  done(script.exitCode ?? 0);
})();
`;

/** A fake sudo at `path` doing `script`, and the calls made to it. */
export const fakeSudo = (script: SudoScript) => {
  const dir = mkdtempSync(join(tmpdir(), "life-fake-sudo-"));
  const path = join(dir, "sudo");
  const log = join(dir, "calls.jsonl");
  writeFileSync(path, source(script, log));
  chmodSync(path, 0o755);
  return {
    calls: (): SudoCall[] =>
      existsSync(log)
        ? readFileSync(log, "utf-8")
            .split("\n")
            .filter(Boolean)
            .map((l) => SudoCall.parse(JSON.parse(l)))
        : [],
    dir,
    path,
  };
};
