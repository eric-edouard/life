import { type NightEvent, nightly } from "../night/nightly";

function printNightEvent(event: NightEvent) {
  switch (event.kind) {
    case "offline":
      console.log("offline: no tick");
      break;
    case "other-install":
      console.log(`another Life runs here (${event.note}): no tick`);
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
}
export async function runNightlyCommand(days: number, force?: boolean) {
  return Number((await nightly(days, force, printNightEvent)).failed > 0);
}
