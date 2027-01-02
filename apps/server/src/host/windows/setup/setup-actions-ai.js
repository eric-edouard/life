// AI and voice setup flow actions for the Windows setup page (`setup-actions.js`).

import { CANCELLED } from "./setup-agents.js";
import {
  aiCommand,
  aiIntegration,
  aiPicks,
  creditsDone,
  hasAiToKeep,
  OPENROUTER_CREDITS,
  started,
} from "./setup-state.js";
import {
  aiCardStatusOf,
  createClaudeLines,
  runFlowSteps,
} from "./setup-steps.js";

/**
 * @typedef {import("./setup-state.js").SetupPageState} SetupPageState
 * @typedef {{ code: number, error?: string, out: string }} CommandOut
 * @typedef {{ controller?: AbortController, fix?: string, needsSavedAI?: boolean, run: () => Promise<unknown>, since?: number, t?: string, wait?: string, why?: string }} AiFlowLine
 * @typedef {{
 *   S: SetupPageState,
 *   codex: { codexLines: () => AiFlowLine[] },
 *   command: (args: string[], input?: string, onLine?: (line: string) => void, signal?: AbortSignal) => Promise<CommandOut>,
 *   draw: () => void,
 *   go: (by: number) => void,
 *   json: (text: string) => unknown,
 *   readAgents?: (isPoll?: boolean) => Promise<void>,
 *   readState: (quick?: boolean) => Promise<void>,
 *   saveCursor: (step: string) => Promise<boolean>
 * }} SetupAiActionsCtx
 */

/** Builds AI, voice-key, and computer-recheck actions for the setup page.
 * @param {SetupAiActionsCtx} ctx */
export function createSetupAiActions(ctx) {
  const {
    S,
    codex,
    command,
    draw,
    go,
    json,
    readAgents,
    readState,
    saveCursor,
  } = ctx;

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
    const isAborted = () => signal?.aborted === true;
    for (let waited = 0; waited < seconds; waited += 3) {
      if (isAborted()) {
        return false;
      }
      await readState();
      if (isAborted()) {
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
    const runPromise = runFlowSteps(
      /** @type {Parameters<typeof runFlowSteps>[0]} */ (flow),
      {
        before: id === "ai" && S.needsAI && !S.keepsAI ? saveAiPick : undefined,
        draw,
        onStartLine: () => {
          S.openedUrl = "";
          S.popupBlocked = false;
        },
      }
    );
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

  /**
   * @param {string} choice
   * @returns {AiFlowLine[]}
   */
  function aiLines(choice) {
    if (choice === "codex") {
      return codex.codexLines();
    }
    if (choice === "claude") {
      return createClaudeLines({ command, draw });
    }
    /** @type {{ controller?: AbortController, fix?: string, needsSavedAI?: boolean, run: () => Promise<unknown>, since?: number, t: string, wait: string, why: string }[]} */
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
      S.flows.ai?.running === true ||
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
            flow.lines?.[flow.at ?? 0]
          );
        // Bump runId before aborting so the exiting cancelled run cannot clobber the credits check.
        flow.runId = (flow.runId ?? 0) + 1;
        activeLine?.controller?.abort();
        if ((flow.at ?? 0) <= openRouterIdx) {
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
      S.flows.ai?.running === true ||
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

  async function deferAi() {
    if (
      S.app?.started !== false ||
      S.ai !== null ||
      S.flows.ai?.running === true ||
      S.confirmingDeepSeek === true
    )
      return;
    S.saveWhy = await saveAiPick(true);
    if (S.saveWhy === "") {
      if (started()) go(1);
      else
        S.saveWhy =
          "Life couldn’t confirm setup. Check your connection and try again.";
    }
  }

  return {
    cancelAiConfirm,
    changeAiAccount,
    confirmAi,
    deferAi,
    pickAi,
    readVoiceKey,
    retryComputer,
    runFlow,
    saveOpenRouterKey,
    startVoiceFlow,
  };
}

export default null;
