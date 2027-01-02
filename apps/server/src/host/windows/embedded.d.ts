// A file `bun build --compile` embeds, imported `with { type: "file" }`: its path (`tray.ts`, `supervise.ts`).
declare module "*.ico" {
  const path: string;
  export default path;
}

declare module "*.ps1" {
  const path: string;
  export default path;
}

// Setup's page and what it shows (`setup-server.ts`): the page's own files, and the brand's tokens, mark and font. The
// patterns name those alone: any other `.js` or `.css` import stays a module the code must type for itself.
declare module "*/setup/index.html" {
  const path: string;
  export default path;
}

declare module "*/setup.css" {
  const path: string;
  export default path;
}

declare module "*/tokens.css" {
  const path: string;
  export default path;
}

declare module "*/setup.js" {
  const path: string;
  export default path;
}

declare module "*/setup-actions.js" {
  export function googleSignInWhy(said: string): string;
  export function createSetupActions(ctx: Record<string, unknown>): {
    activityScanTap: (action: string) => Promise<void>;
    answerApproval: (id: string, option: string) => Promise<void>;
    clearActivityScan: () => void;
    continueApproval: (id: string) => Promise<void>;
    syncActivityScan: (step: string) => void;
    connectAll: (signal?: AbortSignal) => Promise<void>;
    connectAnotherGoogle: (signal?: AbortSignal) => Promise<void>;
    deferAi: () => Promise<void>;
    readApprovals: () => Promise<void>;
    readFolders: (isQuiet?: boolean, direction?: number) => Promise<void>;
  };
  const path: string;
  export default path;
}

declare module "*/setup-handlers.js" {
  const path: string;
  export default path;
}

declare module "*/setup-messaging.js" {
  const path: string;
  export default path;
}

declare module "*/setup-run.js" {
  const path: string;
  export default path;
}

declare module "*/setup-state.js" {
  export const FIRST_RUN_STEPS: readonly string[];
  export const LANGS: string[];
  export const MAC_ONLY: ReadonlyMap<string, string>;
  export const STEPS: string[];
  export const S: Record<string, unknown>;
  export const aiCommand: (defer?: boolean) => string[] | null;
  export const aiIntegration: () => Record<string, unknown> | undefined;
  export const aiPicks: () => {
    fig?: string;
    figSmall?: string;
    id: string;
    line: string;
    name: string;
  }[];
  export const enterPair: (app: { phonePaired?: boolean } | null) => void;
  export const hasEnabledSources: () => boolean;
  export const hasPairedPendantIn: (
    ints:
      | readonly {
          id?: string;
          requirements?: readonly {
            done?: boolean;
            kind?: string;
            what?: string;
          }[];
          state?: string;
        }[]
      | null
      | undefined
  ) => boolean;
  export const hasUnfinishedFirstRun: () => boolean;
  export const integrationWithId: (
    id: string
  ) => Record<string, unknown> | undefined;
  export const sources: () => Record<string, unknown>[];
  export const isHistoryEligible: () => boolean;
  export const isMemoryAiReady: () => boolean;
  export const isPaidHistory: () => boolean;
  export const notePhoneOnPairStep: (app: {
    phonePaired?: boolean;
    started?: boolean;
  }) => boolean;
  export const nextStep: () => string | null;
  export const isAlone: () => boolean;
  export const isAnswerOff: () => boolean;
  export const isKnown: (id: string) => boolean;
  export const live: () => string[];
  export const phoneOriginProblem: () => string;
  export const picked: () => { from: string; usd?: number } | null;
  export const progressDotKeyOf: (step: string) => string;
  export const progressSteps: () => string[];
  export const savedStepOf: (id: string) => string;
  export const skipAppsDestination: () => string | null;
  export const needsIdentity: () => boolean;
  export const stepNow: () => string;
  const path: string;
  export default path;
}

declare module "*/setup-agents.js" {
  export function agentsPage(): string;
  export function aiReadinessOf(
    rawState: unknown,
    aiInt?: { problem?: string; state?: string; why?: string },
    isClosing?: boolean
  ): {
    agents: {
      detail?: string;
      kind: string;
      label: string;
      needsSetup?: boolean;
    };
    memory: {
      detail?: string;
      isQuotaPaused?: boolean;
      kind: string;
      label: string;
    };
  } | null;
  export function agentLimitSummaryOf(
    account: {
      label: string;
      limit?: { kind: string; resetsAt: string; windowDurationMins?: number };
    },
    options?: { locale?: string; now?: Date; timeZone?: string }
  ): string;
  export const AGENTS: {
    backupDraft?: { confirming: boolean; instanceId: string; model: string };
    rows?: Record<string, unknown>[];
    removing?: string;
    signIn?: {
      delayed?: boolean;
      instanceId: string;
      step: Record<string, unknown>;
    };
    signingOut?: string;
    why: string;
  };
  export function createCodexActions(ctx: Record<string, unknown>): {
    cancelAction: () => void;
    cancelAiFlow: () => void;
    codexLines: () => {
      fix: string;
      run: () => Promise<{ ok: boolean; why?: string }>;
      t: string;
      wait: string;
      why: string;
    }[];
    isCodexTap: (el: HTMLElement) => boolean;
    loadModels: () => Promise<boolean>;
    remove: () => Promise<boolean>;
    retryAction: () => Promise<boolean>;
    selectModel: (model: string) => Promise<boolean>;
    update: () => Promise<boolean>;
  };
  const path: string;
  export default path;
}

declare module "*/page-clock.js" {
  const path: string;
  export default path;
}

declare module "*/setup-steps.js" {
  export function speechScopeOf(state: unknown): "local" | "hybrid" | "mai";
  export function speechStatusOf(job: {
    state: string;
    line: string;
    since?: number;
  }): string;
  const path: string;
  export const cleanPhone: (raw: string) => string;
  export const invalidPhone: (raw: string) => boolean;
  export function createClaudeLines(ctx: {
    command: (
      args: string[],
      input: undefined,
      onLine: (text: string) => void,
      signal: AbortSignal
    ) => Promise<{ code: number; error?: string }>;
    draw: () => void;
    timeoutMs?: number;
  }): {
    controller?: AbortController;
    run: () => Promise<{ ok: boolean; why?: string }>;
    wait: string;
  }[];
  export function optionCard(o: Record<string, unknown>): string;
  export function runFlowSteps(
    flow: {
      at: number;
      done: boolean;
      lines: {
        controller?: AbortController;
        run: () =>
          | boolean
          | Promise<boolean>
          | Promise<{ ok: boolean; why?: string }>;
        wait?: string;
        why?: string;
      }[];
      running: boolean;
      why: string;
    },
    opts: {
      before?: () => Promise<string>;
      draw: () => void;
      onStartLine?: () => void;
    }
  ): Promise<boolean>;
  export function sourcesAnswerOf(
    list: { id: string; state: string }[],
    picked: Record<string, boolean>
  ): string | null;
  export function createStepsUI(ctx: Record<string, unknown>): {
    address: () => string;
    agents: () => string;
    ai: () => string;
    backup: () => string;
    computer: () => string;
    done: () => string;
    far: () => string;
    langs: () => string;
    pair: () => string;
    identity: () => string;
    sources: () => string;
  };
  export function elapsedOf(ms: number): string;
  export function progressOf(line: unknown): {
    label: string;
    pct: number | null;
  };
  export function stepAnswerOf(
    id: string,
    ctx: Record<string, unknown>
  ): string | null;
  export default path;
}

declare module "*.svg" {
  const path: string;
  export default path;
}

declare module "*.ttf" {
  const path: string;
  export default path;
}

declare module "*/setup-address.js" {
  export function webAddressStateOf(
    web: {
      address?: string | null;
      expires?: string | null;
      name?: string | null;
      pendingName?: string | null;
    } | null,
    now?: number
  ): "absent" | "expired" | "pending" | "ready" | "unknown";
  export function isWebAddressSettling(state: Record<string, unknown>): boolean;
  export function createAddressActions(ctx: {
    S: Record<string, unknown>;
    command: (
      args: string[],
      input?: string,
      onLine?: (line: string) => void
    ) => Promise<{ code: number; out: string }>;
    draw: () => void;
    json: (text: string) => unknown;
    leave: () => void;
  }): {
    answerAddress: () => Promise<void>;
    readWebStatus: (background?: boolean) => Promise<void>;
  };
  const path: string;
  export default path;
}

declare module "*/setup-computer-screen.js" {
  export function createComputerScreen(ctx: {
    busy: (label: string, run: () => Promise<void>) => Promise<void>;
    command: (
      args: string[]
    ) => Promise<{ code: number; error?: string; out: string }>;
    draw: () => void;
    finish: () => void;
    go: (by: number) => void;
    json: (out: string) => unknown;
    refresh: () => Promise<void>;
    writeSetting: (key: string, value: unknown) => Promise<boolean>;
  }): {
    answered: () => Promise<void>;
    answers: () => { go: string; skip: string | null };
    ask: (id: string) => Promise<void>;
    back: () => boolean;
    enter: () => Promise<void>;
    notNow: () => Promise<void>;
    page: () => string;
    read: () => Promise<void>;
  };
  const path: string;
  export default path;
}

declare module "*/setup-whatsapp.js" {
  const path: string;
  export default path;
}

declare module "*/setup-move.js" {
  export interface MoveActions {
    continueAfterRestore: () => Promise<void>;
    discover: (
      extraFolder?: string,
      opts?: { silent?: boolean }
    ) => Promise<void>;
    leaveArrive: () => void;
    prepare: () => Promise<void>;
    restore: (takeover?: boolean) => Promise<void>;
    resume: () => Promise<void>;
    showList: () => void;
    stop: () => void;
    syncPoll: () => void;
  }
  export function createMoveActions(deps: {
    S: Record<string, unknown>;
    command: (
      args: string[],
      input?: string,
      onLine?: (line: string) => void
    ) => Promise<{ code: number; error?: string; out: string }>;
    draw: () => void;
    finish: () => void;
    readApp: () => Promise<void>;
    readScreen?: () => Promise<void>;
    readState: (quick?: boolean) => Promise<void>;
    shownStep?: () => string;
  }): MoveActions;
  export function effectiveMoveMode(
    S: Record<string, unknown>
  ): "arrive" | "leave" | "resting" | "restored";
  export function isMoveSourceActiveElsewhere(
    S: Record<string, unknown>
  ): boolean;
  export function movePageHtml(
    S: Record<string, unknown>,
    moveStages?: { arrive?: readonly string[]; leave?: readonly string[] }
  ): string;
  export function stageListHtml(
    stages: readonly string[] | undefined,
    currentIdx: number,
    detail: string | undefined
  ): string;
  export function parseMoveJson(
    out: string
  ): Record<string, unknown> | Record<string, unknown>[] | null;
  export function parseMoveProgressLine(
    line: string
  ): { label: string; phase: string; stage: number } | null;
  export function welcomeMoveHtml(S: Record<string, unknown>): string;
  const path: string;
  export default path;
}
