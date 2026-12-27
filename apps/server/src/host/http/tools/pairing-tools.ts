import { z } from "zod";

import { reportToDeveloper } from "../../../core/developer-reporting";
import { LIFE_STATE_DIR } from "../../../core/paths";
import { notDone } from "../../../core/refused";
import { clearVoiceLiveActivityTokens } from "../../../phone-push/voice-server-push";
import { mintPairingCode } from "../../connector/oauth";
import {
  hasPairedPhone,
  isPairedPhoneClient,
  revokePairedApp,
} from "../../connector/oauth-store";
import { isOwnersApp } from "../../connector/tool-call";
import type { Caller } from "../../connector/tool-call";
import { recordOwnerChange } from "../../health/owner-changes";
import type { ConnectorTool, LifeServer } from "../mcp-tool";
import { connectorTool } from "../mcp-tool";
import { sharedWrite, writeAuthorizationOf } from "./shared-write";

// Pairing writes: revoking a paired app (`revokePairedApp`, his token or the main session on his typed words; his yes
// of 9 Dec 2026) and minting a fresh ordinary-app pairing code from his phone or Mac app (`mintPairingCode`, his yes of
// 17 Dec 2026).

/**
 * His tap on his phone or Mac app, never an agent's or another paired app's: mints a fresh one-use code, good for 5
 * minutes, that approves an ordinary app; it replaces any live code and never grants phone authority.
 */
export const MINT_PAIRING_CODE = connectorTool({
  access: "write",
  input: z.object({}),
  isHisOnly: true,
  name: "mint_pairing_code",
  ownerAppOnly: "phoneOrMac",
  run: (
    _args: Record<string, never>,
    caller: Caller<LifeServer>
  ): Promise<{ code: string; expiresAt: string }> => {
    if (!isOwnersApp(caller)) {
      throw notDone("only his phone or Mac app may mint a pairing code.");
    }
    const minted = mintPairingCode();
    recordOwnerChange({
      act: "paired-app",
      allowedBy: "his tap in his app",
      from: "tap",
      ref: "pairing-code",
      what: "minted a pairing code",
    });
    return Promise.resolve(minted);
  },
  says: "Mints a pairing code on his phone or Mac app.",
  surfaces: ["connector"],
});

export const PAIRING_TOOLS: readonly ConnectorTool[] = [MINT_PAIRING_CODE];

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
      .describe(
        'Verified phone or Mac app only: his tap on "Are you sure?" in his app'
      ),
    said: z
      .string()
      .min(1)
      .max(2000)
      .optional()
      .describe(
        "His words of this ask, verbatim; required except for a verified phone or Mac app tap"
      ),
  }),
  isHisOnly: true,
  name: "revoke_paired_app",
  run: async ({ client, confirmed, said }, caller) => {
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
    const wasPhone = isPairedPhoneClient(client);
    const revoked = revokePairedApp(
      client,
      words ?? "his tap in his app",
      words === undefined ? "tap" : "typed"
    );
    if (wasPhone) {
      await clearVoiceLiveActivityTokens(client, {
        clearAsks: !hasPairedPhone(),
      });
    }
    reportToDeveloper(LIFE_STATE_DIR, {
      event: "app_revoked",
      kind: wasPhone ? "phone" : "other",
    });
    caller.acted({ kind: "done", what: `Revoked ${revoked.name}` });
    return revoked;
  },
  says: [
    'After his "Are you sure?": revoke a paired app.',
    "Revoke one of his paired apps: `client`, as `read_settings`' `pairedApps` give it (`name`, `agent` for an agent's pairing, `isPhone`). Its tokens are refused from its next call, it never refreshes again, and a phone's link to his Mac ends at its next connection; pairing it again takes a new code on his Mac (a Mac step). The connector only: his confirming tap (`confirmed`). Ask Life only: on typed words, never spoken. Returns `{client, name, revoked}`.",
  ],
});
