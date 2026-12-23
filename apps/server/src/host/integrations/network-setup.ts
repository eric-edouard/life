import type { BridgeCheck } from "../bridges/bridge-check";

// What setting a messaging app up asks next, as one word per app: the phone's setup follows it and combines no flags
// (`bridgeLinked`, `needsSignIn` and `off` overlap). A check that failed says nothing of the person.

/**
 * `finish`: started at the computer, never linked. `sign_in_again`: it was linked and the app ended it. `needs_keys`: its
 * own keys are missing, which only the computer takes. `off`: he turned it off. `offered`: never touched, can be added.
 */
export type NetworkSetup =
  | "connected"
  | "finish"
  | "needs_keys"
  | "off"
  | "offered"
  | "sign_in_again"
  | "unknown";

/** The facts it rests on. */
export interface NetworkSetupFacts {
  /** What its bridge or linked device says; undefined when there was nothing to check. */
  check: BridgeCheck | undefined;
  /** Whether Life holds messages of it. */
  hasMessages: boolean;
  /** Read by an old link of its own or by imports, its bridge not added (WhatsApp on Windows). */
  isLinkedDevice: boolean;
  /** Its source is on. */
  isOn: boolean;
  /** It takes keys the person makes on its own site: this build carries none of Life's for it. */
  takesOwnKeys: boolean;
}

/** The next thing to do for a messaging app; undefined when nothing can be offered for it. Pure. */
export function networkSetupOf({
  check,
  hasMessages,
  isLinkedDevice,
  isOn,
  takesOwnKeys,
}: NetworkSetupFacts): NetworkSetup | undefined {
  // A device of its own has a check only while it is linked: without one, its messages are an import.
  if (isLinkedDevice && check === undefined) {
    return "offered";
  }
  if (!isOn && (check?.signedIn === true || hasMessages)) {
    return "off";
  }
  if (check?.signedIn === true) {
    return "connected";
  }
  if (check?.needsKeys === true) {
    return takesOwnKeys ? "needs_keys" : "finish";
  }
  // Checked and neither linked nor signed out: the check itself failed.
  if (check !== undefined && check.needsSignIn !== true) {
    return "unknown";
  }
  if (check !== undefined && (isLinkedDevice || check.isAdded === true)) {
    return isLinkedDevice || hasMessages ? "sign_in_again" : "finish";
  }
  return takesOwnKeys ? undefined : "offered";
}
