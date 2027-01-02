import { z } from "zod";

import { MIN } from "../../core/clock";
import { localHttp } from "../../core/local-http";

/** Local vision is a fixed loopback transport, never a selectable remote engine. */
interface LocalPhotoCall {
  input: Uint8Array;
  kind: "local-photo";
  prompt: string;
  url: string;
}

const Reply = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().nullable() }) }))
    .min(1),
});

export async function askLocalPhoto({
  url,
  input: image,
  prompt,
}: LocalPhotoCall) {
  const target = new URL(`${url}/v1/chat/completions`);
  const res = await fetch(target.href, {
    ...localHttp(target),
    body: JSON.stringify({
      chat_template_kwargs: { enable_thinking: false },
      max_tokens: 200,
      messages: [
        {
          content: [
            {
              image_url: {
                url: `data:image/jpeg;base64,${Buffer.from(image).toString("base64")}`,
              },
              type: "image_url",
            },
            { text: prompt, type: "text" },
          ],
          role: "user",
        },
      ],
      temperature: 0.2,
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
    signal: AbortSignal.timeout(5 * MIN),
  });
  if (!res.ok) {
    throw new Error(`the describer answered ${res.status}`);
  }
  const text = Reply.parse(
    await res.json()
  ).choices[0]?.message.content?.trim();
  if (typeof text !== "string" || text === "") {
    throw new Error("the describer gave no words");
  }
  return text;
}

export type { LocalPhotoCall };
