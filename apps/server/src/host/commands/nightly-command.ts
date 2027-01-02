import type { NightEvent } from "../night/nightly";
import { nightly } from "../night/nightly";

const writeOut = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const printNightEvent = (event: NightEvent): void => {
  switch (event.kind) {
    case "offline":
    case "paused":
      writeOut(
        event.kind === "offline"
          ? "offline: no tick"
          : "the memory's model is paused: no memory work"
      );
      break;
    case "other-install":
      writeOut(`another Life runs here (${event.note}): no tick`);
      break;
    case "past":
      writeOut(JSON.stringify({ past: event.result }));
      break;
    case "report":
      writeOut(
        event.id !== null && event.id !== ""
          ? `report delivered: ${event.id}`
          : "report not delivered"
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
