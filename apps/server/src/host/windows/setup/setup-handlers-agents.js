// Agent-account sign-in and tap handlers for the Windows setup page (`setup-handlers.js`).

import {
  AGENTS,
  defaultBackupModelOf,
  isAgentRows,
  isAgentStep,
} from "./setup-agents.js";

/** Each plain control's T3 ask, by the data attribute its chip carries. */
const PLAIN_AGENT_TAPS = [
  ["agentAddAccount", "add-account"],
  ["agentOn", "enable"],
  ["agentOff", "disable"],
  ["agentInstall", "install"],
  ["agentLeave", "sign-out"],
  ["agentDrop", "remove-account"],
  ["agentUpdate", "update"],
];

/**
 * @typedef {import("./setup-state.js").SetupPageState} SetupPageState
 * @typedef {{
 *   S: SetupPageState,
 *   bumpAgentTaps: () => void,
 *   busy: (label: string, run: (signal?: AbortSignal) => Promise<void>, cancellable?: boolean) => Promise<void>,
 *   draw: () => void,
 *   providersAsk: (ask: Record<string, unknown>, isRead?: boolean) => Promise<unknown>,
 *   readAgents: (isPoll?: boolean) => Promise<void>,
 *   setSignIn: (flow: typeof AGENTS.signIn) => void
 * }} AgentTapHandlersCtx
 */

/** @param {AgentTapHandlersCtx} ctx */
export function createAgentTapHandlers(ctx) {
  const { S, bumpAgentTaps, busy, draw, providersAsk, readAgents, setSignIn } =
    ctx;

  /** The tab reserved on his Sign in tap (a browser blocks a later open), kept until T3 names the page or the sign-in ends.
   * @type {Window | null} */
  let signInTab = null;

  const closeSignInTab = () => {
    signInTab?.close();
    signInTab = null;
  };

  /** A sign-in's step from T3: its page opened in the reserved tab, kept until it ends; the tab closed when the sign-in
   * ends or goes on with no page to show.
   * @param {string} instanceId
   * @param {unknown} step */
  function showSignIn(instanceId, step) {
    if (!isAgentStep(step)) {
      setSignIn(undefined);
      closeSignInTab();
      return;
    }
    const isOver = ["idle", "succeeded", "cancelled", "failed"].includes(
      step.phase
    );
    if (step.phase === "failed" || step.phase === "idle") {
      AGENTS.why =
        step.message !== undefined && step.message !== ""
          ? step.message
          : "Sign-in ended. Choose Sign in again to get a new code.";
    }
    if (!isOver && step.url !== undefined && signInTab !== null) {
      signInTab.location.href = step.url;
      signInTab = null;
    } else if (isOver || step.phase !== "starting") {
      closeSignInTab();
    }
    if (isOver) {
      AGENTS.popupBlocked = false;
      if (step.phase === "succeeded") {
        window.focus();
      }
    }
    setSignIn(isOver ? undefined : { instanceId, step });
    draw();
  }

  /** A running sign-in's state from T3, read on the page's poll: its page or code once T3 has it. */
  async function readAgentSignIn() {
    const flow = AGENTS.signIn;
    if (flow === undefined || S.busy !== null) {
      return;
    }
    const step = await providersAsk(
      { instanceId: flow.instanceId, op: "sign-in-state" },
      true
    );
    // A failed read ends nothing: only a step T3 returned does.
    if (isAgentStep(step) && AGENTS.signIn === flow && ctx.S.busy === null) {
      showSignIn(flow.instanceId, step);
    }
  }

  /** @param {NonNullable<typeof AGENTS.signIn>} flow */
  function buildAgentFinishRun(flow) {
    /** @type {HTMLInputElement | null} */
    const paste = document.querySelector("#agent-paste");
    /** @type {NodeListOf<HTMLInputElement>} */
    const fields = document.querySelectorAll("[data-agent-field]");
    const values = Object.fromEntries(
      [...fields].map((f) => [f.dataset.agentField ?? "", f.value])
    );
    const pasted = paste === null ? "" : paste.value.trim();
    if (fields.length === 0 && pasted === "") {
      paste?.focus();
      return undefined;
    }
    return async () => {
      const step = await providersAsk({
        flowId: flow.step.flowId,
        instanceId: flow.instanceId,
        op: "finish-sign-in",
        ...(fields.length > 0
          ? { interactionId: flow.step.interactionId, values }
          : { callback: pasted }),
      });
      // A refused answer (a wrong paste) ends nothing: T3's sign-in still waits for the right one.
      if (isAgentStep(step)) {
        showSignIn(flow.instanceId, step);
      }
    };
  }

  /** What a tap on the agents page asks of T3, or undefined when it asks nothing (or isn't the page's).
   * @param {DOMStringMap} d
   * @returns {(() => Promise<unknown>) | undefined} */
  function agentRunOf(d) {
    const flow = AGENTS.signIn;
    const signInId = d.agentSignIn;
    if (signInId !== undefined) {
      AGENTS.backupDraft = undefined;
      S.confirmingDeepSeek = false;
      closeSignInTab();
      signInTab = window.open("", "_blank");
      AGENTS.popupBlocked = signInTab === null;
      if (signInTab !== null) {
        signInTab.opener = null;
      }
      return async () =>
        showSignIn(
          signInId,
          await providersAsk({ instanceId: signInId, op: "sign-in" })
        );
    }
    if (
      d.agentBackupConfirm !== undefined &&
      flow === undefined &&
      AGENTS.backupDraft?.confirming === true
    ) {
      const { instanceId, model } = AGENTS.backupDraft;
      return async () => {
        const reply = await providersAsk({
          confirmed: true,
          instanceId,
          model,
          op: "set-backup",
        });
        if (isAgentRows(reply)) {
          AGENTS.backupDraft = undefined;
        }
      };
    }
    if (d.agentBackupClear !== undefined && flow === undefined) {
      return async () => {
        const reply = await providersAsk({ op: "clear-backup" });
        if (isAgentRows(reply)) {
          AGENTS.backupDraft = undefined;
        }
      };
    }
    if (d.agentFinish !== undefined && flow !== undefined) {
      return buildAgentFinishRun(flow);
    }
    if (d.agentCancel !== undefined && flow !== undefined) {
      return async () => {
        AGENTS.popupBlocked = false;
        setSignIn(undefined);
        closeSignInTab();
        if (flow.step.flowId !== undefined) {
          await providersAsk({
            flowId: flow.step.flowId,
            instanceId: flow.instanceId,
            op: "cancel-sign-in",
          });
        }
      };
    }
    const plain = PLAIN_AGENT_TAPS.find(([key]) => d[key] !== undefined);
    if (plain === undefined) {
      return undefined;
    }
    const [key, op] = plain;
    AGENTS.signingOut = undefined;
    AGENTS.removing = undefined;
    return () => providersAsk({ instanceId: d[key], op });
  }

  /** A tap whose ask failed outside T3's answer (the page lost its server): said on the page.
   * @param {unknown} error */
  function reportAgentTapFailure(error) {
    AGENTS.why = String(error);
    draw();
  }

  /** Handles UI-only backup picker and confirmation state transitions.
   * @param {DOMStringMap} d */
  function backupUiTap(d) {
    if (AGENTS.signIn !== undefined || S.busy !== null) {
      return false;
    }
    const rows = AGENTS.rows ?? [];
    const eligible = rows.filter((a) => (a.backupModels?.length ?? 0) > 0);
    if (d.agentBackupOpen !== undefined) {
      const cur = rows.find((a) => Boolean(a.backupModel));
      const init =
        eligible.find((a) => a.instanceId === cur?.instanceId) ??
        eligible.at(0);
      if (init !== undefined) {
        const keep =
          cur?.instanceId === init.instanceId &&
          init.backupModels?.some((m) => m.id === cur.backupModel) === true;
        AGENTS.signingOut = undefined;
        AGENTS.removing = undefined;
        AGENTS.backupDraft = {
          confirming: false,
          instanceId: init.instanceId,
          model:
            (keep ? cur.backupModel : undefined) ??
            defaultBackupModelOf(init)?.id ??
            "",
        };
        draw();
      }
      return true;
    }
    if (d.agentBackupAccount !== undefined) {
      const picked = eligible.find(
        (a) => a.instanceId === d.agentBackupAccount
      );
      if (picked !== undefined) {
        AGENTS.backupDraft = {
          confirming: false,
          instanceId: picked.instanceId,
          model: defaultBackupModelOf(picked)?.id ?? "",
        };
        draw();
      }
      return true;
    }
    if (d.agentBackupCancel !== undefined) {
      AGENTS.backupDraft = undefined;
      draw();
      return true;
    }
    const draft = AGENTS.backupDraft;
    if (draft === undefined) {
      return false;
    }
    if (d.agentBackupModel !== undefined) {
      AGENTS.backupDraft = {
        ...draft,
        confirming: false,
        model: d.agentBackupModel,
      };
    } else if (d.agentBackupReview !== undefined) {
      AGENTS.backupDraft = { ...draft, confirming: true };
    } else if (d.agentBackupBack !== undefined) {
      AGENTS.backupDraft = { ...draft, confirming: false };
    } else {
      return false;
    }
    draw();
    return true;
  }

  /** A tap on an agent account's control: one ask of T3, then the accounts read again. Whether the tap was the page's.
   * @param {HTMLElement} el */
  function agentTap(el) {
    const d = el.dataset;
    // Sign out signs him out across this PC, and Remove drops an added account: each asks once, in the row.
    if (d.agentSignOut !== undefined || d.agentStay !== undefined) {
      AGENTS.signingOut = d.agentSignOut;
      draw();
      return true;
    }
    if (d.agentRemove !== undefined || d.agentKeep !== undefined) {
      AGENTS.removing = d.agentRemove;
      draw();
      return true;
    }
    if (backupUiTap(d)) {
      return true;
    }
    const isAgentControl = Object.keys(d).some((k) => k.startsWith("agent"));
    if (!isAgentControl) {
      return false;
    }
    if (S.busy !== null) {
      return true;
    }
    const run = agentRunOf(d);
    if (run === undefined) {
      return true;
    }
    bumpAgentTaps();
    busy("Asking your agents…", async () => {
      // A tap starts afresh; what went wrong stays until his next one, never cleared by a read.
      AGENTS.why = "";
      await run();
      await readAgents();
    }).catch(reportAgentTapFailure);
    return true;
  }

  return { agentTap, readAgentSignIn };
}

export default null;
