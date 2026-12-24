// Unlock from iPhone on the computer (plan/2026-12-23-unlock-options.md): one try at a time, each a `life-unlock` helper
// (apps/mac/Sources/LifeUnlock) that checks the lock screen, makes its own key pair and ends by saying how it went. The
// password passes through here only as bytes sealed to that helper, which this process can't open.

import { z } from "zod";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { allowlistEnv } from "../../core/proc";
import { isUnlockOn } from "../../core/settings";
import { recordOwnerChange } from "../health/owner-changes";
import { hostPlatform } from "../platform/host-platform";
import { hasUnlockToRemove, readUnlock } from "../platform/unlock-mac";

/** Why the helper typed nothing, in its own words (`UnlockReport.Why`, Swift). */
const HELPER_WHYS = [
  "no-accessibility",
  "no-post-access",
  "other-user",
  "not-locked",
  "field-disabled",
  "no-field",
  "ended",
  "fill-refused",
  "not-typed",
  "field-changed",
  "time-limit",
  "wrong",
] as const;

/** The helper's last line: fixed words only, and the record kept of the try. */
const Report = z
  .object({
    cleared: z.boolean().optional(),
    outcome: z.enum(["unlocked", "wrong", "unknown", "refused", "not-cleared"]),
    revealed: z.enum(["activity", "shift"]).optional(),
    secureFields: z.number().int().min(0).optional(),
    stage: z.enum(["checked", "shown", "filled", "submitted"]),
    why: z.enum(HELPER_WHYS).optional(),
  })
  .strict();
type Report = z.infer<typeof Report>;

const Ready = /^ready ([A-Za-z0-9+/]{43}=)$/u;

/** Life's own reasons, beside the helper's. */
export type UnlockWhy =
  | (typeof HELPER_WHYS)[number]
  | "busy"
  | "off"
  | "old-install"
  | "unavailable";

export type UnlockStart =
  | { key: string; status: "ready" }
  | { status: "refused"; why: UnlockWhy };

export interface UnlockFinish {
  /** The helper saw the field read empty: the phone's red card goes. */
  cleared?: true;
  outcome: Report["outcome"];
  why?: UnlockWhy;
}

export interface UnlockDeps {
  /** The helper and its first words; undefined where this install has none. */
  command: () => string[] | undefined;
  /** How long the helper may take to say it is ready. */
  readyMs: number;
  /** How long the sealed password is waited for before the helper's stdin is closed. */
  sealedMs: number;
  /** How long it may take once it has the password: past its own hard limit. */
  answerMs: number;
  isOn: () => boolean;
  hasOldInstall: () => Promise<boolean>;
  record: (what: string) => void;
}

const DEPS: UnlockDeps = {
  answerMs: 50_000,
  command: () => {
    const helper = hostPlatform.unlockHelper();
    return helper === undefined ? undefined : [helper];
  },
  hasOldInstall: async () => {
    const { hasRule } = await readUnlock();
    return hasUnlockToRemove(hasRule);
  },
  isOn: isUnlockOn,
  readyMs: 20_000,
  record: (what) =>
    recordOwnerChange({
      act: "host",
      allowedBy: "his Face ID in his app",
      from: "tap",
      ref: "unlock",
      what,
    }),
  sealedMs: 60_000,
};

/** The helper's stdout, a line at a time; null once it closed. */
const linesOf = (output: ReadableStream<Uint8Array>) => {
  const reader = output.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  return async (): Promise<string | null> => {
    while (!rest.includes("\n")) {
      const { done, value } = await reader.read();
      if (done) {
        return null;
      }
      rest += decoder.decode(value, { stream: true });
    }
    const at = rest.indexOf("\n");
    const line = rest.slice(0, at);
    rest = rest.slice(at + 1);
    return line;
  };
};

const reportOf = (line: string | null): Report | undefined => {
  try {
    return Report.parse(JSON.parse(line ?? ""));
  } catch {
    return undefined;
  }
};

/** What `run` answers, or null after `ms`, killing the helper. */
const within = async <T>(
  ms: number,
  run: Promise<T>,
  kill: () => void
): Promise<T | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      kill();
      resolve(null);
    }, ms);
  });
  try {
    return await Promise.race([run, late]);
  } finally {
    clearTimeout(timer);
  }
};

const spawn = (command: string[]) =>
  Bun.spawn(command, {
    env: allowlistEnv(["HOME", "PATH", "TMPDIR", "USER"]),
    stderr: "ignore",
    stdin: "pipe",
    stdout: "pipe",
    windowsHide: true,
  });

interface Try {
  /** Set once the sealed bytes went in: from then on only the helper's own limit ends it. */
  isSent: boolean;
  isDone: boolean;
  helper: ReturnType<typeof spawn>;
  line: ReturnType<typeof linesOf>;
  expiry?: ReturnType<typeof setTimeout>;
}

/** Closing its stdin ends a helper that has no password yet. */
const endUnsent = (attempt: Try | undefined) => {
  if (attempt === undefined || attempt.isSent) {
    return;
  }
  clearTimeout(attempt.expiry);
  attempt.isDone = true;
  void Promise.resolve(attempt.helper.stdin.end()).catch((error: unknown) => {
    log("run.error", { ...errorOf(error), step: "unlock.end" });
  });
};

export function createUnlockSession(overrides: Partial<UnlockDeps> = {}) {
  const deps = { ...DEPS, ...overrides };
  let current: Try | undefined;
  /** Starts are taken one at a time, so two can't each leave a helper behind. */
  let queue: Promise<unknown> = Promise.resolve();

  const tell = (outcome: string, report?: Report) => {
    log("unlock.try", {
      ...report,
      outcome: report?.outcome ?? outcome,
      said: report !== undefined,
    });
    deps.record(`unlock: ${outcome}`);
  };

  const refuse = (why: UnlockWhy, report?: Report): UnlockStart => {
    tell(`refused, ${why}`, report);
    return { status: "refused", why };
  };

  const begin = async (): Promise<UnlockStart> => {
    if (current?.isSent === true && !current.isDone) {
      return { status: "refused", why: "busy" };
    }
    endUnsent(current);
    current = undefined;
    if (!deps.isOn()) {
      return refuse("off");
    }
    if (await deps.hasOldInstall()) {
      return refuse("old-install");
    }
    const command = deps.command();
    if (command === undefined) {
      return refuse("unavailable");
    }
    let helper: Try["helper"];
    try {
      helper = spawn(command);
    } catch (error: unknown) {
      log("run.error", { ...errorOf(error), step: "unlock.start" });
      return refuse("unavailable");
    }
    const line = linesOf(helper.stdout);
    const first = await within(deps.readyMs, line(), () => helper.kill(9));
    const key = Ready.exec(first ?? "")?.[1];
    if (key === undefined) {
      helper.kill(9);
      const report = reportOf(first);
      return refuse(report?.why ?? "unavailable", report);
    }
    const attempt: Try = { helper, isDone: false, isSent: false, line };
    attempt.expiry = setTimeout(() => endUnsent(attempt), deps.sealedMs);
    current = attempt;
    return { key, status: "ready" };
  };

  return {
    /** `sealed` goes to the waiting helper as it came; a helper that says nothing back left the password unaccounted. */
    async finish(sealed: Uint8Array): Promise<UnlockFinish> {
      const attempt = current;
      if (attempt === undefined || attempt.isSent || attempt.isDone) {
        return { outcome: "refused", why: "ended" };
      }
      clearTimeout(attempt.expiry);
      attempt.isSent = true;
      try {
        await attempt.helper.stdin.write(sealed);
        await attempt.helper.stdin.end();
        const report = reportOf(
          await within(deps.answerMs, attempt.line(), () =>
            attempt.helper.kill(9)
          )
        );
        const outcome = report?.outcome ?? "not-cleared";
        tell(report?.why ? `${outcome}, ${report.why}` : outcome, report);
        return {
          outcome,
          ...(report?.why && { why: report.why }),
          ...(report?.cleared === true && { cleared: true as const }),
        };
      } catch (error: unknown) {
        log("run.error", { ...errorOf(error), step: "unlock.finish" });
        tell("not-cleared");
        return { outcome: "not-cleared" };
      } finally {
        attempt.isDone = true;
      }
    },
    start(): Promise<UnlockStart> {
      const started = queue.then(begin, begin);
      queue = Promise.allSettled([started]);
      return started;
    },
  };
}
