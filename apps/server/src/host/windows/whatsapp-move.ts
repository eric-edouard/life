import { SOURCES } from "../../memory/units/sources";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { WhatsappSetup } from "../../sources/whatsapp/whatsapp-account";
import { WhatsappAccountAnswer } from "../../sources/whatsapp/whatsapp-account";
import type { whatsappLive } from "../platform/whatsapp-live";

// Setup's half of moving WhatsApp from the old text-only link to the bridge: what `GET /whatsapp` reads and
// `POST /whatsapp/account` does.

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
