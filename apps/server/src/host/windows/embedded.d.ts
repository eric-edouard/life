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

declare module "*/setup-run.js" {
  const path: string;
  export default path;
}

declare module "*/setup-state.js" {
  export const LANGS: string[];
  export const STEPS: string[];
  export const S: Record<string, unknown>;
  export const aiCommand: () => string[] | null;
  export const aiPicks: () => {
    fig?: string;
    figSmall?: string;
    id: string;
    line: string;
    name: string;
  }[];
  export const enterPair: (app: { phonePaired?: boolean } | null) => void;
  export const notePhoneOnPairStep: (app: {
    phonePaired?: boolean;
    started?: boolean;
  }) => boolean;
  export const nextStep: () => string;
  export const live: () => string[];
  export const phoneOriginProblem: () => string;
  export const savedStepOf: (id: string) => string;
  export const stepNow: () => string;
  const path: string;
  export default path;
}

declare module "*/setup-steps.js" {
  const path: string;
  export const AGENTS: {
    rows?: Record<string, unknown>[];
    removing?: string;
    signIn?: { instanceId: string; step: Record<string, unknown> };
    signingOut?: string;
    why: string;
  };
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
  export function runFlowSteps(
    flow: Record<string, unknown>,
    opts: { draw: () => void }
  ): Promise<boolean>;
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
  export function createStepsUI(ctx: Record<string, unknown>): {
    agents: () => string;
    ai: () => string;
    computer: () => string;
    done: () => string;
    far: () => string;
    langs: () => string;
    pair: () => string;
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
