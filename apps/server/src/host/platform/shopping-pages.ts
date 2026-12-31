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
  local = false
) {
  const { frameId, sessionId } = await attachToPage(send);
  const pages = new Set([frameId]);
  let shop = "";
  let his = false;
  let blocked = false;
  listen("Fetch.requestPaused", (raw, session) => {
    const event = Paused.safeParse(raw);
    if (!event.success) {
      blocked = true;
      return;
    }
    const { requestId, request } = event.data;
    let allowed = false;
    try {
      const url = new URL(request.url);
      if (his)
        allowed =
          url.protocol === "https:" ||
          (local && ["localhost", "127.0.0.1"].includes(url.hostname));
      else if (pages.has(event.data.frameId)) {
        sellerOf(url.href, local);
        shop ||= url.origin;
        allowed = shop === url.origin;
      } else allowed = acceptsFrame(shop, url.origin, local);
    } catch {
      allowed = false;
    }
    if (!allowed) blocked = true;
    const action = allowed
      ? send("Fetch.continueRequest", { requestId }, session)
      : send(
          "Fetch.failRequest",
          { requestId, errorReason: "BlockedByClient" },
          session
        );
    action.catch(() => {
      blocked = true;
    });
  });
  // Chrome can move a frame into a separate process. Pause each new target until it too guards its documents.
  const root = z
    .object({ sessionId: z.string() })
    .parse(await send("Target.attachToBrowserTarget", {})).sessionId;
  const guarded = new Set([sessionId, root]);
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
    if (targetInfo.type === "page") pages.add(targetInfo.targetId);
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
    hand: () => {
      his = true;
    },
  };
}
export type ShoppingPages = Awaited<ReturnType<typeof guardShoppingPages>>;
