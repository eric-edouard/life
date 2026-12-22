import { z } from "zod";

// Life's fixed names, which its settings use too: the model engines, the sources, the agent's word.

/**
 * The model engine he chooses for every step (apps/server/src/models/llm.ts, his `engine` setting); the bench names one
 * per run (`LIFE_LLM`). claude and codex: the owner's subscriptions, through their CLIs; allmodels and openrouter: his
 * API keys, one per router of the engine's routes (`routesOf`).
 */
export const Engine = z.enum(["claude", "codex", "allmodels", "openrouter"]);

export type Engine = z.infer<typeof Engine>;

/** What `bun life init --engine` offers: memory on Claude, Codex or OpenRouter, or memory on OpenRouter and the agent service on Claude. */
export const ENGINE_CHOICES = [
  "claude",
  "codex",
  "openrouter",
  "both",
] as const;
export type EngineChoice = (typeof ENGINE_CHOICES)[number];

/**
 * The fewest characters a token holds, a low bound on purpose: a text of n characters is at most n / CHARS_PER_TOKEN
 * tokens. So what is sized by it fits, and a count of tokens made with it is a ceiling. Here, not in `models/`, so the
 * guard's bundle reads it without the model layer.
 */
export const CHARS_PER_TOKEN = 3;
