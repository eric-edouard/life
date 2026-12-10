import { z } from "zod";

/** A standing agent's role, one active or stopped at most of each: `caretaker` (fixes what Life got wrong, on his complaint through Ask Life), `main` (the main session: answers his words through Ask Life). Every other agent is a worker, with no role. */
export const AgentRole = z.enum(["caretaker", "main"]);

export type AgentRole = z.infer<typeof AgentRole>;
