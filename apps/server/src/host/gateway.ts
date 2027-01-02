import { clock } from "../core/clock";
import { codeAt } from "../core/git";
import { hold } from "../core/lock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { isOn } from "../core/outputs";
import { LIFE_CODE_DIR } from "../core/paths";
import { checks } from "../todo-list/backend";
import { makeKeyForEncryptedMac } from "./backups/backup";
import { forgetMoveStaging } from "./backups/move-lease";
import { supervisedJob } from "./health/job-status";
import { serve } from "./http/server";
import type { ServeOptions, ServedGateway } from "./http/server";
import { closeBrowserSessions } from "./platform/browser-sessions";
import { forgetLeftProfiles } from "./platform/throwaway-profile";
import { untilNewCodeOrSources } from "./processes/running-code";
import { sweepRetainedSessions } from "./site-sign-in/kept-sign-ins";
import { closeLeftBrowserTurns } from "./site-sign-in/owner-browser-turns";
import { forgetSignInFiles } from "./site-sign-in/sign-in-files";
import { closeSiteBrowsers } from "./site-sign-in/site-browser";
import { runStartupAdmission } from "./updates/startup-admission";

// `bun life gateway` (kept running by the app): Life's path in for the phone, Claude, ChatGPT and the app — the connector, the Mac link, the voice server's
// routes and the status reads the app makes on loopback (`serve`) — on a process of its own, so a batch step in the
// watcher never freezes the phone's reads (measured 30 Nov: 8 stalls in 7 min on the watcher's thread).

/** Whether Life can act from here, in life-gateway.log at start (the connector's `change_todo_item` acts from this process). */
function sayActions(
  onEvent: (event: GatewayEvent) => void,
  probe: () => Promise<string[]> = checks
): Promise<void> {
  return probe().then(
    (problems) => {
      onEvent({
        at: clock().toISOString(),
        kind: "actions",
        state: isOn("todoList") ? problems.join("; ") || "ready" : "off",
      });
    },
    (error: unknown) => {
      log("run.error", { ...errorOf(error), step: "gateway.actions" });
    }
  );
}

export type GatewayEvent =
  | { at: string; kind: "actions"; state: string }
  | { at: string; kind: "restarting" };

/** Starts the gateway listener and probes actions only after successful full promotion (never in diagnostic mode). */
export async function bootGateway(
  onEvent: (event: GatewayEvent) => void = () => undefined,
  options?: ServeOptions,
  probe: () => Promise<string[]> = checks
): Promise<ServedGateway | undefined> {
  let actionsProbed = false;
  let actionsPromise: Promise<void> | undefined;
  const runActionsOnce = () => {
    if (actionsProbed) {
      return;
    }
    actionsProbed = true;
    actionsPromise = sayActions(onEvent, probe);
  };
  const served = serve({
    ...options,
    onPromoted: () => {
      options?.onPromoted?.();
      runActionsOnce();
    },
  });
  if (!served) {
    return undefined;
  }
  const promoted = await served.promoted;
  if (promoted) {
    await actionsPromise;
  }
  return served;
}

export async function gateway(
  onEvent: (event: GatewayEvent) => void = () => undefined
) {
  // The code it runs, read before it may wait for another install: new code meanwhile restarts it on taking over.
  // Never the settings here: an update's old ones are converted below (28 Dec 2026: the gateway crashed on them).
  const code = codeAt(LIFE_CODE_DIR);
  await hold("gateway");
  makeKeyForEncryptedMac();
  // A worker's files saved from a signed-in site live no longer than its browser, which died with the last gateway.
  await forgetSignInFiles();
  // Sweep any abandoned pending or revoking retained browser profiles left by a previous gateway run.
  try {
    await sweepRetainedSessions();
  } catch (error: unknown) {
    log("run.error", { ...errorOf(error), step: "gateway.sweep-retained" });
  }
  try {
    await closeLeftBrowserTurns();
  } catch (error: unknown) {
    log("run.error", { ...errorOf(error), step: "gateway.browser-turns" });
  }
  // The browser profiles, cookies included, that a stopped Life left.
  void forgetLeftProfiles();
  // What a move that crashed left unpacked: memory, recordings, sign-ins.
  forgetMoveStaging();
  await startGateway.perform(onEvent);
  await untilNewCodeOrSources(code, LIFE_CODE_DIR);
  await Promise.all([closeBrowserSessions(), closeSiteBrowsers()]);
  onEvent({ at: clock().toISOString(), kind: "restarting" });
  return { state: "restarting" as const };
}

const startGateway = supervisedJob({
  every: 5000,
  name: "gateway.start",
  run: async (onEvent: (event: GatewayEvent) => void) => {
    await bootGateway(onEvent, {
      beforePromote: async () => {
        await runStartupAdmission();
      },
    });
  },
});
