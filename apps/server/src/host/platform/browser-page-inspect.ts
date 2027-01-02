import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { Send } from "./browser-pipe";

// Isolated-world and OOPIF iframe inspection scripts & CDP evaluation for handed-over browser pages.

const INSPECT_MS = 800;

const Attached = z.object({ sessionId: z.string() });
const Targets = z.object({
  targetInfos: z.array(z.object({ targetId: z.string(), type: z.string() })),
});

interface FrameNode {
  childFrames?: FrameNode[];
  frame: { id: string };
}

const FrameNodeSchema: z.ZodType<FrameNode> = z.lazy(() =>
  z.object({
    childFrames: z.array(FrameNodeSchema).optional(),
    frame: z.object({ id: z.string() }),
  })
);
const FrameTree = z.object({ frameTree: FrameNodeSchema });
const MadeWorld = z.object({ executionContextId: z.number() });
const EvalResult = z.object({
  result: z.object({ value: z.unknown().optional() }),
});

const RectSchema = z.object({
  height: z.number().finite(),
  width: z.number().finite(),
  x: z.number().finite(),
  y: z.number().finite(),
});
const FocusedFieldSchema = z.object({
  inputType: z.enum([
    "email",
    "number",
    "oneTimeCode",
    "password",
    "tel",
    "text",
  ]),
  rect: RectSchema,
});
const SelectSchema = z.object({
  label: z.string(),
  options: z.array(
    z.object({
      index: z.number().int().min(0),
      isDisabled: z.boolean(),
      isSelected: z.boolean(),
      label: z.string(),
    })
  ),
  rect: RectSchema,
});

export const InspectPayload = z.object({
  focusedField: FocusedFieldSchema.optional(),
  select: SelectSchema.optional(),
});

const flattenFrames = (node: FrameNode): string[] => [
  node.frame.id,
  ...(node.childFrames ?? []).flatMap(flattenFrames),
];

/** Runs `task` with a bounded timeout so an unresponsive third-party iframe never stalls a poll. */
const withInspectTimeout = async <T>(
  task: Promise<T>
): Promise<T | undefined> => {
  const ac = new AbortController();
  try {
    return await Promise.race([
      task.catch((error: unknown): undefined => {
        log("run.error", {
          ...errorOf(error),
          step: "browser-page-view.inspect",
        });
        return undefined;
      }),
      delay(INSPECT_MS, undefined, { signal: ac.signal }).then(
        (): undefined => undefined
      ),
    ]);
  } finally {
    ac.abort();
  }
};

/** Evaluates `expression` in isolated worlds of the active tab's frames and OOPIF iframes, returning first truthy value. */
export const evaluateAcrossTargets = async (
  send: Send,
  topSession: string,
  expression: string
): Promise<unknown> => {
  const trySession = async (sessionId: string): Promise<unknown> => {
    const tree = FrameTree.safeParse(
      await withInspectTimeout(send("Page.getFrameTree", {}, sessionId))
    );
    const frameIds = tree.success ? flattenFrames(tree.data.frameTree) : [];
    for (const frameId of frameIds) {
      const world = MadeWorld.safeParse(
        await withInspectTimeout(
          send(
            "Page.createIsolatedWorld",
            { frameId, worldName: "life-browser-turn" },
            sessionId
          )
        )
      );
      if (!world.success) {
        continue;
      }
      const res = EvalResult.safeParse(
        await withInspectTimeout(
          send(
            "Runtime.evaluate",
            {
              contextId: world.data.executionContextId,
              expression,
              returnByValue: true,
            },
            sessionId
          )
        )
      );
      if (
        res.success &&
        res.data.result.value !== null &&
        res.data.result.value !== undefined
      ) {
        return res.data.result.value;
      }
    }
    return undefined;
  };

  const fromTop = await trySession(topSession);
  if (fromTop !== undefined) {
    return fromTop;
  }

  // Also check OOPIF iframe targets (e.g. Stripe / 3DS iframes).
  const targets = Targets.safeParse(
    await withInspectTimeout(send("Target.getTargets", { filter: [{}] }))
  );
  if (!targets.success) {
    return undefined;
  }
  for (const target of targets.data.targetInfos) {
    if (target.type !== "iframe") {
      continue;
    }
    const attached = Attached.safeParse(
      await withInspectTimeout(
        send("Target.attachToTarget", {
          flatten: true,
          targetId: target.targetId,
        })
      )
    );
    if (!attached.success) {
      continue;
    }
    try {
      const hit = await trySession(attached.data.sessionId);
      if (hit !== undefined) {
        return hit;
      }
    } finally {
      await send("Target.detachFromTarget", {
        sessionId: attached.data.sessionId,
      }).catch((error: unknown): void => {
        log("run.error", {
          ...errorOf(error),
          step: "browser-page-view.detach-oopif",
        });
      });
    }
  }
  return undefined;
};

/** Inspects the currently focused `<select>` or text input in a frame (piercing shadow DOM). */
export const INSPECT_FOCUSED_SCRIPT = `(() => {
  if (!document.hasFocus()) return null;
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const rect = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  if (el instanceof HTMLSelectElement && !el.disabled) {
    const labelText = el.labels?.[0]?.textContent?.trim()
      || el.getAttribute("aria-label")?.trim()
      || el.getAttribute("name")?.trim()
      || "Choose an option";
    const options = Array.from(el.options).map((o, index) => ({
      index,
      isDisabled: o.disabled,
      isSelected: o.selected,
      label: (o.textContent ?? "").trim(),
    }));
    return { select: { label: labelText.slice(0, 120), options, rect } };
  }
  if (el instanceof HTMLTextAreaElement && !el.disabled && !el.readOnly) {
    return { focusedField: { inputType: "text", rect } };
  }
  if (el instanceof HTMLInputElement && !el.disabled && !el.readOnly) {
    const nonText = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);
    if (nonText.has(el.type)) return null;
    const ac = (el.getAttribute("autocomplete") ?? "").toLowerCase();
    const im = (el.getAttribute("inputmode") ?? "").toLowerCase();
    let inputType = "text";
    if (ac.includes("one-time-code")) inputType = "oneTimeCode";
    else if (el.type === "password") inputType = "password";
    else if (el.type === "email") inputType = "email";
    else if (el.type === "tel") inputType = "tel";
    else if (el.type === "number" || im === "numeric" || im === "decimal") inputType = "number";
    return { focusedField: { inputType, rect } };
  }
  return null;
})()`;

/** Mutates the focused `<select>` element to `index` if enabled, dispatching `input` and `change`. */
export const selectOptionScript = (index: number): string => `(() => {
  if (!document.hasFocus()) return null;
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (!(el instanceof HTMLSelectElement) || el.disabled) return null;
  const opt = el.options[${index}];
  if (!opt || opt.disabled) return "disabled";
  el.selectedIndex = ${index};
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return "selected";
})()`;
