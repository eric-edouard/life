import type { NightEvent } from "../night/nightly";
import { nightly } from "../night/nightly";

const printNightEvent = (event: NightEvent): void => {
  switch (event.kind) {
    case "offline":
      console.log("offline: no tick");
      break;
    case "other-install":
      console.log(`another Life runs here (${event.note}): no tick`);
      break;
    case "paused":
      console.log("the memory's model is paused: no memory work");
      break;
    case "past":
      console.log(JSON.stringify({ past: event.result }));
      break;
    case "report":
      console.log(
        event.id ? `report delivered: ${event.id}` : "report not delivered"
      );
      break;
    default:
      break;
  }
};
export const runNightlyCommand = async (
  days: number,
  force?: boolean
): Promise<number> =>
  Number((await nightly(days, force, printNightEvent)).failed > 0);
