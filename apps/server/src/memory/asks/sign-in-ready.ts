import { existsSync } from "node:fs";

import { CHROME } from "../../core/platform";

// Whether Life can sign in to a website for an agent's card on this Mac (a `signin` need, the Vault plan of 17 Dec 2026):
// his phone's sign-in form, its private answer route (`POST /sign-in`) and Life's clean sign-in browser, which needs
// Google Chrome on this Mac. Without Chrome no `signin` card is asked, so none waits on a sign-in nothing can do.

/** Whether a `signin` card can be answered by a sign-in on this Mac now: Chrome is there. */
export const canSignInNow = (): boolean =>
  CHROME !== undefined && existsSync(CHROME);
