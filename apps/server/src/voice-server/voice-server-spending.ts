import { z } from "zod";

import { call } from "./voice-server-call";

// What Voice spent (its `GET /spending`, at most 31 days a call): its transcription jobs, the chat voice notes it
// heard and its model runs on the Mac. Read into spends by `spendsOfVoice` (memory/runs/spends.ts).

export const VoiceSpending = z.object({
  jobs: z.array(
    z.object({
      at: z.string(),
      billableSeconds: z.number(),
      outcome: z.enum(["billed", "maybe_billed"]),
      seconds: z.number(),
      sentAt: z.string().optional(),
      transcriber: z.enum(["scribe", "speech", "mai", "speech-mai"]),
    })
  ),
  modelRuns: z.array(
    z.object({
      at: z.string(),
      costUsd: z.number().optional(),
      inputTokens: z.number(),
      latencyMs: z.number().nullable(),
      model: z.string(),
      outputTokens: z.number(),
      provider: z.enum(["claude-code", "codex", "openrouter"]),
    })
  ),
  unsettled: z.number(),
  voiceNotes: z.array(
    z.object({
      at: z.string(),
      billableSeconds: z.number().nullable(),
      route: z.string().nullable(),
      seconds: z.number().nullable(),
    })
  ),
});
export type VoiceSpending = z.infer<typeof VoiceSpending>;

/** Voice's spending from `from` to `to` (instants, at most 31 days: Life bounds the day). */
export const readVoiceSpending = async (from: string, to: string) =>
  VoiceSpending.parse(
    await call(`/spending?${new URLSearchParams({ from, to })}`)
  );
