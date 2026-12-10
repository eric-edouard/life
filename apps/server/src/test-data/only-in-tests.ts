import { TEST } from "../core/paths";

// Fixtures that write under the live folders (`BRIDGES`) point there for real outside `bun test`: importing one from a
// script or `bun -e` would overwrite his bridges. Imported first by each such fixture, this refuses the load instead.
if (!TEST) {
  throw new Error("test-data fixtures run only under bun test (NODE_ENV=test)");
}
