import { Hono } from "hono";

import { HEADERS, liftIdleLimit, text } from "../connector/connector-http";
import { directOverMacLink } from "../connector/mac-link";
import {
  createComputerScreen,
  ScreenBatch,
  ScreenClipboardWrite,
} from "../remote-control/computer-screen";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";
import { jsonBodyLimit, jsonPost } from "./owner-route-helpers";

// His computer on his phone (his "full on, full permission" of 22 Dec 2026): `GET /computer-screen` streams it and
// `POST /computer-screen/input` carries his hands; `GET /computer-screen/still` is one small picture for Settings >
// Computer. All of them his phone's app only (the `phone` claim) and over the Mac link only:
// his phone's own token through the tunnel is refused. Never a connector tool, never an agent.

const BAD_REQUEST = 400;
const CONFLICT = 409;
const TOO_LARGE = 413;
const INPUT_BYTES = 64 * 1024;
/** Allows JSON escaping overhead around a 64 KB UTF-8 clipboard string; exact 64 KB UTF-8 cap is enforced after parse. */
const CLIPBOARD_BODY_BYTES = 128 * 1024;

/** `GET /computer-screen`, `GET /computer-screen/still`, `POST /computer-screen/input`, and `/computer-screen/clipboard`. */
export const computerScreenRoutes = (
  screen = createComputerScreen()
): Hono<Admitted> => {
  const phoneOnly = requireOwnerRoute("phone", { macLink: true });
  return new Hono<Admitted>()
    .get("/computer-screen", phoneOnly, (c) => {
      // A still screen says little: the view has its own end, never the port's idle limit.
      liftIdleLimit(c);
      const { clientId, expiresAt } = c.get("auth");
      const view = screen.open({
        clientId,
        expiresAt,
        isDirect: directOverMacLink(c.env, c.req.raw),
      });
      // The phone gone: Bun says so here even when nothing is being written.
      c.req.raw.signal.addEventListener("abort", () => view.close("closed"), {
        once: true,
      });
      return new Response(view.body, {
        headers: {
          ...HEADERS,
          "content-type": "application/octet-stream",
          "x-life-view": view.id,
        },
      });
    })
    .get("/computer-screen/still", phoneOnly, async (c) => {
      const { clientId, expiresAt } = c.get("auth");
      const still = await screen.still({ clientId, expiresAt });
      return typeof still === "string"
        ? text(still, CONFLICT)
        : new Response(still, {
            headers: { ...HEADERS, "content-type": "image/jpeg" },
          });
    })
    .post(
      "/computer-screen/input",
      phoneOnly,
      jsonBodyLimit(INPUT_BYTES),
      jsonPost(ScreenBatch, "not an input batch", (batch, c) => {
        const taken = screen.take(c.get("auth").clientId, batch);
        return taken === "taken" || taken === "repeated"
          ? { taken }
          : text(taken, CONFLICT);
      })
    )
    .get("/computer-screen/clipboard", phoneOnly, async (c) => {
      const view = c.req.query("view");
      if (view === undefined || view.length === 0 || view.length > 64) {
        return text("missing view", BAD_REQUEST);
      }
      const { clientId, expiresAt } = c.get("auth");
      const result = await screen.readClipboard({ clientId, expiresAt }, view);
      return typeof result === "string"
        ? text(result, CONFLICT)
        : Response.json(result, { headers: HEADERS });
    })
    .post(
      "/computer-screen/clipboard",
      phoneOnly,
      jsonBodyLimit(CLIPBOARD_BODY_BYTES, "too-large"),
      jsonPost(ScreenClipboardWrite, "not a clipboard write", async (b, c) => {
        const { clientId, expiresAt } = c.get("auth");
        const outcome = await screen.writeClipboard(
          { clientId, expiresAt },
          b.view,
          b.text
        );
        if (outcome === "ok") {
          return { ok: true };
        }
        if (outcome === "empty") {
          return text("empty", BAD_REQUEST);
        }
        if (outcome === "too-large") {
          return text("too-large", TOO_LARGE);
        }
        return text(outcome, CONFLICT);
      })
    );
};
