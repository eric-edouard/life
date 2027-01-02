// Phone pairing, QR code, and activity-confirmation scan actions for the Windows setup page (`setup-actions.js`).

import pageNow from "../page-clock.js";
import { READ_TIMEOUT_MS } from "./setup-run.js";
import { phoneOriginProblem, started, stepNow } from "./setup-state.js";

/**
 * @typedef {import("./setup-state.js").SetupPageState} SetupPageState
 * @typedef {{ code: number, error?: string, out: string }} CommandOut
 * @typedef {{
 *   S: SetupPageState,
 *   command: (args: string[], input?: string, onLine?: (line: string) => void, signal?: AbortSignal) => Promise<CommandOut>,
 *   draw: () => void,
 *   readState: (quick?: boolean) => Promise<void>
 * }} SetupPairActionsCtx
 */

/** Builds phone pairing and activity-confirmation scan actions for the setup page.
 * @param {SetupPairActionsCtx} ctx */
export function createSetupPairActions(ctx) {
  const { S, command, draw, readState } = ctx;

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
    checkPhone,
    clearActivityScan,
    hideCode,
    maybeAutoShowCode,
    showActivityQr,
    showCode,
    showQr,
    syncActivityScan,
  };
}

export default null;
