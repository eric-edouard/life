// Ensure Zod schemas initialize before `@modelcontextprotocol/server` (imported by `../host/cli`) in compiled Bun bundles.
import "../core/settings";
import { main } from "../host/cli";
import { buildAgentServiceCommand } from "../host/commands/agent-service-command";
import { runVelopackHook } from "../host/windows/velopack";
import {
  postAgentServiceReportLine,
  printT3OwnerPairingCredential,
  runAgentService,
  runProviderSetupAsk,
} from "./agent-service";
import { migrateAgentServiceStore } from "./store/store-step";

// Velopack's installer and updater start the app with a `--veloapp-` hook: it runs that hook only and ends at once,
// before Life's own start (the Windows host among them): the imports above, paths.ts' re-run included, have run.
if (await runVelopackHook(process.argv.slice(2))) {
  process.exit(0);
}

// Life's command line and the app's helper binary: host's commands and the agent service's, from the top layer (nothing
// imports the agent service).

await main([
  (slot) =>
    buildAgentServiceCommand(slot, {
      migrate: ({ staged, state, store }) => {
        const result = migrateAgentServiceStore(store, state, {
          staged: Boolean(staged),
        });
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return 0;
      },
      providers: runProviderSetupAsk,
      reportLine: postAgentServiceReportLine,
      run: runAgentService,
      t3Pair: printT3OwnerPairingCredential,
    }),
]);
