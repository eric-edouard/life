import { z } from "zod";

import { writeJson } from "../../core/files";
import { ARCHIVE, archiveCheckpointPath } from "../archive/archived";
import { BRIDGES } from "../matrix/matrix-homeserver";
import { loginIdsOf } from "../matrix/matrix-login";
import { pendingWhatsappAdoption } from "./whatsapp-bridge-copy";

// Moving WhatsApp on Windows from its text-only link to the bridge. Setup's page reads `WhatsappSetup` from
// `GET /whatsapp` and posts `WhatsappAccountAnswer` to `POST /whatsapp/account`.

/** What `GET /whatsapp` answers. */
export interface WhatsappSetup {
  /**
   * The one question of the move, "Are your saved WhatsApp chats from this account?", asked while nothing proves the
   * account just linked is the saved chats' own. `number` is that account, `+<digits>`. Gone once answered or proven.
   */
  account?: { number: string };
  /** An old link is here and no bridge is signed in: offer Connect, though the network still reads as connected. */
  canMove?: true;
  /** The old text-only link: `idle` when there is none. Nothing links it anew: Messaging links the bridge. */
  state: string;
}

/**
 * His answer, naming the number he was shown. `same`: true stands as the proof; false signs that account out of the
 * bridge and leaves the archive untouched, so the network's row asks for a sign-in again. 204 taken (the question goes
 * at the next read); 409 the question changed or Life can't take it yet; 502 the sign-out failed, the question stays.
 */
export const WhatsappAccountAnswer = z.strictObject({
  number: z.string().regex(/^\+\d+$/u),
  same: z.boolean(),
});

/** The account the archive waits on, while it is still the bridge's one login. */
function askedAccount(dir: string, bridges: string) {
  const candidate = pendingWhatsappAdoption(dir);
  if (!candidate) {
    return undefined;
  }
  const logins = loginIdsOf("whatsapp", bridges);
  return logins.length === 1 && logins[0] === candidate.login
    ? candidate
    : undefined;
}

/** The login his saved chats may be from, by its digits; none when nothing is asked. */
export const askedWhatsappLogin = (dir = ARCHIVE, bridges = BRIDGES) =>
  askedAccount(dir, bridges)?.login;

/** His Yes stands as the proof: the checkpoint the copier would have written. Only the archive process calls it. */
export function adoptWhatsappArchive(
  login: string,
  dir = ARCHIVE,
  bridges = BRIDGES
) {
  const candidate = askedAccount(dir, bridges);
  if (candidate?.login !== login) {
    return false;
  }
  writeJson(archiveCheckpointPath("whatsapp-bridge", dir), candidate);
  return true;
}
