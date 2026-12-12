import "../../test-data/only-in-tests";
// One launch budget for tests that start a real runtime process: a loaded Mac (load 10 to 35) takes far longer than
// production's 30 s to start bun or pi, and the test timeout outlasts the launch so a slow launch fails with its own message.

/** A runtime test's `launchWithin`. */
export const TEST_LAUNCH_WITHIN_MS = 120_000;
/** A runtime test's own timeout: the launch's budget and room for the rest. */
export const TEST_RUNTIME_TIMEOUT_MS = TEST_LAUNCH_WITHIN_MS + 30_000;
