import { daysBefore } from "../../core/clock";
import { distanceM } from "../../core/distance";
import { writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  HOME_ARRIVAL,
  readHomeArrival,
} from "../../memory/intake/arrival-intake";
import { readCardLaters } from "../../memory/owner-requests/defer-owner-request";
import { dayStart, wall, zoneNow } from "../../memory/time/zone-store";
import { voiceServerMissing } from "../../voice-server/voice-server-call";
import { visits, whereAt } from "../../voice-server/voice-server-places";

// The agent service's tick step that keeps his last arrival home while a Later waits for it (`memory/intake/arrival-home.ts`, read by
// `laterUntilOf`): its own step before the gate, never inside it.

/** How near an arrival counts as home. */
const HOME_WITHIN_M = 150;

/**
 * Where he slept: his stay at the last 4:00 where he is. ponytail: his directory holds no home address (Contacts' is
 * text, with no point to compare stays with), so last night's place stands for home and a hotel is "home" while he
 * travels; his home's point once his directory carries one.
 */
async function readLaterHome(now: Date) {
  const zone = zoneNow();
  const { day } = wall(now.toISOString(), zone);
  const today = dayStart(day, zone, "04:00");
  const at = today <= now ? today : dayStart(daysBefore(day, 1), zone, "04:00");
  const [stay] = await whereAt(at.toISOString());
  return stay;
}

/**
 * While a Later waits for home (`deferredHome`, in force), keeps his newest arrival home since it in Life's state
 * (`HOME_ARRIVAL`), never his data; nothing of his is written. Never throws: the voice server unreadable leaves them to their 24 hours.
 */
export async function recordArrivalHome(now: Date) {
  const pins = readCardLaters();
  const arrived = readHomeArrival() ?? "";
  // Only the ones still waiting: in force, and written after his last arrival home.
  const [since] = [...pins.deferredHome]
    .filter(
      ([ref, at]) =>
        at > arrived && Date.parse(pins.deferred.get(ref) ?? "") > now.getTime()
    )
    .map(([, at]) => at)
    .toSorted();
  if (
    typeof since !== "string" ||
    since === "" ||
    (voiceServerMissing() ?? "") !== ""
  ) {
    return;
  }
  try {
    const home = await readLaterHome(now);
    const last = home
      ? (await visits({ from: since }))
          .filter((s) => distanceM(s, home) <= HOME_WITHIN_M)
          .map((s) => s.arrivedAt)
          .toSorted()
          .at(-1)
      : undefined;
    if (typeof last === "string" && last !== "" && last > arrived) {
      writeJson(HOME_ARRIVAL, { at: last });
    }
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "later.home" });
  }
}
