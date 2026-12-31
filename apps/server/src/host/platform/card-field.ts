import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import type { Send } from "./browser-pipe";

// One part of a payment card, typed into the field the owner tapped in a browser of Life's handed to him. It goes through
// the browser's own pipe into that field's own page or frame, never the keyboard, which types into whatever window is in
// front, and never the clipboard. The page checks the value itself: none of it comes back.

const digits = (min: number, max: number) =>
  z.string().regex(new RegExp(`^\\d{${min},${max}}$`, "u"));

/** What his phone sends for one field. The expiry is `MM/YY`. */
export const CardPart = z.discriminatedUnion("part", [
  z.object({ part: z.literal("number"), value: digits(12, 19) }).strict(),
  z
    .object({
      part: z.literal("expiry"),
      value: z.string().regex(/^(?:0[1-9]|1[0-2])\/\d{2}$/u),
    })
    .strict(),
  z.object({ part: z.literal("code"), value: digits(3, 4) }).strict(),
  z
    .object({
      part: z.literal("holder"),
      value: z
        .string()
        .max(100)
        .regex(/^[^\p{Cc}]*\S[^\p{Cc}]*$/u),
    })
    .strict(),
]);
export type CardPart = z.infer<typeof CardPart>;

const Targets = z.object({
  targetInfos: z.array(z.object({ targetId: z.string(), type: z.string() })),
});
const Attached = z.object({ sessionId: z.string() });
interface Frame {
  childFrames?: Frame[];
  frame: { id: string };
}
const Frame: z.ZodType<Frame> = z.object({
  childFrames: z.lazy(() => z.array(Frame)).optional(),
  frame: z.object({ id: z.string() }),
});
const World = z.object({ executionContextId: z.number() });
const Found = z.object({
  result: z.object({ objectId: z.string().optional() }),
});
const Said = z.object({ result: z.object({ value: z.unknown().optional() }) });

/** The text field with the cursor, in a page he can trust to be the one it says; null in any other frame. */
const FOCUSED = `(() => {
  if (!isSecureContext || !document.hasFocus()) return null;
  let at = document.activeElement;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  return at instanceof HTMLInputElement && !at.disabled && !at.readOnly && at.checkVisibility() &&
    ["number", "password", "tel", "text"].includes(at.type) ? at : null;
})()`;
/** Still the one with the cursor: what it holds is selected, so typing replaces it. Says whether it wants a long year. */
const TAKE = `function () {
  if (!document.hasFocus() || this.getRootNode().activeElement !== this) return "moved";
  this.select();
  return /[ayj]{4}/i.test(this.placeholder) ? "long year" : "ready";
}`;
const HOLDS = `function (wanted, isDigits) {
  const plain = (words) => isDigits ? words.replace(/\\D/g, "") : words.trim();
  return this.isConnected && wanted.some((one) => plain(one) === plain(this.value));
}`;
/** A page may write the value its own way right after. */
const SETTLE_MS = 150;

export interface CardField {
  objectId: string;
  sessionId: string;
}

const framesOf = ({ childFrames = [], frame }: Frame): string[] => [
  frame.id,
  ...childFrames.flatMap(framesOf),
];

/** The focused text fields among the frames of one page, or of one frame Chrome keeps in its own process. */
const fieldsIn = async (
  send: Send,
  sessionId: string
): Promise<CardField[]> => {
  const { frameTree } = z
    .object({ frameTree: Frame })
    .parse(await send("Page.getFrameTree", {}, sessionId));
  const found = await Promise.all(
    framesOf(frameTree).map(async (frameId): Promise<CardField[]> => {
      // Life's own world: the page's code can't change what these calls mean.
      const { executionContextId } = World.parse(
        await send(
          "Page.createIsolatedWorld",
          { frameId, worldName: "life" },
          sessionId
        )
      );
      const { result } = Found.parse(
        await send(
          "Runtime.evaluate",
          { contextId: executionContextId, expression: FOCUSED },
          sessionId
        )
      );
      return result.objectId === undefined
        ? []
        : [{ objectId: result.objectId, sessionId }];
    })
  );
  return found.flat();
};

/** Calls `run` with the text fields with the cursor in the whole browser: one, or none when he tapped no field. */
export const withFocusedFields = async <T>(
  send: Send,
  run: (fields: CardField[]) => Promise<T>
): Promise<T> => {
  const { targetInfos } = Targets.parse(await send("Target.getTargets", {}));
  const sessions: string[] = [];
  try {
    for (const { targetId, type } of targetInfos) {
      if (type === "page" || type === "iframe") {
        const { sessionId } = Attached.parse(
          await send("Target.attachToTarget", { flatten: true, targetId })
        );
        sessions.push(sessionId);
      }
    }
    const fields = await Promise.all(sessions.map((s) => fieldsIn(send, s)));
    return await run(fields.flat());
  } finally {
    await Promise.allSettled(
      sessions.map((sessionId) =>
        send("Target.detachFromTarget", { sessionId })
      )
    );
  }
};

/** Types `part` into `field`; whether the field then holds it, in whatever way the page writes it. */
export const typeCardPart = async (
  send: Send,
  { objectId, sessionId }: CardField,
  { part, value }: CardPart
): Promise<boolean> => {
  const ask = async (
    functionDeclaration: string,
    args: unknown[] = []
  ): Promise<unknown> =>
    Said.parse(
      await send(
        "Runtime.callFunctionOn",
        {
          arguments: args.map((one) => ({ value: one })),
          functionDeclaration,
          objectId,
          returnByValue: true,
        },
        sessionId
      )
    ).result.value;
  const state = await ask(TAKE);
  if (state !== "ready" && state !== "long year") {
    return false;
  }
  const ways = part === "expiry" ? [value, value.replace("/", "/20")] : [value];
  await send(
    "Input.insertText",
    { text: state === "long year" ? ways.at(-1) : value },
    sessionId
  );
  await delay(SETTLE_MS);
  return (await ask(HOLDS, [ways, part !== "holder"])) === true;
};
