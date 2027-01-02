import { expect, spyOn, test } from "bun:test";

import { jobBench } from "../../test-support/job-bench";
import { listEvents } from "../store/housekeeping/events";
import { setSwitches } from "../store/housekeeping/switches";

const { admitFragment, appWith, audio, env, fake, withMai } = jobBench();

// Refusal body text from the cloud endpoint must reach neither logs nor stored events.
test("a refusal from MAI reaches neither the server's log nor its events: its kind says what happened", async () => {
  const app = appWith(withMai);
  setSwitches(env.db, { transcriber: "mai" });
  fake.respond = () =>
    new Response('{"detail":"Mia said hi"}', { status: 422 });
  const printed = spyOn(process.stdout, "write");
  try {
    await admitFragment(app, audio(60), 1);
    await app.s.worker.work();
    const events = listEvents(env.db, { limit: 500, since: "2000-01-01" });
    expect(events.some((e) => e.name.startsWith("mai."))).toBe(true);
    expect(printed.mock.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify([printed.mock.calls, events])).not.toContain("Mia");
  } finally {
    printed.mockRestore();
  }
});
