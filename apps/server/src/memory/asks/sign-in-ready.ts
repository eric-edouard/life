import type { FindChromeOptions } from "../../core/chrome";
import { findSignInBrowser } from "../../core/chrome";

// Whether Life can sign in to a website for an agent's card on this computer (a `signin` need, the Vault plan of
// 17 Dec 2026): his phone's sign-in form, its private answer route (`POST /sign-in`) and Life's clean sign-in browser
// (`--remote-debugging-pipe`), which needs desktop Google Chrome on macOS or Windows, or Microsoft Edge on Windows.
// Without one, no `signin` card is asked.

/** Whether a `signin` card can be answered by a sign-in on this computer now. */
export const canSignInNow = (options?: FindChromeOptions): boolean =>
  findSignInBrowser(options) !== undefined;
