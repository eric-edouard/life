import { Hono } from "hono";

import {
  Approval,
  CheckoutChanged,
  payByHisWord,
} from "../acts/pay-by-his-word";
import { HEADERS, text } from "../connector/connector-http";
import { requireOwnerRoute, type Admitted } from "./auth";
import { jsonBodyLimit, readJsonBody } from "./owner-route-helpers";

/** Admit the paired phone and Mac link before reading any part. Never echo a parser or browser error. */
export const purchaseRoutes = () =>
  new Hono<Admitted>().post(
    "/purchase",
    requireOwnerRoute("phone", {
      macLink: true,
      macLinkMessage: "only over the link to your computer",
    }),
    jsonBodyLimit(),
    async (c) => {
      const parsed = Approval.safeParse(await readJsonBody(c));
      if (!parsed.success) return text("Not a purchase approval.", 400);
      try {
        return Response.json(await payByHisWord(parsed.data), {
          headers: HEADERS,
        });
      } catch (error) {
        return text(
          error instanceof CheckoutChanged
            ? "I couldn’t verify the same checkout. No card details were entered. Ask for a new review."
            : "Check this purchase in Life before trying again.",
          error instanceof CheckoutChanged ? 412 : 409
        );
      }
    }
  );
