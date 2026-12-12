import "../../test-data/only-in-tests";
import type { Exchange } from "../../core/session-exchanges";
import type { Run, RunEnd, Runtime, Update } from "../runtimes/contract";
import { PrePromptCancelled, SessionLive } from "../runtimes/contract";

// A runtime for tests: sessions in memory. The test plays the agent (its agent tool server calls and its turn's end) and sets what
// the runtime does: fail, forget a session, run a turn of his, end a run (with the usage it reports).

export function fakeRuntime() {
  const sessions = new Map<string, { running: boolean }>();
  /** Each session's last run, ended by `exit`. */
  const runs = new Map<string, (end: RunEnd) => void>();
  /** Each session's pending `begun`, settled by `begin` or, failing, by `exit`. */
  const begins = new Map<
    string,
    { fail: (e: Error) => void; ok: () => void }
  >();
  /** Each talking session's `onUpdate`. */
  const hearers = new Map<string, (u: Update) => void>();
  /** Set by `holdBegun`: a run is under way only when the test says. */
  let isBegunHeld = false;
  /** Sessions started, so a forgotten session's ref is never given again. */
  let startedCount = 0;
  /** Each session's last run. */
  const lastRuns = new Map<string, Run>();
  const run = (ref: string) => {
    const r = {
      begun: isBegunHeld
        ? new Promise<void>((ok, fail) => begins.set(ref, { fail, ok }))
        : Promise.resolve(),
      ended: new Promise<RunEnd>((resolve) => runs.set(ref, resolve)),
      step: (): string | undefined => fake.step,
    };
    lastRuns.set(ref, r);
    return r;
  };
  /** Each session's exchanges, as its file would hold them (`readExchanges`). */
  const exchanges = new Map<string, Exchange[]>();
  const fake = {
    /** Settles the session's last run as under way (after `holdBegun`). */
    begin(ref: string) {
      begins.get(ref)?.ok();
    },
    /** Why the runtime can't run, as `Runtime.block`; none: it can. */
    blocked: undefined as string | undefined,
    /** The sessions compacted (`compact`), in order: each runs until the test ends it (`exit`). */
    compacted: [] as string[],
    /** The sessions opened on his Mac (`continueOnMac`), in order: each then runs until the test closes it. */
    continued: [] as string[],
    /** Runs inside `send` before it answers: a turn that calls the agent tool server before its runtime's CLI returns. */
    duringSend: undefined as (() => Promise<void>) | undefined,
    /** Runs inside `steer` before it answers: a steer on its way. */
    duringSteer: undefined as (() => Promise<void>) | undefined,
    /** Runs inside `talk` while opening (before prompting): lets tests race Stop against session opening. */
    duringTalk: undefined as
      | ((signal?: AbortSignal) => Promise<void>)
      | undefined,
    exchanges,
    /** Ends the session's last run, as its process exiting: with the `usage` it reports and, failed, its `why`; `isBegunLate`: its `begun` settles just after, as a transcript poll does. */
    exit(
      ref: string,
      ok = true,
      {
        isBegunLate = false,
        usage,
        why,
      }: Partial<Omit<RunEnd, "ok">> & { isBegunLate?: boolean } = {}
    ) {
      const s = sessions.get(ref);
      if (s) {
        s.running = false;
      }
      runs.get(ref)?.({ ok, usage, why });
      if (isBegunLate) {
        begins.get(ref)?.ok();
      } else {
        begins.get(ref)?.fail(new Error("it ended before it began"));
      }
    },
    /** Plays what a talk's model says and does as it goes. */
    hear(ref: string, u: Update) {
      hearers.get(ref)?.(u);
    },
    /** From now on a run is under way only on `begin(ref)` (else it fails on `exit`), not as it is launched. */
    holdBegun() {
      isBegunHeld = true;
    },
    /** While set, `start` and `send` throw, as a CLI that fails. */
    isFailing: false as boolean,
    /** It refuses every steer, as a runtime that can't. */
    isSteerless: false as boolean,
    /** The sessions `keep` kept, in order. */
    kept: [] as string[],
    runtime: {
      block: (): Promise<string | undefined> => Promise.resolve(fake.blocked),
      cancel(ref) {
        if (sessions.get(ref)?.running && hearers.has(ref)) {
          fake.exit(ref, false, { why: "cancelled" });
        }
        return Promise.resolve();
      },
      async compact(_agent, ref) {
        if (sessions.get(ref)?.running) {
          throw new SessionLive(`session ${ref} is running`);
        }
        sessions.set(ref, { running: true });
        fake.compacted.push(ref);
        const end = await run(ref).ended;
        if (!end.ok) {
          throw new Error(end.why ?? "it did not compact");
        }
        return end.usage;
      },
      continueOnMac(_agent, ref) {
        const s = sessions.get(ref);
        if (s) {
          s.running = true;
        }
        fake.continued.push(ref);
        return Promise.resolve();
      },
      keep(_agent, ref) {
        if (sessions.get(ref)?.running) {
          return Promise.reject(new SessionLive(`session ${ref} is running`));
        }
        fake.kept.push(ref);
        return Promise.resolve();
      },
      readExchanges: (ref: string) => Promise.resolve(exchanges.get(ref) ?? []),
      async send(_agent, ref, message) {
        const s = sessions.get(ref);
        if (s?.running) {
          throw new SessionLive(`session ${ref} is running`);
        }
        if (fake.isFailing || !s) {
          throw new Error(`cannot run ${ref}`);
        }
        s.running = true;
        fake.said.push({ message, ref });
        await fake.duringSend?.();
        return run(ref);
      },
      start(agent, brief) {
        if (fake.isFailing) {
          return Promise.reject(new Error("cannot start"));
        }
        startedCount += 1;
        const ref = `${agent.id}-${startedCount}`;
        sessions.set(ref, { running: true });
        fake.said.push({
          message: brief,
          ref,
          rules: agent.rules,
          title: agent.title,
        });
        return Promise.resolve({ ...run(ref), link: `fake://${ref}`, ref });
      },
      state(ref) {
        const s = sessions.get(ref);
        if (!s) {
          return Promise.resolve("gone");
        }
        return Promise.resolve(s.running ? "running" : "idle");
      },
      async steer(ref, text) {
        await fake.duringSteer?.();
        // A runtime that can't steer (`isSteerless`), or no run: refused.
        if (fake.isSteerless || !sessions.get(ref)?.running) {
          return false;
        }
        fake.steered.push({ ref, text });
        return true;
      },
      stop(ref: string) {
        fake.stopped.push(ref);
        fake.exit(ref, false);
        return Promise.resolve();
      },
      async talk(agent, ref, message, onUpdate, signal) {
        if (signal?.aborted) {
          throw new PrePromptCancelled("cancelled");
        }
        if (ref && sessions.get(ref)?.running) {
          throw new SessionLive(`session ${ref} is running`);
        }
        if (fake.isFailing) {
          throw new Error("cannot talk");
        }
        if (fake.duringTalk) {
          await fake.duringTalk(signal);
        }
        if (signal?.aborted) {
          throw new PrePromptCancelled("cancelled");
        }
        if (!ref) {
          startedCount += 1;
        }
        const r = ref ?? `${agent.id}-${startedCount}`;
        sessions.set(r, { running: true });
        hearers.set(r, onUpdate);
        fake.said.push({ message, ref: r, rules: agent.rules });
        return { ...run(r), link: `fake://${r}`, ref: r };
      },
    } satisfies Runtime,
    /** Every message given to a session, in order: `start`'s brief, each `send` and each `talk` (with the rules it holds). */
    said: [] as {
      message: string;
      ref: string;
      rules?: string;
      title?: string;
    }[],
    sessions,
    /** Every steer it took, in order. */
    steered: [] as { ref: string; text: string }[],
    /** The model step its runs are on (`Run.step`): none, as a runtime that names none. */
    step: undefined as string | undefined,
    /** The sessions `stop` was called for, in order. */
    stopped: [] as string[],
  };
  return fake;
}
