import { z } from "zod";

import { notDone } from "../../core/refused";
import type { Listen, Send } from "./browser-pipe";
import { attachToPage } from "./browser-pipe";

const PROCESSORS = new Set([
  "https://js.stripe.com",
  "https://hooks.stripe.com",
]);
export function sellerOf(address: string, local = false) {
  const url = new URL(address);
  if (
    url.username ||
    url.password ||
    PROCESSORS.has(url.origin) ||
    !(
      url.protocol === "https:" ||
      (local &&
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(url.hostname))
    )
  )
    throw notDone("This checkout needs a secure shop address.");
  return url.hostname.replace(/\.$/u, "");
}
export function acceptsFrame(shop: string, origin: string, local = false) {
  return (
    origin === shop ||
    PROCESSORS.has(origin) ||
    (local && /^http:\/\/127\.0\.0\.1:\d+$/u.test(origin))
  );
}
const Paused = z.object({
  frameId: z.string(),
  requestId: z.string(),
  request: z.object({ url: z.string() }),
});
/** Install before the first navigation. A refused document never becomes a checkout or confirmation. */
export async function guardShoppingPages(
  send: Send,
  listen: Listen,
  local = false,
  lockedOrigin?: string
) {
  const { frameId, sessionId } = await attachToPage(send);
  const pages = new Set([frameId]);
  let shop =
    lockedOrigin !== undefined && lockedOrigin !== ""
      ? new URL(lockedOrigin).origin
      : "";
  if (lockedOrigin !== undefined && lockedOrigin !== "") {
    sellerOf(lockedOrigin, local);
  }
  let his = false;
  let clicked: Promise<boolean> | undefined;
  let bank = false;
  listen("Page.frameNavigated", (raw, session) => {
    if (session !== sessionId || !clicked) return;
    const event = z
      .object({ frame: z.object({ id: z.string(), url: z.string() }) })
      .safeParse(raw);
    if (event.success && event.data.frame.id === frameId)
      bank = URL.parse(event.data.frame.url)?.origin !== shop;
  });
  let blocked = false;
  listen("Fetch.requestPaused", (raw, session) => {
    const event = Paused.safeParse(raw);
    if (!event.success) {
      blocked = true;
      return;
    }
    const { requestId, request } = event.data;
    const resume = async () => {
      const url = URL.parse(request.url);
      const top = pages.has(event.data.frameId);
      let allowed =
        url !== null &&
        (url.protocol === "https:" ||
          (local &&
            url.protocol === "http:" &&
            ["localhost", "127.0.0.1"].includes(url.hostname)));
      if (top && !his && allowed && url) {
        if (!shop) {
          try {
            sellerOf(url.href, local);
            shop = url.origin;
          } catch {
            allowed = false;
          }
        }
        if (url.origin !== shop) allowed = !!clicked && (await clicked);
      }
      if (!allowed) blocked = true;
      await (allowed
        ? send("Fetch.continueRequest", { requestId }, session)
        : send(
            "Fetch.failRequest",
            { requestId, errorReason: "BlockedByClient" },
            session
          ));
    };
    void resume().catch(() => {
      blocked = true;
    });
  });
  // Chrome can move a frame into a separate process. Pause each new target until it too guards its documents.
  const root = z
    .object({ sessionId: z.string() })
    .parse(await send("Target.attachToBrowserTarget", {})).sessionId;
  const popups = new Set<string>();
  const guarded = new Set([sessionId, root]);
  listen("Target.detachedFromTarget", (raw) => {
    const detached = z.object({ sessionId: z.string() }).safeParse(raw);
    if (detached.success) {
      guarded.delete(detached.data.sessionId);
      popups.delete(detached.data.sessionId);
    }
  });
  const attach = (type: string) => ({
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: true,
    filter: [{ type }],
  });
  const guard = async (id: string) => {
    guarded.add(id);
    await send(
      "Fetch.enable",
      { patterns: [{ resourceType: "Document" }] },
      id
    );
    await send("Target.setAutoAttach", attach("iframe"), id);
  };
  const attached = z.object({
    sessionId: z.string(),
    waitingForDebugger: z.boolean(),
    targetInfo: z.object({ targetId: z.string(), type: z.string() }),
  });
  listen("Target.attachedToTarget", (raw, parent) => {
    if (parent === undefined || !guarded.has(parent)) return;
    const event = attached.safeParse(raw);
    if (!event.success || !event.data.waitingForDebugger) return;
    const { sessionId: id, targetInfo } = event.data;
    if (targetInfo.type !== "iframe" && targetInfo.type !== "page") return;
    if (targetInfo.type === "page") {
      pages.add(targetInfo.targetId);
      if (clicked) popups.add(id);
    }
    void guard(id)
      .then(() => send("Runtime.runIfWaitingForDebugger", {}, id))
      .catch(() => {
        blocked = true;
      });
  });
  await guard(sessionId);
  await send("Target.setAutoAttach", attach("page"), root);
  return {
    frameId,
    sessionId,
    local,
    isBlocked: () => blocked,
    sessions: () => [...guarded].filter((id) => id !== root),
    afterClick: (result: Promise<unknown>) => {
      clicked = result.then(
        (value) => value === true,
        () => false
      );
    },
    atBank: () => bank || popups.size > 0,
    hand: () => {
      his = true;
    },
  };
}
export type ShoppingPages = Awaited<ReturnType<typeof guardShoppingPages>>;
