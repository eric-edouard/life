import type { FindLifeBrowserOptions } from "../../core/chrome";
import { findLifeBrowser } from "../../core/chrome";

// Whether Life can sign in to a website for an agent's card on this computer (a `signin` need, the Vault plan of
// 17 Dec 2026): his phone's sign-in form, its private answer route (`POST /sign-in`) and Life's own browser, which
// ships with it. Without that browser (a checkout), no `signin` card is asked.

/** Whether a `signin` card can be answered by a sign-in on this computer now. */
export const canSignInNow = (options?: FindLifeBrowserOptions): boolean =>
  findLifeBrowser(options) !== undefined;
