// Async setup step actions (web address, sources, backup, AI/voice flows, phone pairing) for the Windows setup page (`setup.js`).

import pageNow from "../page-clock.js";
import { createSetupAiActions } from "./setup-actions-ai.js";
import { createSetupPairActions } from "./setup-actions-pair.js";
import { createAddressActions } from "./setup-address.js";
import { READ_TIMEOUT_MS, readJson } from "./setup-run.js";
import {
  isBackupSet,
  isKeyUnread,
  picked,
  sources,
  stepNow,
} from "./setup-state.js";

/**
 * @typedef {{ code: number, error?: string, out: string }} CommandOut
 * @typedef {import("./setup-state.js").SetupFolder} SetupFolder
 * @typedef {import("./setup-state.js").SetupPageState} SetupActionsState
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

  const aiActions = createSetupAiActions({
    S,
    codex,
    command,
    draw,
    go,
    json,
    readAgents,
    readState,
    saveCursor,
  });

  const pairActions = createSetupPairActions({ S, command, draw, readState });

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
    pairActions.maybeAutoShowCode();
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

  return {
    ...aiActions,
    ...pairActions,
    answerAddress,
    answerApproval,
    connectAll,
    connectAnotherGoogle,
    continueApproval,
    disableSource,
    enterAddress,
    readApprovals,
    readBackupCheck,
    readFolders,
    readFrom,
    readUnsavedKey,
    readWebStatus,
    savedKey,
    saveOrigin,
    startBackup,
    stopBackup,
    stopWaitingForPhone,
    typeWebName,
    webTap,
    writeSetting,
  };
}

export default null;
