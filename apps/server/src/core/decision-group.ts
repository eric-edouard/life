import { z } from "zod";

/** What a check is, for counting: a decision, an ending, a new matter, a guessed person, a Contacts card Life cannot place (`contacts card`), a name it cannot place, a voice, a guess that may be someone else going by its whole name (`same person`), a matter's step that is his (`your move`), someone of his directory who may be at an organization of it (`at organization`). */
export const RequestForOwnerGroup = z.enum([
  "fix",
  "agent question",
  "ending",
  "new matter",
  "guessed person",
  "contacts card",
  "name",
  "voice",
  "same person",
  "your move",
  "at organization",
]);

export type RequestForOwnerGroup = z.infer<typeof RequestForOwnerGroup>;
