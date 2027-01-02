// A status card (the status snapshot's unit, `snapshot.ts`): its shape and the rule that picks its tone. A card built
// outside the snapshot (the agent service's, `agent-service-status.ts`) uses the same. The nightly tick keeps the red ones
// for broken setup (`redCards`); nothing else reads a card.

export type Tone = "bad" | "idle" | "ok" | "warn";

export interface Card {
  /** When its headline happened. */
  at?: string | null;
  group: string;
  headline: string;
  id: string;
  name: string;
  tone: Tone;
  word: string;
}

/** The first state whose condition holds: a card's tone and word by precedence. */
export const firstOf = (
  ...rules: [
    boolean | undefined,
    Pick<Card, "tone" | "word"> & Partial<Pick<Card, "headline">>,
  ][]
) =>
  rules.find(([holds]) => holds === true)?.[1] ?? {
    tone: "idle" as Tone,
    word: "unknown",
  };
