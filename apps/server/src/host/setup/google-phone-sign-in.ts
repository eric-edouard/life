import { MIN } from "../../core/clock";
import type { GogRunner } from "../../core/gog";
import { gogCall } from "../../core/gog";
import {
  applyGoogleConnectDefaults,
  confirmGoogleSignIn,
  googleAddArgs,
  prepareGoogleSignIn,
  SIGN_IN_NOT_FINISHED,
  signInWhyOf,
} from "./connect-google";

// Google's sign-in begun on this computer and finished on his phone: gog's own `--manual` flow prints the page's address
// and reads the redirect back on stdin, so the one-time code is never a process argument anyone on this computer can
// read. Same services, scopes, consent checks and defaults as `connectGoogle`.

const URL_LINE = /Visit this URL to authorize:\s*(https:\/\/\S+)\s/u;
const URL_MS = MIN / 2;
const FINISH_MS = 2 * MIN;

/** A Google sign-in waiting for his phone to send back where the page ended. */
export interface GoogleSignIn {
  cancel: () => Promise<void>;
  finish: (callback: string) => Promise<void>;
  url: string;
}

interface Options {
  /** How gog's one-off calls run (the client's credentials, the consent probes); a test passes its own. */
  run?: GogRunner;
  clientFile?: string;
}

/** gog's refusal in Life's words: its own are never shown, for they could quote what the phone sent. */
const whyOf = (stdout: string): string => {
  const why = signInWhyOf(stdout);
  return why === stdout ? SIGN_IN_NOT_FINISHED : why;
};

export async function startGoogleSignIn(
  address: string,
  o: Options = {}
): Promise<GoogleSignIn> {
  await prepareGoogleSignIn(address, o);
  const [cmd, { env }] = gogCall("auth", undefined, [
    ...googleAddArgs(address),
    "--manual",
  ]);
  const proc = Bun.spawn(cmd, {
    env,
    stderr: "pipe",
    stdin: "pipe",
    stdout: "pipe",
    windowsHide: true,
  });
  const stop = () => {
    proc.kill();
  };
  const cancel = async () => {
    stop();
    await proc.exited;
  };
  const stdout = new Response(proc.stdout).text();
  // gog prints the page on stderr, then waits; the rest is read and dropped so its pipe never fills.
  const found = Promise.withResolvers<string | undefined>();
  const drain = async () => {
    const decoder = new TextDecoder();
    let seen = "";
    for await (const chunk of proc.stderr) {
      seen = (seen + decoder.decode(chunk, { stream: true })).slice(-8192);
      const url = URL_LINE.exec(seen)?.[1];
      if (url !== undefined) {
        found.resolve(url);
      }
    }
    found.resolve(undefined);
  };
  drain().catch(() => found.resolve(undefined));
  const timer = setTimeout(stop, URL_MS);
  const url = await found.promise;
  clearTimeout(timer);
  if (url === undefined) {
    await cancel();
    throw new Error("Google’s sign-in didn’t start. Try again.");
  }
  return {
    cancel,
    finish: async (callback) => {
      const late = setTimeout(stop, FINISH_MS);
      try {
        await proc.stdin.write(`${callback}\n`);
        await proc.stdin.end();
        if ((await proc.exited) !== 0) {
          throw new Error(whyOf(await stdout));
        }
      } finally {
        clearTimeout(late);
      }
      await confirmGoogleSignIn(address, o.run);
      await applyGoogleConnectDefaults(address);
    },
    url,
  };
}
