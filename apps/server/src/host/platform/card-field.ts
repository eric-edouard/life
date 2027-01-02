import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import type { Send } from "./browser-pipe";
import { acceptsFrame } from "./shopping-pages";

// The owner's payment card, typed into the page of a browser of Life's handed to him: into the fields the page itself names
// as a card's (`autocomplete`), or one part into the field he tapped. It goes through the browser's own pipe into that
// field's own page or frame, never the keyboard, which types into whatever window is in front, and never the clipboard.
// The page checks the value itself: none of it comes back.

const digits = (min: number, max: number) =>
  z.string().regex(new RegExp(`^\\d{${min},${max}}$`, "u"));

/** One part of his card, as his phone sends it. The expiry is `MM/YY`. */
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
const Made = z.object({ executionContextId: z.number() });
const Found = z.object({
  result: z.object({ objectId: z.string().optional() }),
});
const Said = z.object({ result: z.object({ value: z.unknown().optional() }) });

/** What a page calls each part of a card, so that a browser or a password app can fill it. */
const TOKENS = {
  code: "cc-csc",
  expiry: "cc-exp",
  holder: "cc-name",
  number: "cc-number",
} as const satisfies Record<CardPart["part"], string>;
/** A text field he could type in himself. */
const TAKES_TEXT = `(at) => at instanceof HTMLInputElement && !at.disabled && !at.readOnly &&
  at.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && at.offsetWidth > 1 && at.offsetHeight > 1 &&
  ["number", "password", "tel", "text"].includes(at.type)`;
/** The text field with the cursor, in a page he can trust to be the one it says; null in any other frame. */
const FOCUSED = `(() => {
  if (!isSecureContext || !document.hasFocus()) return null;
  let at = document.activeElement;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  return (${TAKES_TEXT})(at) ? at : null;
})()`;
/**
 * The one field this frame names as `part` of a card; null for none, for more than one, or with something else over it (its
 * own label may be). The number's is also in his sight: on the screen, in a frame nothing covers, fades or hides, which
 * the browser alone can tell across sites. The others may be further down the page.
 * shortcut: a month and a year in two fields or lists are not found, he fills them; add when real shops show it matters.
 */
const NAMED = (
  part: CardPart["part"],
  scroll = false
): string => `(async () => {
  if (!isSecureContext || document.visibilityState !== "visible") return null;
  const inputs = (root) => [...root.querySelectorAll("*")].flatMap((at) =>
    [...(at.shadowRoot ? inputs(at.shadowRoot) : []), ...(at instanceof HTMLInputElement ? [at] : [])]);
  const named = inputs(document).filter((at) => (${TAKES_TEXT})(at) &&
    (at.getAttribute("autocomplete") ?? "").toLowerCase().split(/\\s+/).includes("${TOKENS[part]}"));
  if (named.length !== 1) return null;
  const [field] = named;
  if(${scroll})field.scrollIntoView({behavior:"instant",block:"center",inline:"center"});
  const { height, left, top: y, width } = field.getBoundingClientRect();
  const at = [left + width / 2, y + height / 2];
  const under = (root) => {
    const hit = root.elementFromPoint(...at);
    const inner = hit?.shadowRoot && hit !== root.host ? under(hit.shadowRoot) : null;
    return inner ?? hit;
  };
  const over = under(document);
  if (over !== null && over !== field && ![...(field.labels ?? [])].some((label) => label.contains(over))) return null;
  if (${part !== "number"}) return field;
  const isSeen = (at, wants) => new Promise((resolve) => {
    const watch = new IntersectionObserver(([seen]) => { watch.disconnect(); resolve(seen[wants]); }, { delay: 100, trackVisibility: true });
    watch.observe(at);
    setTimeout(() => { watch.disconnect(); resolve(false); }, 1000);
  });
  const seen = await Promise.all([isSeen(field, "isIntersecting"), top === self || isSeen(document.documentElement, "isVisible")]);
  return seen.every(Boolean) ? field : null;
})()`;
/** What it holds is selected, so typing replaces it; still the one with the cursor after. Says whether it wants a long year. */
const TAKE = `function (token, value, long) {
  const valid=()=>this.isConnected && (${TAKES_TEXT})(this) &&
    (!token || this.autocomplete.toLowerCase().split(/\\s+/).includes(token));
  if(!valid())return false;
  if(token)this.focus();
  if(this.getRootNode().activeElement!==this)return false;
  this.select();
  if(!valid() || !document.hasFocus() || this.getRootNode().activeElement!==this)return false;
  return document.execCommand("insertText",false,/[ayj]{4}/i.test(this.placeholder)?long:value);
}`;
const HOLDS = `function (wanted, isDigits) {
  const plain = (words) => isDigits ? words.replace(/\\D/g, "") : words.trim();
  return this.isConnected && wanted.some((one) => plain(one) === plain(this.value));
}`;
/** A page may write the value its own way right after. */
const SETTLE_MS = 150;
/** A page or frame that hangs costs the others no more than this. */
const CALL_MS = 2000;

/** `send` while `mayGoOn`, asked before every call: nothing is typed once he left the screen or stopped waiting. */
const whileHere =
  (send: Send, mayGoOn: () => boolean): Send =>
  async (method, params, sessionId) => {
    if (!mayGoOn()) {
      throw new Error("he left before the card was in");
    }
    return await send(method, params, sessionId, CALL_MS);
  };

/** What came back; a frame that went away or hung meanwhile has nothing. */
const kept = async <T>(asked: Promise<T>[]): Promise<T[]> =>
  (await Promise.allSettled(asked)).flatMap((one) =>
    one.status === "fulfilled" ? [one.value] : []
  );

interface CardField {
  /** Whether it is in the page itself rather than in a frame. */
  isInPage: boolean;
  objectId: string;
  origin: string;
  sessionId: string;
}

const framesOf = ({ childFrames = [], frame }: Frame): string[] => [
  frame.id,
  ...childFrames.flatMap(framesOf),
];

/** A frame of the browser, with Life's own world in it: the page's code can't change what is asked there. */
interface World {
  contextId: number;
  isInPage: boolean;
  origin: string;
  sessionId: string;
}

/** The frames of one page, or of one frame Chrome keeps in its own process. */
const worldsIn = async (send: Send, sessionId: string): Promise<World[]> => {
  const { frameTree } = z
    .object({ frameTree: Frame })
    .parse(await send("Page.getFrameTree", {}, sessionId));
  return await kept(
    framesOf(frameTree).map(async (frameId) => {
      const { executionContextId: contextId } = Made.parse(
        await send(
          "Page.createIsolatedWorld",
          { frameId, worldName: "life" },
          sessionId
        )
      );
      const [origin, isInPage] = z.tuple([z.string(), z.boolean()]).parse(
        Said.parse(
          await send(
            "Runtime.evaluate",
            {
              contextId,
              expression: "[origin, top === self]",
              returnByValue: true,
            },
            sessionId
          )
        ).result.value
      );
      return { contextId, isInPage, origin, sessionId };
    })
  );
};

/** What `expression` finds in each of `worlds`. */
const fieldsBy = async (
  send: Send,
  worlds: World[],
  expression: string
): Promise<CardField[]> => {
  const found = await kept(
    worlds.map(async ({ contextId, ...where }): Promise<CardField[]> => {
      const { result } = Found.parse(
        await send(
          "Runtime.evaluate",
          { awaitPromise: true, contextId, expression },
          where.sessionId
        )
      );
      return result.objectId === undefined
        ? []
        : [{ ...where, objectId: result.objectId }];
    })
  );
  return found.flat();
};

/** Calls `run` with every frame of every tab, and a `send` that works only while `mayGoOn`. */
const withWorlds = async <T>(
  bare: Send,
  mayGoOn: () => boolean,
  run: (send: Send, worlds: World[]) => Promise<T>
): Promise<T> => {
  const send = whileHere(bare, mayGoOn);
  const { targetInfos } = Targets.parse(await send("Target.getTargets", {}));
  const sessions = await kept(
    targetInfos
      .filter(({ type }) => type === "page" || type === "iframe")
      .map(async ({ targetId }) => {
        const attached = await send("Target.attachToTarget", {
          flatten: true,
          targetId,
        });
        return Attached.parse(attached).sessionId;
      })
  );
  try {
    const worlds = await kept(sessions.map((s) => worldsIn(send, s)));
    return await run(send, worlds.flat());
  } finally {
    // Not waited for: a hung page answers late, and he is waiting.
    void Promise.allSettled(
      sessions.map((sessionId) =>
        bare("Target.detachFromTarget", { sessionId })
      )
    );
  }
};

/** Types `part` into `field`; whether the field then holds it, in whatever way the page writes it. */
const typeCardPart = async (
  send: Send,
  { objectId, sessionId }: CardField,
  { part, value }: CardPart,
  automatic = false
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
  const ways = part === "expiry" ? [value, value.replace("/", "/20")] : [value];
  if (
    (await ask(TAKE, [automatic ? TOKENS[part] : null, value, ways.at(-1)])) !==
    true
  )
    return false;
  await delay(SETTLE_MS);
  return (await ask(HOLDS, [ways, part !== "holder"])) === true;
};

/** The order they are typed in: a page may charge once it has the last, so the code goes last. */
const ORDER = ["number", "expiry", "holder", "code"] as const;

/** Types the parts of his card the page names a field for; which ones it then holds. */
export const typeCard = async (
  bare: Send,
  parts: CardPart[],
  mayGoOn: () => boolean,
  checkout?: {
    origin: string;
    local: boolean;
    beforeValue: () => Promise<void>;
  }
): Promise<CardPart["part"][]> =>
  await withWorlds(bare, mayGoOn, async (send, all) => {
    const worlds = checkout
      ? all.filter((w) =>
          acceptsFrame(checkout.origin, w.origin, checkout.local)
        )
      : all;
    if (checkout) {
      if (
        all.filter((w) => w.isInPage).length !== 1 ||
        !worlds.some((w) => w.isInPage && w.origin === checkout.origin)
      )
        return [];
    }
    const focus = checkout ? [...new Set(worlds.map((w) => w.sessionId))] : [];
    try {
      await Promise.all(
        focus.map((id) =>
          send("Emulation.setFocusEmulationEnabled", { enabled: true }, id)
        )
      );
      const numbers = await fieldsBy(
        send,
        worlds,
        NAMED("number", checkout !== undefined)
      );
      const [number] = numbers;
      // An origin "null" is no one's in particular.
      if (
        number === undefined ||
        numbers.length > 1 ||
        number.origin === "null"
      ) {
        return [];
      }
      // The rest goes only where the number goes; a shop may ask for the name on its own page.
      const near = worlds.filter((w) => w.origin === number.origin);
      if (checkout) {
        for (const name of ["expiry", "code"] as const) {
          if (
            parts.some((part) => part.part === name) &&
            (await fieldsBy(send, near, NAMED(name))).length !== 1
          )
            return [];
        }
      }
      const filled: CardPart["part"][] = [];
      try {
        for (const name of ORDER) {
          const part = parts.find((p) => p.part === name);
          const fields =
            name === "number"
              ? numbers
              : await fieldsBy(
                  send,
                  name === "holder"
                    ? worlds.filter((w) => w.isInPage || near.includes(w))
                    : near,
                  NAMED(name)
                );
          const [field] = fields;
          if (
            part !== undefined &&
            field !== undefined &&
            fields.length === 1
          ) {
            if (checkout) await checkout.beforeValue();
            if (await typeCardPart(send, field, part, true)) {
              filled.push(name);
            } else if (checkout || name === "number") {
              return [];
            }
          }
        }
      } catch (error) {
        // What the page already holds is said, so he goes on from there.
        if (checkout || filled.length === 0) {
          throw error;
        }
      }
      return filled;
    } finally {
      await Promise.all(
        focus.map((id) =>
          bare(
            "Emulation.setFocusEmulationEnabled",
            { enabled: false },
            id,
            2000
          ).catch((error: unknown) => {
            // Chrome discards the emulation with the session when a frame is replaced.
            if (
              !(
                error instanceof Error &&
                error.message ===
                  "Emulation.setFocusEmulationEnabled: Session with given id not found."
              )
            )
              throw error;
          })
        )
      );
    }
  });

/** Types his one part into the field he tapped; that part when the field then holds it. */
export const typeTapped = async (
  bare: Send,
  parts: CardPart[],
  mayGoOn: () => boolean
): Promise<CardPart["part"][]> =>
  await withWorlds(bare, mayGoOn, async (send, worlds) => {
    const [part, second] = parts;
    const [field, another] = await fieldsBy(send, worlds, FOCUSED);
    return part !== undefined &&
      second === undefined &&
      field !== undefined &&
      another === undefined &&
      (await typeCardPart(send, field, part))
      ? [part.part]
      : [];
  });

/** Fail closed if a page or frame cannot be inspected. */
export const hasCardField = async (send: Send, sessions?: string[]) => {
  if (sessions === undefined) {
    return await withWorlds(
      send,
      () => true,
      (call, worlds) => cardIn(call, worlds)
    );
  }
  const call = whileHere(send, () => true);
  const worlds = (
    await Promise.all(sessions.map((s) => worldsIn(call, s)))
  ).flat();
  return await cardIn(call, worlds);
};

// A navigation can retire Stripe's targets before Chrome reports their detachment.
export const checkoutHasCard = async (
  send: Send,
  origin: string,
  local: boolean
) =>
  await withWorlds(
    send,
    () => true,
    async (call, worlds) => {
      if (!worlds.some((w) => w.isInPage && w.origin === origin)) return true;
      return await cardIn(
        call,
        worlds.filter((w) => acceptsFrame(origin, w.origin, local))
      );
    }
  );

async function cardIn(call: Send, worlds: World[]) {
  if (!worlds.length) return true;
  const found = await Promise.all(
    worlds.map(
      async (w) =>
        Said.parse(
          await call(
            "Runtime.evaluate",
            {
              contextId: w.contextId,
              expression:
                '!!document.querySelector("input[autocomplete*=cc-]")',
              returnByValue: true,
            },
            w.sessionId
          )
        ).result.value
    )
  );
  return found.some((x) => x !== false);
}
