import {
  connectorOrigin,
  phonePairProblemOf,
} from "../connector/connector-http";
import { macLinkAddress } from "../connector/mac-link";
import { pairPhone } from "../connector/oauth-store";
import { hostPlatform } from "../platform/host-platform";
import { pairLinkOf } from "./voice";

/** A phone's whole pairing link, as the computer's own window shows it: one use, 5 minutes, in place of any live code. Or why it can't be made. */
export async function mintPhonePairLink(): Promise<
  { expiresAt: string; link: string } | { problem: string }
> {
  const origin = connectorOrigin() ?? "";
  const mac = origin
    ? await hostPlatform.pairAddress(macLinkAddress)
    : undefined;
  const problem = phonePairProblemOf(origin, {
    hasMacLink: mac !== undefined,
    windows: hostPlatform.phoneNeedsReachableAddress,
  });
  if (typeof problem === "string" && problem.length > 0) {
    return { problem };
  }
  const direct = hostPlatform.phoneNeedsReachableAddress && !mac;
  const life = direct ? origin.replace(/\/+$/, "") : origin;
  const { code, expiresAt, phoneProof, activityProof } = pairPhone(
    direct ? life : undefined
  );
  return {
    expiresAt,
    link: pairLinkOf(life, code, mac, phoneProof, activityProof),
  };
}
