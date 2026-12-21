import { z } from "zod";

import { clock } from "../../core/clock";
import { digest } from "../../core/hash";
import { recordOwnerSpeakerAnswer } from "./owner-speaker-answers";
import type { Write } from "./voice-server-call";
import { writeVoiceServer } from "./voice-server-call";

const SPECIAL = new Set(["unknown", "media"]);
const seg = (v?: string) => encodeURIComponent(v ?? "");

/** What the owner's correction carries (the connector's `correct_memory` arguments). */
export const Fix = z.object({
  aliases: z.array(z.string()).max(20).optional(),
  id: z
    .string()
    .optional()
    .describe(
      "title: a conversation id; rename_person, merge_people: a voice server person id"
    ),
  jobId: z.string().optional().describe("speaker: the recording's id"),
  label: z.string().optional().describe("speaker: the voice's label"),
  name: z.string().optional().describe("rename_person: the new name"),
  newName: z.string().optional().describe("speaker: a new person's name"),
  personId: z
    .string()
    .optional()
    .describe("merge_people: the person folded into `id`, then deleted"),
  title: z
    .string()
    .nullable()
    .optional()
    .describe("title: the new title, or null to clear it"),
  to: z
    .string()
    .optional()
    .describe('speaker: a voice server person id, "unknown" or "media"'),
  turnIndex: z
    .int()
    .min(0)
    .optional()
    .describe("speaker: only this turn, not the whole voice"),
});
type Fix = z.infer<typeof Fix>;

/**
 * Who a voice is, as the voice server takes it: a person, "unknown" or "media", or a new person. The new person's id is ours and
 * comes from the voice and the name (a v5-shaped UUID, as the voice server wants), so a replay makes nobody twice.
 */
function speakerTarget(a: Fix) {
  if (a.to) {
    return SPECIAL.has(a.to)
      ? { kind: a.to }
      : { kind: "person", personId: a.to };
  }
  if (a.newName) {
    const h = digest("sha1", `${a.jobId}|${a.label}|${a.newName}`, 32);
    const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20)}`;
    return { id, kind: "new", name: a.newName };
  }
  throw new Error("speaker needs: to or newName");
}

/** The corrections Life forwards to the voice server, the owner's explicit ones (all its writes: `VOICE_SERVER_WRITES`). Each names the fields it needs and the request it makes. */
const FORWARDS: Record<
  string,
  { needs: (keyof Fix)[]; request: (a: Fix) => Write }
> = {
  merge_people: {
    needs: ["id", "personId"],
    request: (a) => ({
      body: { personId: a.personId },
      method: "POST",
      path: `/people/${seg(a.id)}/merge`,
    }),
  },
  rename_person: {
    needs: ["id"],
    request: (a) => ({
      body: { aliases: a.aliases, name: a.name },
      method: "PATCH",
      path: `/people/${seg(a.id)}`,
    }),
  },
  speaker: {
    needs: ["jobId", "label"],
    request: (a) => ({
      body: { target: speakerTarget(a), turnIndex: a.turnIndex },
      method: "PUT",
      path: `/transcripts/${seg(a.jobId)}/speakers/${seg(a.label)}`,
    }),
  },
  title: {
    needs: ["id", "title"],
    request: (a) => ({
      body: { editedAt: clock().toISOString(), title: a.title },
      method: "PUT",
      path: `/conversations/${seg(a.id)}/title`,
    }),
  },
};
export const FORWARD_KINDS = Object.keys(FORWARDS);

/** Sends one correction the owner approved, logging the request before it and the answer after it. */
export async function forward(kind: string, a: Fix) {
  const f = FORWARDS[kind];
  if (!f) {
    throw new Error(`not a forwardable correction: ${kind}`);
  }
  const missing = f.needs.filter((k) => a[k] === undefined);
  if (missing.length > 0) {
    throw new Error(`${kind} needs: ${missing.join(", ")}`);
  }
  if (
    kind === "speaker" &&
    a.jobId !== undefined &&
    a.jobId !== "" &&
    !(a.to !== undefined && SPECIAL.has(a.to))
  ) {
    // Arm the finality guard before sending so a fast feed update never releases a held wake.
    recordOwnerSpeakerAnswer(a.jobId, a.turnIndex);
  }
  return await writeVoiceServer(f.request(a));
}
