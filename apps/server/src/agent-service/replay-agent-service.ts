// `bun apps/server/src/agent-service/replay-agent-service.ts`: Life's own agent service on one event of his matters replay (docs/operations.md,
// "The replay"), run per event by `scripts/evals/replay-life.ts` inside a replayed copy, its clock at the event. As production
// runs: the watcher's today (units published, the matter pass on arrival), then the agent service's ticks, every poll due
// (arrivals, messages, calls, answers, deadlines, the dispatch), until a tick ends with none of its turns open, at
// most `SETTLE_WITHIN`. Its writes go through its agent tool server (intents, kept and run in the copy). Refused anywhere but a
// replayed copy.

import { isReplayedCopy, MIN } from "../core/clock";
import { hostObserverReaders } from "../host/matters/observer-readers";
import { publishToday } from "../host/watcher/watch-index";
import { runMatterArrival } from "../memory/matters/matter-arrival";
import { openAgentService } from "./agent-service";
import { tick } from "./agent-service-cycle";

/** An event's turns past this are left cut; the next event's start ends them (`endTurnsCutByRestart`). */
const SETTLE_WITHIN = 20 * MIN;
/** The pause between ticks while a turn runs (the helper's own is 5 s). */
const TICK_MS = 2000;

if (!isReplayedCopy()) {
  throw new Error("replay-agent-service.ts runs in a replayed copy only");
}
// ponytail: no voice on the replay's arrival pass (the copy has no watcher store); chats and mail only.
const today = await publishToday();
await runMatterArrival(today.evidence, today.people, {
  readers: hostObserverReaders(),
});
const d = await openAgentService();
const isTurnOpen = (): boolean =>
  d.db.query("select 1 from turn where ended_at is null limit 1").get() !==
  null;
const until = performance.now() + SETTLE_WITHIN;
// Two quiet ticks in a row: a wake a poll queued is started by the next tick's turns due.
for (let quiet = 0; quiet < 2 && performance.now() < until; ) {
  // biome-ignore lint/performance/noAwaitInLoops: one tick at a time, as the helper ticks
  await tick(d, true);
  quiet = isTurnOpen() ? 0 : quiet + 1;
  await Bun.sleep(TICK_MS);
}
// Checkpointed before the driver reads its turns.
d.db.close();
process.exit(0);
