import { z } from "zod";

import { SOURCES } from "../../memory/units/sources";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { whatsappLive } from "../platform/whatsapp-live";

// Setup's half of moving WhatsApp from the old text-only link to the bridge: what `GET /whatsapp` reads and
// `POST /whatsapp/account` does.

/** What `GET /whatsapp` answers. */
interface WhatsappSetup {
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
const WhatsappAccountAnswer = z.strictObject({
  number: z.string().regex(/^\+\d+$/u),
  same: z.boolean(),
});

type Live = ReturnType<typeof whatsappLive>;
const linkedDoor = () => SOURCES.find((s) => s.linked !== undefined)?.linked;

export function readWhatsappSetup(
  live: Pick<Live, "status"> | undefined,
  asked = linkedDoor()?.askedLogin,
  isBridgeLinked = () => matrixService.isBridgeLinked("whatsapp")
): WhatsappSetup {
  const state = live?.status().state ?? "idle";
  const login = asked?.();
  const canMove = () => {
    try {
      return !isBridgeLinked();
    } catch {
      // A bridge just added holds no logins to read yet.
      return true;
    }
  };
  return {
    ...(login !== undefined && { account: { number: `+${login}` } }),
    ...(state !== "idle" && canMove() && { canMove: true as const }),
    state,
  };
}

/** The status his answer earns (`WhatsappAccountAnswer`). */
export async function answerWhatsappAccount(
  value: unknown,
  live: Pick<Live, "adopt">,
  asked = linkedDoor()?.askedLogin,
  signOut = () => matrixService.unlinkBridge("whatsapp")
): Promise<204 | 400 | 409 | 502> {
  const answer = WhatsappAccountAnswer.safeParse(value);
  if (!answer.success) {
    return 400;
  }
  const login = asked?.();
  if (login === undefined || answer.data.number !== `+${login}`) {
    return 409;
  }
  if (answer.data.same) {
    return live.adopt(login) ? 204 : 409;
  }
  try {
    await signOut();
    return 204;
  } catch {
    return 502;
  }
}
