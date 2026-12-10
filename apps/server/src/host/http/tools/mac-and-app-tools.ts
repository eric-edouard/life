import { z } from "zod";
import { openMacStep } from "../../mac-steps";
import { revokePairedApp } from "../../oauth-store";
import {
  connectorWriteOf,
  sharedWrite,
  writeAuthorizationOf,
} from "./shared-write";

// The Settings screen's two writes outside the gate, his token only (his yes of 9 Dec 2026): a Mac step opened on his
// Mac (`openMacStep`), and a paired app revoked (`revokePairedApp`). The main session has both at its door, on his words.
// Neither ever takes a key or a sign-in: those are Mac steps, taken on the Mac.

/** His ask to open a Mac step on his Mac: changes nothing itself. */
export const OPEN_MAC_STEP = sharedWrite({
  access: "reversible",
  door: { fields: { said: z.string().min(1).max(2000) } },
  doorRoles: ["main"],
  input: z.object({
    said: z
      .string()
      .min(1)
      .max(2000)
      .optional()
      .describe(
        "His words of this ask, verbatim; required except for a verified phone tap"
      ),
    step: z
      .string()
      .min(1)
      .max(100)
      .describe("A Mac step's `id`, as `read_settings`' `macSteps` give it"),
  }),
  isHisOnly: true,
  name: "open_mac_step",
  run: async ({ said, step }, caller) => {
    writeAuthorizationOf(caller, said);
    const opened = await openMacStep(step);
    caller.acted({ kind: "done" });
    return opened;
  },
  says: [
    "Open a Mac step on his Mac.",
    "Open one Mac step on his Mac: `step`, a step's `id` as `read_settings`' `macSteps` give it (with its status: `done`, `needed`, `waiting`, `broken`). Its pane opens there (Life's setup window, or System Settings for a permission) with a notification, in case his Mac is locked; the step then reads `waiting` until its status changes. It changes nothing itself: he takes the key or sign-in on his Mac. Never take a key, a password or a sign-in in words: say it is a Mac step and open it. Returns `{id, status}`.",
  ],
});

/** His revoke of one paired app: its tokens end at once. */
export const REVOKE_PAIRED_APP = sharedWrite({
  access: "write",
  door: {
    fields: { said: z.string().min(1).max(2000) },
    omit: ["confirmed"],
  },
  doorRoles: ["main"],
  input: z.object({
    client: z
      .string()
      .min(1)
      .max(500)
      .describe("The app's `client`, as `read_settings`' `pairedApps` give it"),
    confirmed: z
      .boolean()
      .optional()
      .describe('Verified phone only: his tap on "Are you sure?" in his app'),
    said: z
      .string()
      .min(1)
      .max(2000)
      .optional()
      .describe(
        "His words of this ask, verbatim; required except for a verified phone tap"
      ),
  }),
  isHisOnly: true,
  name: "revoke_paired_app",
  run: ({ client, confirmed, said }, caller) => {
    const authorization = writeAuthorizationOf(caller, said, confirmed);
    if (caller.surface === "connector" && !authorization.confirmed) {
      throw new Error(
        'Not done: revoking an app needs his "Are you sure?" first (`confirmed`).'
      );
    }
    const words =
      authorization.from === "tap" ? undefined : authorization.words;
    if (words !== undefined && caller.isSpoken(words)) {
      throw new Error(
        "Not done: an app is revoked only on typed words or a tap; ask him to type it or revoke it in Settings."
      );
    }
    const revoked = revokePairedApp(
      client,
      words ?? "his tap in his app",
      words === undefined ? "tap" : "typed"
    );
    caller.acted({ kind: "done" });
    return Promise.resolve(revoked);
  },
  says: [
    'After his "Are you sure?": revoke a paired app.',
    "Revoke one of his paired apps: `client`, as `read_settings`' `pairedApps` give it (`name`, `agent` for an agent's pairing, `isPhone`). Its tokens are refused from its next call, it never refreshes again, and a phone's link to his Mac ends at its next connection; pairing it again takes a new code on his Mac (a Mac step). The connector only: his confirming tap (`confirmed`). Ask Life only: on typed words, never spoken. Returns `{client, name, revoked}`.",
  ],
});

export const MAC_AND_APP_TOOLS = [
  connectorWriteOf(OPEN_MAC_STEP),
  connectorWriteOf(REVOKE_PAIRED_APP),
];
