// Async setup step actions (web address, sources, backup, AI/voice flows, phone pairing) for the Windows setup page (`setup.js`).

import pageNow from "../page-clock.js";
import { createAddressActions } from "./setup-address.js";
import { CANCELLED } from "./setup-agents.js";
import { READ_TIMEOUT_MS, readJson } from "./setup-run.js";
import {
  aiCommand,
  aiIntegration,
  aiPicks,
  creditsDone,
  hasAiToKeep,
  OPENROUTER_CREDITS,
  phoneOriginProblem,
  picked,
  sources,
  started,
  stepNow,
} from "./setup-state.js";
import {
  aiCardStatusOf,
  createClaudeLines,
  isBackupSet,
  isKeyUnread,
  runFlowSteps,
} from "./setup-steps.js";

/**
 * @typedef {{ code: number, error?: string, out: string }} CommandOut
 * @typedef {{
 *   address?: string | null,
 *   canChange?: boolean,
 *   customPick?: string | null,
 *   name?: string | null,
 *   pendingName?: string | null,
 *   refused?: string | null,
 *   renewFailed?: string | null
 * }} SetupWeb
 * @typedef {{ path: string, name?: string }} SetupFolder
 * @typedef {{
 *   agentAccess: string | null,
 *   ai: string | null,
 *   aiInterrupted: string,
 *   approvals: unknown[],
 *   approvalBusy: string,
 *   approvalWhy: Record<string, string | undefined>,
 *   app: { backupKeyUnsaved?: boolean, phonePaired?: boolean, started?: boolean, activityConfirmations?: import("./setup-steps.js").ActivityPhone[] } | null,
 *   activityScan?: import("./setup-steps.js").ActivityScan,
 *   backupKey: string | null,
 *   isKeyReadFailed: boolean,
 *   backupWhy: string,
 *   checkedBackup: boolean,
 *   busy: { abort: AbortController | null, label: string, since: number } | null,
 *   checkedFolders: boolean,
 *   checkingComputer?: boolean,
 *   checkingFolders: boolean,
 *   checkingPair?: boolean,
 *   code: string,
 *   codeExpired?: boolean,
 *   codeTimer: number,
 *   computer?: { suggestedName?: string } | false | null,
 *   confirmedDraft?: unknown,
 *   confirmingDeepSeek: boolean,
 *   done?: boolean,
 *   email: string,
 *   explicitStep: string,
 *   extraGoogle: string,
 *   flows: Record<string, { at: number, cancellable?: boolean, cancelled?: boolean, done: boolean, lines: unknown[], runId?: number, running: boolean, why: string } | undefined>,
 *   folder: SetupFolder | null,
 *   folders: SetupFolder[],
 *   hasBackup: boolean,
 *   key: string,
 *   link: string,
 *   loadingCode?: boolean,
 *   lost?: boolean,
 *   name: string,
 *   keepsAI: boolean,
 *   needsAI: boolean,
 *   openedUrl: string,
 *   openRouterKey?: string,
 *   openRouterKeyWhy?: string,
 *   origin: string,
 *   originWhy: string,
 *   pairCheckNote?: string,
 *   pairEpoch?: number,
 *   pairSince: number,
 *   pendingAi: string | null,
 *   picked: Record<string, boolean>,
 *   popupBlocked: boolean,
 *   qrFailed?: boolean,
 *   rowWhy: Record<string, string | undefined>,
 *   saveWhy: string,
 *   savingOpenRouterKey?: boolean,
 *   settings: { engine?: string, sources?: string[] },
 *   unloading?: boolean,
 *   voiceKeySet: boolean,
 *   web: SetupWeb | null,
 *   webName: string,
 *   webState?: string,
 *   youReviewNotice?: string
 * }} SetupActionsState
 * @typedef {{
 *   S: SetupActionsState,
 *   codex: { codexLines: () => unknown[] },
 *   command: (args: string[], input?: string, onLine?: (line: string) => void, signal?: AbortSignal) => Promise<CommandOut>,
 *   draw: () => void,
 *   finish: () => void,
 *   go: (by: number) => void,
 *   saveCursor?: (step: string) => Promise<boolean>,
 *   isFinished: (app: unknown) => boolean,
 *   json: (text: string) => unknown,
 *   leaveKey: () => void,
 *   readAgents?: (isPoll?: boolean) => Promise<void>,
 *   readApp: () => Promise<void>,
 *   readState: (quick?: boolean) => Promise<void>
 * }} SetupActionsCtx
 */

/** How long the page waits on a backup being made and on an address: past it he can go on, and try again. */
const WAIT_LIMIT_MS = 120_000;
/** How long one read of the unsaved key may take: a hung one must not hold up the next. */
const KEY_READ_LIMIT_MS = 15_000;
/** How often the page looks for a cloud folder again by itself. */
const FOLDERS_AGAIN_MS = 5000;

/** The helper's words for a Google sign-in that failed, in the sentences the Mac shows (`googleSignInWhy`,
 * `SetupSources.swift`).
 * @param {string} said */
export function googleSignInWhy(said) {
  if (said.includes("This build has no Google client"))
    return "Google sign-in isn’t available in this build. Skip for now and connect Google after installing a build that supports it.";
  if (
    /Your Google Workspace admin blocked Life|admin_policy_enforced|org_internal|not authorized to access Google Workspace/i.test(
      said
    )
  ) {
    return "Your Google Workspace admin blocked Life. Ask your admin to allow it, or connect a personal Google account.";
  }
  if (said.includes("didn't grant everything")) {
    return "Google needs all the requested permissions. Try again or skip for now.";
  }
  if (said.includes("Could not check Google permissions")) {
    return "Life couldn’t verify Google access. Try again or skip for now.";
  }
  return "Sign-in wasn’t finished. If you use Google Workspace, your admin may have blocked Life. Try again or skip for now.";
}

/** @param {unknown} value
 * @returns {value is SetupFolder[]} */
const isFolderList = (value) => Array.isArray(value);

/** @param {unknown} rawCtx */
export function createSetupActions(rawCtx) {
  const ctx = /** @type {SetupActionsCtx} */ (rawCtx);
  const {
    S,
    codex,
    command,
    draw,
    finish,
    go,
    isFinished,
    json,
    leaveKey,
    readAgents,
    readApp,
    readState,
    saveCursor = () => Promise.resolve(false),
  } = ctx;

  function leaveAddress() {
    if (S.explicitStep === "address" && isFinished(S.app)) {
      finish();
    } else {
      go(1);
    }
  }

  let backupWait = new AbortController();
  let isReadingFolders = false;
  let foldersReadAt = 0;
  let backupDirection = 1;

  const { answerAddress, enterAddress, readWebStatus, typeWebName, webTap } =
    createAddressActions({
      command,
      draw,
      json,
      leave: leaveAddress,
      S: /** @type {Parameters<typeof createAddressActions>[0]["S"]} */ (
        /** @type {unknown} */ (S)
      ),
    });

  /** One setting changed through the helper's gate, which keeps its defaults; what it said when it refused is kept for the step that asked.
   * @param {string} key
   * @param {unknown} value */
  async function writeSetting(key, value) {
    // Nothing on the page can stop a save, so one that hangs ends by itself.
    const timeout = AbortSignal.timeout(60_000);
    const wrote = await command(
      ["settings", "set", key, JSON.stringify(value), "--setup"],
      undefined,
      undefined,
      timeout
    );
    await readState(true);
    if (wrote.code !== 0) {
      const detail = wrote.error ?? "";
      S.saveWhy = timeout.aborted
        ? "Life took too long to save that."
        : detail !== ""
          ? `Life couldn't save that: ${detail}`
          : "Life couldn't save that.";
      return false;
    }
    S.saveWhy = "";
    return true;
  }

  /** "Connect": Google's consent first, then every other ticked row becomes a source the helper reads. A Google that didn't
   * connect stays ticked, ready to try again, and holds back no other source.
   * @param {AbortSignal | undefined} signal */
  async function connectAll(signal) {
    S.saveWhy = "";
    const list = /** @type {{ id: string, state: string }[]} */ (sources());
    const on = list.filter((x) => S.picked[x.id] && x.state === "off");
    /** @type {string[]} */
    const added = [];
    let attemptedGoogle = false;
    for (const x of on) {
      if (x.id === "google") {
        const email = S.email.trim();
        if (!email.includes("@")) {
          S.rowWhy.google = "Enter your Google email address to sign in.";
          continue;
        }
        S.rowWhy.google = undefined;
        draw();
        const signedIn = await command(
          ["connect-google", email],
          undefined,
          undefined,
          signal
        );
        if (signal?.aborted === true) {
          continue;
        }
        if (signedIn.code !== 0) {
          S.rowWhy.google = googleSignInWhy(signedIn.error ?? "");
          continue;
        }
        attemptedGoogle = true;
        S.picked.google = false;
        S.rowWhy.google = undefined;
        // `connect-google` already enabled gmail, appointmentsCalendar and todoList.
      } else if (x.id.startsWith("source:")) {
        added.push(x.id.slice("source:".length));
      }
    }
    if (added.length > 0) {
      // Nothing is left to cancel, and leaving now would cut the save off.
      if (S.busy !== null) {
        S.busy.abort = null;
        S.busy.label = "Connecting…";
      }
      draw();
      const current = S.settings.sources ?? [];
      await writeSetting("sources", [
        ...current,
        ...added.filter((a) => !current.includes(a)),
      ]);
    }
    await readState().catch(() => undefined);
    if (attemptedGoogle) {
      const googleInt =
        /** @type {{ state?: string, why?: string } | undefined} */ (
          sources().find((x) => x.id === "google")
        );
      if (
        googleInt !== undefined &&
        googleInt.state !== "working" &&
        googleInt.state !== "connecting"
      ) {
        S.rowWhy.google =
          googleInt.why ??
          "Sign-in didn’t finish. Try again with this account or choose another.";
        if (googleInt.state === "off") {
          S.picked.google = true;
        }
      }
    }
    draw();
  }

  /** Signs in one more Google account after the first is connected, or retries an incomplete Google sign-in.
   * @param {AbortSignal | undefined} signal */
  async function connectAnotherGoogle(signal) {
    const address = S.extraGoogle.trim();
    if (!address.includes("@")) {
      S.rowWhy.google = "Enter a Google email address to connect.";
      draw();
      return;
    }
    S.rowWhy.google = undefined;
    draw();
    const signedIn = await command(
      ["connect-google", address],
      undefined,
      undefined,
      signal
    );
    if (signal?.aborted === true) {
      return;
    }
    if (signedIn.code !== 0) {
      S.rowWhy.google = googleSignInWhy(signedIn.error ?? "");
      draw();
      return;
    }
    S.rowWhy.google = undefined;
    S.extraGoogle = "";
    await readState().catch(() => undefined);
    const googleInt =
      /** @type {{ state?: string, why?: string } | undefined} */ (
        sources().find((x) => x.id === "google")
      );
    if (
      googleInt !== undefined &&
      googleInt.state !== "working" &&
      googleInt.state !== "connecting"
    ) {
      S.rowWhy.google =
        googleInt.why ??
        "Sign-in didn’t finish. Try again with this account or choose another.";
    }
    draw();
  }

  /** Unticks a source he turned on that never finished, so a permission he skipped or an empty app never holds the step.
   * @param {string} id */
  async function disableSource(id) {
    const name = id.slice("source:".length);
    const kept = (S.settings.sources ?? []).filter((x) => x !== name);
    if (!(await writeSetting("sources", kept))) {
      // Said on its own row.
      S.saveWhy = "";
      S.rowWhy[id] = "Life couldn’t save that choice.";
      return;
    }
    await readState();
  }

  /** "How far back" answered: the day he picked goes into the settings, which the night reads from there on. */
  async function readFrom() {
    const choice = /** @type {{ from?: string } | null | undefined} */ (
      picked()
    );
    const from = choice?.from ?? "";
    if (from === "") {
      return;
    }
    if (!(await writeSetting("backfillFrom", from))) {
      draw();
      return;
    }
    go(1);
  }

  /** Where a cloud copy could go (`backup folders`). He picks one: none is picked for him.
   * @param {boolean} [isQuiet] looked for again by itself: the page keeps what it says until a folder shows. */
  async function readFolders(isQuiet = false, direction = backupDirection) {
    backupDirection = direction;
    if (isBackupSet(S) || S.app?.backupKeyUnsaved === true) return;
    if (isQuiet && pageNow() - foldersReadAt < FOLDERS_AGAIN_MS) {
      return;
    }
    if (!isQuiet) {
      S.checkingFolders = true;
      S.backupWhy = "";
      draw();
    }
    // One at a time: his ask while the page looks by itself is answered by that look.
    if (isReadingFolders) {
      return;
    }
    isReadingFolders = true;
    const out = await command(["backup", "folders"]);
    isReadingFolders = false;
    foldersReadAt = pageNow();
    S.checkingFolders = false;
    S.checkedFolders = true;
    if (out.code === 0) {
      const parsed = json(out.out);
      S.folders = isFolderList(parsed) ? parsed : [];
      S.backupWhy = isFolderList(parsed)
        ? ""
        : "Life couldn’t check your cloud folders. Try again.";
    } else {
      S.folders = [];
      S.backupWhy =
        "Life couldn’t check your cloud folders. Check drive access and try again.";
    }
    S.folder = S.folders.find((f) => f.path === S.folder?.path) ?? null;
    if (
      stepNow() === "backup" &&
      S.explicitStep === "" &&
      S.recoveringKey !== true &&
      S.backupWhy === "" &&
      S.folders.length === 0 &&
      !isBackupSet(S) &&
      !isKeyUnread(S) &&
      (S.backupKey ?? "") === ""
    ) {
      // Preserve Back even on the first folder check after a restart.
      go(backupDirection);
      return;
    }
    draw();
  }

  /** Verified backup readiness (`backup check`): requires a readable key and openable repository, never settings presence alone. */
  async function readBackupCheck() {
    const out = await command(["backup", "check"]);
    const parsed = out.code === 0 ? json(out.out) : null;
    S.hasBackup =
      typeof parsed === "object" &&
      parsed !== null &&
      "ready" in parsed &&
      parsed.ready === true;
    S.checkedBackup = parsed !== null;
  }

  /** The key he hasn't said he saved (`/app` says there is one): fetched again after a reload or a restart, or when a
   * backup he stopped waiting for lands. One that can't be read is asked for again at every poll, also behind the closing
   * screen once he left it for later. */
  async function readUnsavedKey() {
    const isWanted = () => S.done === true || stepNow() === "backup";
    if (
      S.app?.backupKeyUnsaved !== true ||
      S.backupKey !== null ||
      !isWanted()
    ) {
      return;
    }
    const out = await command(
      ["backup", "unsaved-key"],
      undefined,
      undefined,
      AbortSignal.timeout(KEY_READ_LIMIT_MS)
    );
    const key = out.code === 0 ? out.out.trim() : "";
    S.isKeyReadFailed = key === "";
    if (key !== "" && isWanted()) {
      S.saveWhy = "";
      S.backupKey = key;
    }
  }

  /** He left pairing for later: asking for the key is what makes Life show it from now on. */
  async function stopWaitingForPhone() {
    await command(
      ["backup", "unsaved-key"],
      undefined,
      undefined,
      AbortSignal.timeout(KEY_READ_LIMIT_MS)
    );
    await readApp();
  }

  /** "I saved it": Life never shows the key again. The key stays on the page until that is written. */
  async function savedKey() {
    const saved = await command(
      ["backup", "key-saved"],
      undefined,
      undefined,
      AbortSignal.timeout(WAIT_LIMIT_MS)
    );
    if (saved.code !== 0) {
      S.saveWhy = "Life couldn't save that. Try again.";
      return;
    }
    S.saveWhy = "";
    S.sawPendingKey = false;
    if (S.app !== null) {
      S.app.backupKeyUnsaved = false;
    }
    S.backupKey = null;
    leaveKey();
  }

  /** "Stop waiting", while a copy is being made: it goes on without the page. */
  const stopBackup = () => backupWait.abort();

  /** "Back up here": the helper mints the key. The phone paired next keeps it; with none to come, that key is the
   * page's whole body until he saved it. */
  async function startBackup() {
    if (S.folder === null) {
      return;
    }
    backupWait = new AbortController();
    const limit = AbortSignal.any([
      backupWait.signal,
      AbortSignal.timeout(WAIT_LIMIT_MS),
    ]);
    const made = await command(
      [
        "backup",
        "start",
        S.folder.path,
        ...(S.explicitStep === "" && S.app?.phonePaired !== true
          ? ["--until-paired"]
          : []),
      ],
      undefined,
      undefined,
      limit
    );
    if (made.code === 0) {
      S.saveWhy = "";
      S.backupKey = made.out.trim() || null;
      // Recheck authoritative pending status after start so a missed transition cannot clear the key early.
      await (S.backupKey === null ? readState(true) : readApp());
    } else {
      S.saveWhy = limit.aborted
        ? "Stopped waiting. Backup setup continues in the background, and Life will show your recovery key if it finishes."
        : "Life couldn’t make a backup here. Check folder access or choose another drive.";
      // It may have been made all the same (an answer lost on the way): then its key shows, not a failure.
      await readApp();
      await readUnsavedKey();
    }
    draw();
    // Never waited on: it opens the copy itself, which a slow drive can hold for long.
    void readBackupCheck()
      .then(draw)
      .catch(() => undefined);
  }

  /** Opens `page` in his browser: a flow's sign-in or payment, where his passwords and 1Password are.
   * Reserves the tab without `noreferrer` (which returns null even on success) and clears `opener` before navigating.
   * @param {string} page */
  function openPage(page) {
    S.openedUrl = page;
    const popup = window.open("", "_blank");
    S.popupBlocked = popup === null;
    if (popup !== null) {
      popup.opener = null;
      popup.location.href = page;
    }
    draw();
  }

  /** Waits for `test` to hold, reading again every 3 seconds: the credits' balance, then DeepSeek's first word.
   * @param {() => boolean} test
   * @param {number} seconds
   * @param {AbortSignal} [signal] */
  async function waitFor(test, seconds, signal) {
    for (let waited = 0; waited < seconds; waited += 3) {
      if (signal?.aborted === true) {
        return false;
      }
      await readState();
      if (signal?.aborted === true) {
        return false;
      }
      if (test()) {
        return true;
      }
      await new Promise((done) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          done(undefined);
        }, 3000);
        const onAbort = () => {
          clearTimeout(timer);
          done(undefined);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    return false;
  }

  /** Makes the AI he picked Life's own: `init` on a new install, else `ai`. Returns why it couldn't, or nothing.
   * @returns {Promise<string>} */
  async function saveAiPick(defer = false) {
    const readArgs = () =>
      /** @type {string[] | null} */ (
        /** @type {unknown} */ (aiCommand(defer))
      );
    let args = readArgs();
    if (args === null) {
      return "Life couldn’t read your setup choices. Choose a provider again.";
    }
    if (args[0] === "init") {
      // Only a sign-in still in progress should resume at AI. Both success and Later go on to the page after it.
      if (!(await saveCursor(defer ? "computer_screen" : "ai"))) {
        return "Life couldn’t save your place. Check that you can save files and try again.";
      }
    }
    let begun = await command(args);
    if (begun.code !== 0 && args[0] === "init") {
      // A page reloaded during `init` asks for it twice: once the first one set Life up, the pick is all that is left.
      await readState();
      const now = readArgs();
      if (now !== null && now[0] === "ai") {
        args = now;
        begun = await command(args);
      }
    }
    if (begun.code !== 0) {
      return args[0] === "init"
        ? "Life couldn’t set up its local folder. Check that you have space and permission to save files."
        : "Life couldn’t save your provider choice.";
    }
    S.needsAI = false;
    if (args[0] === "init") {
      S.confirmedDraft = null;
      S.youReviewNotice = "";
    }
    await readState();
    return "";
  }

  /** Runs a flow from its current line: each line once, in order, and a failed line stops it until its fix runs it again.
   * @param {string} id */
  async function runFlow(id) {
    const flow = S.flows[id];
    if (flow === undefined) {
      return;
    }
    if (id === "ai" && S.ai !== null) {
      sessionStorage.setItem("aiPending", S.ai);
      S.aiInterrupted = "";
    }
    const runPromise = runFlowSteps(flow, {
      before: id === "ai" && S.needsAI && !S.keepsAI ? saveAiPick : undefined,
      draw,
      onStartLine: () => {
        S.openedUrl = "";
        S.popupBlocked = false;
      },
    });
    const { runId } = flow;
    const ok = await runPromise;
    if (S.flows[id] !== flow || flow.runId !== runId) {
      return;
    }
    if (id === "ai" && S.unloading !== true) {
      sessionStorage.removeItem("aiPending");
      S.openedUrl = "";
      S.popupBlocked = false;
    }
    await readState();
    if (id === "ai" && ok) {
      await readAgents?.();
      window.focus();
    }
    draw();
  }

  /** @param {string} choice */
  function aiLines(choice) {
    if (choice === "codex") {
      return codex.codexLines();
    }
    if (choice === "claude") {
      return createClaudeLines({ command, draw });
    }
    const lines = choice === "both" ? createClaudeLines({ command, draw }) : [];
    if (choice === "openrouter" || choice === "both") {
      const authLine = {
        /** @type {AbortController | undefined} */
        controller: undefined,
        fix: "Try again",
        run: async () => {
          const controller = new AbortController();
          authLine.controller = controller;
          draw();
          try {
            const out = await command(
              ["sign-in", "openrouter"],
              undefined,
              undefined,
              controller.signal
            );
            if (controller.signal.aborted) {
              return {
                ok: false,
                why: CANCELLED,
              };
            }
            return out.code === 0
              ? { ok: true }
              : {
                  ok: false,
                  why:
                    out.error !== undefined && out.error !== ""
                      ? out.error
                      : authLine.why,
                };
          } finally {
            if (authLine.controller === controller) {
              authLine.controller = undefined;
            }
          }
        },
        t: "Sign in to OpenRouter, or make an account",
        wait: "Waiting for you to allow Life…",
        why: "You didn't allow Life on OpenRouter.",
      };
      const creditsLine = {
        /** @type {AbortController | undefined} */
        controller: undefined,
        fix: "Open the payment again",
        run: async () => {
          const controller = new AbortController();
          creditsLine.controller = controller;
          openPage(OPENROUTER_CREDITS);
          try {
            // Until OpenRouter is Life's AI, `/integrations` says nothing of its credits.
            const ok = S.keepsAI
              ? (
                  await command(
                    ["sign-in", "openrouter", "credits"],
                    undefined,
                    undefined,
                    controller.signal
                  )
                ).code === 0
              : await waitFor(
                  () => Boolean(creditsDone()),
                  600,
                  controller.signal
                );
            if (controller.signal.aborted) {
              return { ok: false, why: CANCELLED };
            }
            return ok;
          } finally {
            if (creditsLine.controller === controller) {
              creditsLine.controller = undefined;
            }
          }
        },
        t: "Add $10 of credits to start",
        wait: "Waiting for your credits…",
        why: "No credits yet: the payment didn't go through.",
      };
      const firstWordLine = {
        /** @type {AbortController | undefined} */
        controller: undefined,
        fix: "Try again",
        needsSavedAI: true,
        run: async () => {
          const controller = new AbortController();
          firstWordLine.controller = controller;
          draw();
          try {
            const ok = await waitFor(
              () => {
                const aiInt = /** @type {{ state?: string } | undefined} */ (
                  /** @type {unknown} */ (aiIntegration())
                );
                // Only OpenRouter has credits: never the word of the AI before it.
                return aiInt?.state === "working" && Boolean(creditsDone());
              },
              120,
              controller.signal
            );
            if (controller.signal.aborted) {
              return { ok: false, why: CANCELLED };
            }
            return ok;
          } finally {
            if (firstWordLine.controller === controller) {
              firstWordLine.controller = undefined;
            }
          }
        },
        t: "A first word with DeepSeek",
        wait: "Asking…",
        why: "DeepSeek didn't answer yet.",
      };
      lines.push(authLine, creditsLine, firstWordLine);
    }
    return lines;
  }

  /** `lines` with the pick saved at the end of the last one that works without it: its sign-in, or OpenRouter's credits.
   * @param {{ needsSavedAI?: boolean, run: () => Promise<unknown> }[]} lines */
  function savingAfterSignIn(lines) {
    const saved = lines.findIndex((line) => line.needsSavedAI === true);
    const last = lines.at(saved === -1 ? -1 : saved - 1);
    if (last !== undefined) {
      const { run } = last;
      last.run = async () => {
        const outcome = await run();
        const isOk =
          typeof outcome === "object" && outcome !== null && "ok" in outcome
            ? outcome.ok === true
            : Boolean(outcome);
        const flow = S.flows.ai;
        if (!isOk || !S.needsAI || flow === undefined) {
          return outcome;
        }
        if (flow.cancelled === true) {
          return { ok: false, why: CANCELLED };
        }
        // He is signed in: from here there is nothing left to cancel.
        flow.cancellable = false;
        draw();
        const why = await saveAiPick();
        flow.cancellable = true;
        return why === "" ? { ok: true } : { ok: false, why };
      };
    }
    return lines;
  }

  /** Starts the chosen provider flow immediately (called after DeepSeek disclosure is confirmed, or directly for Claude/ChatGPT).
   * @param {string} choice */
  function confirmAi(choice) {
    const picks = /** @type {{ id: string }[]} */ (
      /** @type {unknown} */ (aiPicks())
    );
    if (
      (S.flows.ai !== undefined && S.flows.ai.running) ||
      picks.every((pick) => pick.id !== choice)
    ) {
      return;
    }
    S.confirmingDeepSeek = false;
    S.pendingAi = null;
    S.aiInterrupted = "";
    S.openedUrl = "";
    S.popupBlocked = false;
    S.ai = choice;
    S.needsAI = true;
    // "Claude and DeepSeek" always changes what agents use, even over DeepSeek.
    S.keepsAI =
      hasAiToKeep() && (choice === "both" || S.settings.engine !== choice);
    S.flows.ai = {
      at: 0,
      cancellable: true,
      cancelled: false,
      done: false,
      lines: S.keepsAI ? savingAfterSignIn(aiLines(choice)) : aiLines(choice),
      running: false,
      why: "",
    };
    void runFlow("ai");
  }

  /** Cancels the pre-activation DeepSeek disclosure without running `init` or sign-in. */
  function cancelAiConfirm() {
    S.confirmingDeepSeek = false;
    draw();
  }

  /** Saves a manually pasted OpenRouter API key (fallback when browser OAuth hits Cloudflare/Clerk verification)
   * and advances the AI flow past the browser sign-in line. */
  async function saveOpenRouterKey() {
    const key = (S.openRouterKey ?? "").trim();
    if (key === "" || S.savingOpenRouterKey === true) {
      return;
    }
    S.savingOpenRouterKey = true;
    S.openRouterKeyWhy = "";
    draw();
    try {
      const out = await command(
        ["sign-in", "openrouter", "key", "--stdin"],
        `${key}\n`
      );
      if (out.code !== 0) {
        S.openRouterKeyWhy =
          out.error !== undefined && out.error !== ""
            ? out.error
            : "Enter a valid OpenRouter API key starting with sk-or-.";
        return;
      }
      S.openRouterKey = "";
      S.openRouterKeyWhy = "";
      const flow = S.flows.ai;
      if (flow !== undefined) {
        const openRouterIdx = S.ai === "both" ? 2 : 0;
        const activeLine =
          /** @type {{ controller?: AbortController } | undefined} */ (
            flow.lines[flow.at]
          );
        // Bump runId before aborting so the exiting cancelled run cannot clobber the credits check.
        flow.runId = (flow.runId ?? 0) + 1;
        activeLine?.controller?.abort();
        if (flow.at <= openRouterIdx) {
          flow.at = openRouterIdx + 1;
        }
        flow.why = "";
        flow.running = false;
        flow.cancelled = false;
        void runFlow("ai");
      }
    } finally {
      S.savingOpenRouterKey = false;
      draw();
    }
  }

  /** Returns to the provider list once no AI flow is running. */
  function changeAiAccount() {
    if (S.flows.ai?.running === true) {
      return;
    }
    S.flows.ai = undefined;
    S.ai = null;
    S.pendingAi = null;
    S.needsAI = false;
    S.confirmingDeepSeek = false;
    draw();
  }

  /** Re-runs hardware detection without discarding any typed inputs. */
  async function retryComputer() {
    if (S.checkingComputer === true) {
      return;
    }
    S.checkingComputer = true;
    draw();
    try {
      const out = await command(
        ["computer"],
        undefined,
        undefined,
        AbortSignal.timeout(15_000)
      );
      const parsed = out.code === 0 ? json(out.out) : false;
      const computer =
        typeof parsed === "object" && parsed !== null
          ? {
              ...parsed,
              suggestedName:
                "suggestedName" in parsed &&
                typeof parsed.suggestedName === "string"
                  ? parsed.suggestedName
                  : undefined,
            }
          : false;
      S.computer = computer;
      if (
        S.name === "" &&
        computer !== false &&
        typeof computer.suggestedName === "string" &&
        computer.suggestedName.trim() !== ""
      ) {
        S.name = computer.suggestedName.trim();
      }
    } finally {
      S.checkingComputer = false;
      draw();
    }
  }

  /** He picked how Life thinks: DeepSeek discloses memory-only behavior & costs before activation; Claude/ChatGPT start directly.
   * @param {string} choice */
  function pickAi(choice) {
    if (S.busy) return;
    const picks = /** @type {{ id: string }[]} */ (
      /** @type {unknown} */ (aiPicks())
    );
    const memoryAi = /** @type {{ state?: string } | undefined} */ (
      /** @type {unknown} */ (aiIntegration())
    );
    if (
      (S.flows.ai !== undefined && S.flows.ai.running) ||
      picks.every((pick) => pick.id !== choice) ||
      aiCardStatusOf(S, memoryAi?.state, choice) === "In use"
    ) {
      return;
    }
    const alreadyOpenRouter =
      S.ai === "openrouter" ||
      S.pendingAi === "openrouter" ||
      (S.app?.started === true && S.settings.engine === "openrouter");
    if (choice === "openrouter") {
      if (S.confirmingDeepSeek === true) {
        return;
      }
      if (!alreadyOpenRouter) {
        S.confirmingDeepSeek = true;
        draw();
        return;
      }
    }
    if (S.app?.started === false && S.flows.ai === undefined) {
      S.pendingAi = choice;
      S.confirmingDeepSeek = false;
      draw();
      return;
    }
    confirmAi(choice);
  }

  /** Reads pending runtime approvals for the Windows fallback panel when no phone is paired. */
  async function readApprovals() {
    const reply = /** @type {{ approvals?: unknown[] } | null} */ (
      await readJson("/approvals")
    );
    if (reply !== null && Array.isArray(reply.approvals)) {
      S.approvals = reply.approvals;
    }
  }

  /** Answers a pending runtime approval card via `POST /approvals/:id/answer`.
   * @param {string} id
   * @param {string} option */
  async function answerApproval(id, option) {
    if (!id || !option || S.approvalBusy !== "") {
      return;
    }
    S.approvalBusy = id;
    S.approvalWhy[id] = "";
    draw();
    try {
      const reply = await fetch(`/approvals/${encodeURIComponent(id)}/answer`, {
        body: JSON.stringify({ option }),
        headers: {
          authorization: `Bearer ${S.key}`,
          "content-type": "application/json",
        },
        method: "POST",
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      });
      if (!reply.ok) {
        const message = (await reply.text()).trim();
        S.approvalWhy[id] = message || "Couldn’t send that answer.";
        return;
      }
      await readApprovals();
    } catch {
      S.approvalWhy[id] = "Couldn’t send that answer.";
    } finally {
      S.approvalBusy = "";
      draw();
    }
  }

  /** Continues an expired or restart-cut runtime approval card via `POST /approvals/:id/continue`.
   * @param {string} id */
  async function continueApproval(id) {
    if (!id || S.approvalBusy !== "") {
      return;
    }
    S.approvalBusy = id;
    S.approvalWhy[id] = "";
    draw();
    try {
      const reply = await fetch(
        `/approvals/${encodeURIComponent(id)}/continue`,
        {
          headers: {
            authorization: `Bearer ${S.key}`,
            "content-type": "application/json",
          },
          method: "POST",
          signal: AbortSignal.timeout(READ_TIMEOUT_MS),
        }
      );
      if (!reply.ok) {
        const message = (await reply.text()).trim();
        S.approvalWhy[id] = message || "Couldn’t continue that task.";
        return;
      }
      await readApprovals();
    } catch {
      S.approvalWhy[id] = "Couldn’t continue that task.";
    } finally {
      S.approvalBusy = "";
      draw();
    }
  }

  /** What voice says of itself (`life voice status`): whether an OpenRouter key is configured and ready to reuse. */
  async function readVoiceKey() {
    const out = await command(["voice", "status"]);
    const parsed = json(out.out);
    const hasKey =
      typeof parsed === "object" &&
      parsed !== null &&
      "openRouterKey" in parsed &&
      parsed.openRouterKey === true;
    S.voiceKeySet = hasKey;
    if (S.voiceKeySet) {
      S.flows.voiceDone = {
        at: 1,
        done: true,
        lines: [
          {
            t: "OpenRouter key ready (reusing your existing OpenRouter key)",
            wait: "",
          },
        ],
        running: false,
        why: "",
      };
    }
  }

  /** "Connect OpenRouter": runs Life's existing OpenRouter sign-in/key flow (`sign-in openrouter`), even on Claude/Codex. */
  function startVoiceFlow() {
    S.flows.voice = {
      at: 0,
      done: false,
      lines: [
        {
          fix: "Try again",
          run: async () => {
            const signedIn = await command(["sign-in", "openrouter"]);
            if (signedIn.code !== 0) {
              return false;
            }
            await readVoiceKey();
            return S.voiceKeySet;
          },
          t: "Sign in to OpenRouter, or make an account",
          wait: "Waiting for you to allow Life…",
          why: "You didn't allow Life on OpenRouter.",
        },
      ],
      running: false,
      why: "",
    };
    void runFlow("voice");
  }

  /** Validates and saves a remote HTTPS connector origin so the phone QR becomes reachable. */
  async function saveOrigin() {
    const raw = S.origin.trim();
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      S.originWhy =
        "Enter a full https:// address, like https://life.example.com.";
      draw();
      return;
    }
    if (parsed.protocol !== "https:") {
      S.originWhy =
        "Use a reachable https:// address (not http:// or 127.0.0.1).";
      draw();
      return;
    }
    S.originWhy = "";
    const out = await command([
      "settings",
      "set",
      "connector.origin",
      JSON.stringify(parsed.origin),
      "--setup",
    ]);
    if (out.code !== 0) {
      const err = out.error ?? "";
      S.originWhy = err !== "" ? err : "Life couldn't save that address.";
      draw();
      return;
    }
    S.origin = parsed.origin;
    await readState();
    draw();
    maybeAutoShowCode();
  }

  // Keep the QR image out of page snapshots and storage. The normal pairing code keeps its own timer.
  let activitySvg = "";
  let activityTimer = 0;
  function clearActivityScan() {
    clearTimeout(activityTimer);
    activitySvg = "";
    S.activityScan = undefined;
  }

  /** @param {string} step */
  function syncActivityScan(step) {
    const scan = S.activityScan;
    if (!scan || step !== "pair" || phoneOriginProblem() !== "") {
      clearActivityScan();
      return;
    }
    const phones = S.app?.activityConfirmations;
    if (!Array.isArray(phones) || S.lost === true) return;
    if (
      (scan.clientId !== undefined &&
        !phones.some((phone) => phone.clientId === scan.clientId)) ||
      (scan.phase === "choose" && phones.length === 0)
    ) {
      clearActivityScan();
      S.activityScan = { phase: "done" };
    }
  }

  /** @param {string} action */
  async function activityScanTap(action) {
    const phones = S.app?.activityConfirmations;
    const previous = S.activityScan;
    clearActivityScan();
    if (action === "back" || phones === undefined || phones.length === 0) {
      draw();
      return;
    }
    if (action === "other" || (action === "show" && phones.length > 1)) {
      S.activityScan = { phase: "choose", choices: phones };
      draw();
      return;
    }
    const clientId =
      action === "retry"
        ? previous?.clientId
        : action === "show"
          ? phones[0]?.clientId
          : previous?.choices?.[Number(action)]?.clientId;
    if (
      clientId === undefined ||
      !phones.some((phone) => phone.clientId === clientId)
    ) {
      draw();
      return;
    }
    const pending = { phase: /** @type {const} */ ("loading"), clientId };
    S.activityScan = pending;
    draw();
    try {
      const reply = await fetch("/activity-confirm", {
        method: "POST",
        headers: {
          authorization: `Bearer ${S.key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ clientId }),
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      });
      const result = /** @type {{svg:string,expiresAt:string}|null} */ (
        reply.ok ? await reply.json() : null
      );
      if (S.activityScan !== pending) return;
      if (
        !result ||
        typeof result.svg !== "string" ||
        !result.svg.startsWith("<svg") ||
        !Number.isFinite(Date.parse(result.expiresAt))
      ) {
        S.activityScan = { phase: "failed", clientId };
      } else {
        const remaining = Date.parse(result.expiresAt) - pageNow();
        if (remaining <= 0) {
          S.activityScan = { phase: "expired", clientId };
        } else {
          activitySvg = result.svg;
          S.activityScan = { phase: "ready", clientId };
          activityTimer = Number(
            setTimeout(() => {
              activitySvg = "";
              S.activityScan = { phase: "expired", clientId };
              draw();
            }, remaining)
          );
        }
      }
    } catch {
      if (S.activityScan !== pending) return;
      S.activityScan = { phase: "failed", clientId };
    }
    draw();
  }

  function showActivityQr() {
    const box = document.querySelector("#activity-qr");
    if (box && !box.firstChild && activitySvg !== "")
      box.innerHTML = activitySvg;
  }

  function hideCode(expired = false) {
    clearTimeout(S.codeTimer);
    S.codeTimer = 0;
    S.pairEpoch = (S.pairEpoch ?? 0) + 1;
    S.link = "";
    S.code = "";
    S.loadingCode = false;
    S.qrFailed = false;
    S.codeExpired = expired;
    draw();
  }

  /** Prepares one pairing code automatically on eligible Pair entry (never looping on failure or redraw). */
  function maybeAutoShowCode() {
    if (
      started() !== true ||
      S.done === true ||
      stepNow() !== "pair" ||
      phoneOriginProblem() !== "" ||
      S.link !== "" ||
      S.loadingCode === true ||
      S.codeExpired === true ||
      S.saveWhy !== ""
    ) {
      return;
    }
    void showCode();
  }

  /** Re-reads host pairing status without minting a new code. */
  async function checkPhone() {
    if (S.checkingPair === true || stepNow() !== "pair") {
      return;
    }
    S.checkingPair = true;
    draw();
    try {
      await readState(true);
      if (stepNow() === "pair" && S.done !== true) {
        S.pairCheckNote =
          S.lost === true
            ? "Life couldn’t check pairing right now. Make sure Life is running and try again."
            : "This PC hasn’t confirmed pairing yet. Keep Life open on your phone and check again.";
      }
    } finally {
      S.checkingPair = false;
      draw();
    }
  }

  /** A fresh pairing link (`pair --link`): its QR, the code in it, and gone after its 5 minutes. */
  async function showCode() {
    if (started() !== true || S.loadingCode === true) {
      return;
    }
    const rawProblem = /** @type {unknown} */ (phoneOriginProblem());
    const problem = typeof rawProblem === "string" ? rawProblem : "";
    if (problem !== "") {
      S.saveWhy = problem;
      draw();
      return;
    }
    const epoch = (S.pairEpoch ?? 0) + 1;
    S.pairEpoch = epoch;
    clearTimeout(S.codeTimer);
    S.codeTimer = 0;
    S.link = "";
    S.code = "";
    S.loadingCode = true;
    S.codeExpired = false;
    S.qrFailed = false;
    S.saveWhy = "";
    draw();
    const out = await command(["pair", "--link"]);
    if (S.pairEpoch !== epoch || stepNow() !== "pair" || S.done === true) {
      return;
    }
    S.loadingCode = false;
    const link = out.out.trim();
    if (out.code !== 0 || link === "") {
      S.saveWhy = "Could not create a pairing code.";
      draw();
      return;
    }
    S.saveWhy = "";
    S.pairCheckNote = "";
    // A fresh code starts the wait again: the "Not paired yet" help comes 3 minutes after it.
    S.pairSince = pageNow();
    S.link = link;
    S.code = new URL(link).searchParams.get("code") ?? "";
    draw();
    clearTimeout(S.codeTimer);
    S.codeTimer = Number(setTimeout(() => hideCode(true), 300_000));
  }

  /** The QR itself, drawn by the page's own server (`GET /qr`, behind the key). Retries without minting a new code. */
  async function showQr() {
    /** @type {HTMLElement | null} */
    const box = document.querySelector("#qr");
    if (
      box === null ||
      box.firstChild !== null ||
      box.dataset.loading === "1" ||
      !S.link
    ) {
      return;
    }
    const linkAtStart = S.link;
    box.dataset.loading = "1";
    try {
      const reply = await fetch("/qr", {
        headers: {
          authorization: `Bearer ${S.key}`,
          "Life-QR": new URL(linkAtStart).searchParams.get("qr") ?? "",
        },
      });
      if (S.link !== linkAtStart) {
        return;
      }
      if (reply.ok) {
        const svg = await reply.text();
        if (S.link !== linkAtStart) return;
        S.qrFailed = false;
        box.innerHTML = svg;
        return;
      }
      S.qrFailed = true;
      draw();
    } catch {
      if (S.link === linkAtStart) {
        S.qrFailed = true;
        draw();
      }
    } finally {
      delete box.dataset.loading;
    }
  }

  return {
    activityScanTap,
    clearActivityScan,
    showActivityQr,
    syncActivityScan,
    answerAddress,
    answerApproval,
    cancelAiConfirm,
    changeAiAccount,
    checkPhone,
    confirmAi,
    connectAll,
    connectAnotherGoogle,
    continueApproval,
    disableSource,
    enterAddress,
    hideCode,
    maybeAutoShowCode,
    async deferAi() {
      if (
        S.app?.started !== false ||
        S.ai !== null ||
        S.flows.ai?.running === true ||
        S.confirmingDeepSeek
      )
        return;
      S.saveWhy = await saveAiPick(true);
      if (S.saveWhy === "") {
        if (started()) go(1);
        else
          S.saveWhy =
            "Life couldn’t confirm setup. Check your connection and try again.";
      }
    },
    pickAi,
    readApprovals,
    readBackupCheck,
    readFolders,
    readFrom,
    readUnsavedKey,
    readVoiceKey,
    readWebStatus,
    retryComputer,
    runFlow,
    savedKey,
    saveOpenRouterKey,
    saveOrigin,
    showCode,
    showQr,
    startBackup,
    stopWaitingForPhone,
    startVoiceFlow,
    stopBackup,
    typeWebName,
    webTap,
    writeSetting,
  };
}

export default null;
