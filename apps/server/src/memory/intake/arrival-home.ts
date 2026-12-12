import { join } from "node:path";
import { DAY } from "../../core/clock";
import { readJson } from "../../core/files";
import { OUT } from "../store/memory-paths";

// His Later "when I'm home" (v4.1, bundle H): a `later` instruction naming home holds a check 24 hours (`laterOf`), and
// his next arrival home ends it sooner, worked out when read (`laterUntilOf`) from the last arrival home the agent service saw
// (kept by the agent service's `later_home` step, `agent-service/owner-requests/later-home.ts`).

/** A `later` instruction that waits for home, as written ("when I'm home", "once I get back home", "at home"), never a negated one. */
const HOME =
  /(?<!\bnot\s)\b(?:(?:when|once|until|till)\s+I(?:'m|\s+am|\s+get|\s+got|\s+arrive)(?:\s+back)?\s+home|at\s+home)\b/i;
/** Whether a `later` instruction's words ask to wait until he is home. Pure. */
export const isHomeLaterOf = (text: string) => HOME.test(text);

/** How long a Later that waits for home holds at most. */
export const HOME_LATER_FOR = DAY;

/** His last arrival home the agent service saw, while a Later waited for it (`recordArrivalHome`): Life's state, never his data. */
export const HOME_ARRIVAL = join(OUT, "home-arrival.json");

/** When he last arrived home, as the agent service saw it; none before. */
export const readHomeArrival = () =>
  readJson<{ at?: string }>(HOME_ARRIVAL)?.at;
