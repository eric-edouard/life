import { writeJson } from "../../core/files";
import { ARCHIVE, archiveCheckpointPath } from "../archive/archived";
import { BRIDGES } from "../matrix/matrix-homeserver";
import { loginIdsOf } from "../matrix/matrix-login";
import { pendingWhatsappAdoption } from "./whatsapp-bridge-copy";

// Moving WhatsApp on Windows from its text-only link to the bridge: the account asked about, and his Yes
// (`linked` on its descriptor; setup's half is `host/windows/whatsapp-move.ts`).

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
