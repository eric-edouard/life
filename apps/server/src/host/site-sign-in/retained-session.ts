import type { SignInBrowser } from "../../core/chrome";
import { findSignInBrowser, verifyChrome } from "../../core/chrome";
import { hostPlatform } from "../platform/host-platform";
import type { SignedInPage } from "./signed-in-page";
import type { SiteSession, SiteSignInResult } from "./site-sign-in";
import { launch, open, originOf, readPage, wordsOf } from "./site-sign-in";

const HTTPS = "https:";

export interface RetainedSessionOptions {
  chromeArgs?: readonly string[];
  chromePath?: string | undefined;
  findBrowser?: (options: { windows: boolean }) => SignInBrowser | undefined;
  onClosed?: () => void;
  profileDir: string;
  url: string;
  verify?: (
    chromePath: string,
    name: "Chrome" | "Edge"
  ) => Promise<void> | void;
  windows?: boolean;
}

/**
 * Reopens an explicitly opted-in retained browser profile on `url` (exact HTTPS origin) and verifies the site still
 * recognizes the session (no password/code login wall and still on `origin`). Never deletes `profileDir` on close.
 */
export async function openRetainedSession({
  chromeArgs = [],
  chromePath,
  findBrowser = findSignInBrowser,
  onClosed = (): void => undefined,
  profileDir,
  url,
  verify,
  windows = hostPlatform.windows,
}: RetainedSessionOptions): Promise<{
  outcome: "expired" | "signedIn";
  session?: SiteSession;
  why: string;
}> {
  const verifyBrowser =
    verify ??
    ((p: string, name: "Chrome" | "Edge"): Promise<void> =>
      verifyChrome(p, { name, windows }));
  if (new URL(url).protocol !== HTTPS) {
    throw new Error("a sign-in goes only to an https site");
  }
  const origin = originOf(url);
  const b = await launch(chromeArgs, origin, onClosed, {
    chromePath,
    findBrowser,
    keepProfile: true,
    profileDir,
    verify: verifyBrowser,
    windows,
  });
  try {
    await open(b, url);
    const state = await readPage(b);
    if (originOf(state.url) !== origin) {
      await b.close();
      return {
        outcome: "expired",
        why: "the site redirected away from its signed-in origin",
      };
    }
    if (state.password || state.code) {
      await b.close();
      return {
        outcome: "expired",
        why: "the site asked to sign in again",
      };
    }
    const page: SignedInPage = {
      isClosed: b.isClosed,
      origin,
      send: b.send,
      session: b.session,
    };
    const enterCode = (): Promise<SiteSignInResult> =>
      Promise.resolve({
        outcome: "unknown",
        why: "retained session does not accept a sign-in code",
      });
    return {
      outcome: "signedIn",
      session: { close: b.close, enterCode, origin, page },
      why: "signed in",
    };
  } catch (error: unknown) {
    await b.close();
    return { outcome: "expired", why: wordsOf(error, "") };
  }
}
