import { findChrome } from "../../core/chrome";
import { WINDOWS } from "../../core/platform";

// Whether Life can sign in to a website for an agent's card on this computer (a `signin` need, the Vault plan of
// 17 Dec 2026): his phone's sign-in form, its private answer route (`POST /sign-in`) and Life's clean sign-in browser
// (`--remote-debugging-pipe`), which needs desktop Google Chrome on macOS. Windows stays disabled until pipe
// inheritance is verified on a real Windows runner. Without Chrome no `signin` card is asked.

/** Whether a `signin` card can be answered by a sign-in on this computer now. */
export const canSignInNow = (): boolean =>
  !WINDOWS && findChrome() !== undefined;
