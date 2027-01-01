// The code that pairs a new phone, shown on a phone already paired (the owner's "Build all of it", 1 Jan 2027): his
// phone's app alone, after its Face ID, and over the Mac link alone. Never a connector tool, an agent or another app:
// `mint_pairing_code` still makes ordinary codes only.

import { Hono } from "hono";

import { HEADERS, text } from "../connector/connector-http";
import { recordOwnerChange } from "../health/owner-changes";
import { mintPhonePairLink } from "../processes/phone-pair-link";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";

const CONFLICT = 409;

/** `POST /phone/new-phone-code`: the whole `life://pair` link, for the phone to draw and never keep. */
export const newPhoneRoutes = (
  mint = mintPhonePairLink,
  record: typeof recordOwnerChange = recordOwnerChange
): Hono<Admitted> =>
  new Hono<Admitted>().post(
    "/phone/new-phone-code",
    requireOwnerRoute("phone", {
      macLink: true,
      macLinkMessage:
        "Show the code on your computer: open Life there, then Pair an app.",
    }),
    async (c) => {
      const minted = await mint();
      if ("problem" in minted) {
        return text(minted.problem, CONFLICT);
      }
      record({
        act: "paired-app",
        allowedBy: "his tap in his app",
        from: "tap",
        ref: c.get("auth").clientId,
        what: "showed a new phone's pairing code",
      });
      return Response.json(minted, { headers: HEADERS });
    }
  );
