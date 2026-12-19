// The runtime names Life stored before agents ran on a T3 selection (`ModelSelection`), and the T3 instance and effort
// option each ran on (`INSTANCE`, `runtimes/t3/t3-runtime.ts`, before 19 Dec 2026). Read only by the one-time store
// step `selections-from-runtimes` (`agent-service/store/store-step.ts`). Delete with it once run on his installations.

export const RETIRED_RUNTIME_INSTANCES = {
  claude: { effort: "effort", instanceId: "claudeAgent" },
  codex: { effort: "reasoningEffort", instanceId: "codex" },
  pi: { effort: "thinking", instanceId: "pi" },
} as const;
