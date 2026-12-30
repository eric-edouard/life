import { z } from "zod";

import type { Send } from "../platform/browser-pipe";

const CookiesResult = z.object({ cookies: z.array(z.unknown()) });
const FIRST_ERROR_STATUS = 400;

export interface RetainedCheckBrowser {
  guard: { blockedHost?: string; status?: number };
  send: Send;
  session: string;
}

export interface RetainedCheckPage {
  code: boolean;
  password: boolean;
  ready: boolean;
  url: string;
}

/**
 * Positive check that a reused retained profile is already signed in after navigating to `startUrl`:
 * requires a loaded <400 page on the allowed origin, no login/code fields, no refused host,
 * a redirect away from the requested login pathname, and at least one cookie on `origin`.
 */
export async function isRetainedSessionSignedIn(
  b: RetainedCheckBrowser,
  origin: string,
  startUrl: string,
  page: RetainedCheckPage
): Promise<boolean> {
  if (
    !page.ready ||
    page.password ||
    page.code ||
    b.guard.blockedHost !== undefined ||
    b.guard.status === undefined ||
    b.guard.status >= FIRST_ERROR_STATUS
  ) {
    return false;
  }
  const start = new URL(startUrl);
  const current = new URL(page.url);
  if (current.origin !== origin || current.pathname === start.pathname) {
    return false;
  }
  const { cookies } = CookiesResult.parse(
    await b.send("Network.getCookies", { urls: [origin] }, b.session)
  );
  return cookies.length > 0;
}
