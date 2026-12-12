import { TEST } from "../core/paths";

// Outside `bun test` every fixture's paths (bridges, settings, memory, the agent service store) are his live ones: importing one
// from a script or `bun -e` would overwrite them. Imported first by each fixture and fake (scripts/gates/imports.test.ts
// checks it), this refuses the load instead.
if (!TEST) {
  throw new Error("test-data fixtures run only under bun test (NODE_ENV=test)");
}
