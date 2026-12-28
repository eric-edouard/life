// What the owner keeps of what the Pendant hears (store/recording-choices.ts), set through Life's settings gate.
import { createRoute, z } from "@hono/zod-openapi";
import { keptAudioChoices, keptVoicesChoices } from "@voice/db/schema";

import { myConversationsNeeds } from "../keeping/index";
import type { Services } from "../services";
import { chooseRecording, recordingChoice } from "../store/index";
import { ApiError, json, router } from "./common";

const RecordingChoice = z
  .object({
    at: z.iso
      .datetime()
      .describe(
        "When he chose it: it counts for what is recorded from then on"
      ),
    audio: z
      .enum(keptAudioChoices)
      .describe(
        "`audio_and_words`, or `words`: the audio goes once its words are written"
      ),
    revision: z
      .number()
      .int()
      .positive()
      .describe("Life's number for the choice, newer than every one before"),
    voices: z
      .enum(keptVoicesChoices)
      .describe(
        "`everyone`, or `my_conversations`: only conversations the owner speaks in, the rest deleted"
      ),
  })
  .openapi("RecordingChoice");
const Now = z
  .object({
    choice: RecordingChoice.nullable(),
    myConversationsNeeds: z
      .enum(["local_speech", "owner_voice"])
      .nullable()
      .describe(
        "What this computer lacks to keep only his conversations: speech recognition of its own, or his voice taught"
      ),
  })
  .openapi("RecordingChoiceNow");

export const recordingChoiceRoutes = ({
  config,
  db,
}: Pick<Services, "config" | "db">) => {
  const now = () => {
    const choice = recordingChoice();
    return {
      choice: choice && { ...choice, at: choice.at.toISOString() },
      myConversationsNeeds: myConversationsNeeds(db, config),
    };
  };
  return router()
    .openapi(
      createRoute({
        method: "get",
        path: "/recording-choice",
        responses: {
          200: json(
            Now,
            "The choice in force; null while he never made one: everyone's voice, audio and words"
          ),
        },
      }),
      (c) => c.json(now(), 200)
    )
    .openapi(
      createRoute({
        description:
          "Stores his choice for what is recorded from `at` on. Refused when it isn't newer than the last, so a late retry " +
          "never undoes a newer one; the same one again changes nothing.",
        method: "put",
        path: "/recording-choice",
        request: {
          body: {
            content: { "application/json": { schema: RecordingChoice } },
            required: true,
          },
        },
        responses: {
          200: json(Now, "The choice in force"),
          409: json(ApiError, "A newer choice is in force"),
        },
      }),
      (c) => {
        const { at, ...choice } = c.req.valid("json");
        return chooseRecording(db, { ...choice, at: new Date(at) })
          ? c.json(now(), 200)
          : c.json(
              {
                error: "invalid_state" as const,
                message: "A newer choice is in force.",
              },
              409
            );
      }
    );
};
