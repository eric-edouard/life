import { z } from "zod";
import { notDone } from "../../../core/refused";
import { revokePairedApp } from "../../connector/oauth-store";
import { sharedWrite, writeAuthorizationOf } from "./shared-write";

// His revoke of one of his paired apps (`revokePairedApp`), his token only (his yes of 9 Dec 2026); the main session has
// it at its agent tool server, on his words.

/** His revoke of one paired app: its tokens end at once. */
export const REVOKE_PAIRED_APP = sharedWrite({
  access: "write",
  agentTool: {
    fields: { said: z.string().min(1).max(2000) },
    omit: ["confirmed"],
  },
  allowedAgentRoles: ["main"],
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
    if (caller.needsTapConfirm && !authorization.confirmed) {
      throw notDone(
        'revoking an app needs his "Are you sure?" first (`confirmed`).'
      );
    }
    const words =
      authorization.from === "tap" ? undefined : authorization.words;
    if (words !== undefined && caller.isSpoken(words)) {
      throw notDone(
        "an app is revoked only on typed words or a tap; ask him to type it or revoke it in Settings."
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
