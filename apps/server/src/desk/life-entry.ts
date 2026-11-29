import { main } from "../host/cli";
import { runVelopackHook } from "../host/windows/velopack";
import { desk } from "./desk-helper";

// Velopack's installer and updater start the app with a `--veloapp-` hook: it runs that hook only and ends at once,
// before any of Life starts (the Windows host among them).
if (runVelopackHook(process.argv.slice(2))) {
  process.exit(0);
}

// Life's command line and the app's helper binary: host's commands and the desk's, from the top layer (nothing
// imports the desk).

await main({ desk });
