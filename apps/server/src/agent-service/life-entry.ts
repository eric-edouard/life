import { main } from "../host/cli";
import { buildDeskCommand } from "../host/commands/agent-service-command";
import { runVelopackHook } from "../host/windows/velopack";
import { postDeskReportLine, runDeskDaemon } from "./agent-service";

// Velopack's installer and updater start the app with a `--veloapp-` hook: it runs that hook only and ends at once,
// before Life's own start (the Windows host among them): the imports above, paths.ts' re-run included, have run.
if (runVelopackHook(process.argv.slice(2))) {
  process.exit(0);
}

// Life's command line and the app's helper binary: host's commands and the desk's, from the top layer (nothing
// imports the desk).

await main([
  (slot) =>
    buildDeskCommand(slot, {
      run: runDeskDaemon,
      reportLine: postDeskReportLine,
    }),
]);
