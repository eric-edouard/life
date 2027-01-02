import { z } from "zod";

import { notDone } from "../../core/refused";
import { Purchase } from "../../memory/asks/needs";
import { LOCAL_PORT } from "../connector/connector-http";
import { localKey } from "../connector/local-key";

export const CheckoutRequest = z.strictObject({
  assignment: z.string().min(1),
  deadline: z.iso.datetime({ offset: true }),
  need: Purchase.omit({ checkout: true }),
});
export async function callCheckout(input: z.infer<typeof CheckoutRequest>) {
  const response = await fetch(
    `http://127.0.0.1:${LOCAL_PORT}/browser/checkout`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${localKey()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(20000),
    }
  );
  if (!response.ok)
    throw notDone(
      "Life couldn't verify this checkout. Hand the shopping browser to the owner."
    );
  return Purchase.parse(await response.json());
}
