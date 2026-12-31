import { test, spyOn, expect } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import * as work from "../../../apps/server/src/agent-service-reads/assignment-power";
import { setSettings } from "../../../apps/server/src/core/settings";
import { payByHisWord } from "../../../apps/server/src/host/acts/pay-by-his-word";
import { readOpenRequestForOwner } from "../../../apps/server/src/host/open-requests/open-requests";
import { launchIsolatedBrowser } from "../../../apps/server/src/host/platform/browser-broker";
import {
  inspectPurchase,
  runBrowserUse,
  closeBrowserSessions,
  fillCard,
} from "../../../apps/server/src/host/platform/browser-sessions";
import { submitOwnerRequest } from "../../../apps/server/src/memory/needs-owner/submit-owner-request";
import * as attempts from "../../../apps/server/src/memory/owner-requests/purchase-attempts";
import { OWNER_REQUESTS } from "../../../apps/server/src/memory/owner-requests/submitted-request-events";
import { proveCheckout } from "./checkout-proof";

// Explicit only. Stripe's public sample key, test number, no intent, token, subscription or charge.
const mode = process.env.LIFE_CHECKOUT_MODE;
const exe = process.env.LIFE_CHECKOUT_BROWSER;
const parts = [
  { part: "number", value: "4242424242424242" },
  { part: "expiry", value: "08/39" },
  { part: "code", value: "123" },
] as const;
const assignment = "asg_test";
const payment = `<script src="https://js.stripe.com/v3/"></script><script>
const stripe=Stripe("pk_test_TYooMQauvdEDq54NiTphI7jx",{locale:"fr"});
const els=stripe.elements({mode:"payment",amount:1590,currency:"eur"});
const fields={};window.focusPart=i=>Object.values(fields)[i].focus();
const state={};window.ready=0;
for(const [i,name] of (${JSON.stringify(mode === "tapped" ? ["cardNumber", "cardExpiry", "cardCvc"] : mode === "single" ? ["card"] : ["payment"])}).entries()){
const e=fields[name]=els.create(name,name==="card"?{hidePostalCode:true}:{});
state[name]=false;e.on("ready",()=>window.ready++);e.on("change",x=>state[name]=x.complete);e.mount("#f"+i)}
window.complete=()=>Object.values(state).every(Boolean);
</script>`;
if (exe !== undefined && mode === "synthetic")
  test("checkout guards and bank navigation", async () => {
    try {
      expect(await proveCheckout(exe)).toBeUndefined();
    } finally {
      await closeBrowserSessions();
    }
  }, 180000);
if (
  exe !== undefined &&
  mode !== undefined &&
  ["stripe", "headless", "single", "tapped", "durability"].includes(mode)
) {
  for (const scenario of mode === "durability"
    ? ["failed", "disable", "change", "remove", "paid"]
    : [mode]) {
    test(`browser approval ${scenario}`, async () => {
      const real = mode !== "durability";
      const amount =
        1590 +
        ["failed", "disable", "change", "remove", "paid"].indexOf(scenario) +
        1;
      const total = `15,${amount % 100} €`;
      let entered = 0;
      let clicks = 0;
      let inserts = 0;
      let browserId = "";
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req): Response {
          const path = new URL(req.url).pathname;
          if (path === "/click") clicks++;
          if (path === "/entry") entered++;
          const html =
            path === "/form"
              ? `<input autocomplete=cc-number oninput="fetch('/entry')"><input autocomplete=cc-exp><input autocomplete=cc-csc oninput="parent.postMessage('done','*')">`
              : `<!doctype html><meta charset=utf-8><title>Test</title><div><div>Crayon bleu x1</div><div>Livraison 3,00 €</div></div><p>Total ${total}</p><p>Livraison offerte dès 49 €</p>
 <button id=pay onclick="if(complete()){fetch('/click');document.body.innerHTML='<h1>Commande confirmée</h1><p>Order #0839</p>'}">Payer ${total}</button>
 <div id=f0></div><div id=f1></div><div id=f2></div>
 ${real ? payment : `<iframe src="http://127.0.0.1:${server.port}/form"></iframe><script>window.ready=1;window.complete=()=>true;onmessage=()=>setTimeout(()=>{${scenario === "disable" ? "pay.disabled=true" : scenario === "change" ? "pay.textContent='Payer 90 €'" : scenario === "remove" ? "pay.remove()" : ""}},350)</script>`}`;
          return new Response(html, {
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        },
      });
      try {
        const b = await launchIsolatedBrowser({
          executablePath: exe,
          hasWindow: mode !== "headless",
          localShop: true,
        });
        if (mode !== "headless" && mode !== "tapped") {
          assert.ok(b.shopping);
          assert.partialDeepStrictEqual(
            await b.send("Browser.getWindowForTarget", {
              targetId: b.shopping.frameId,
            }),
            { bounds: { windowState: "minimized" } }
          );
        }
        const page = (await b.browser.context.pages())[0];
        assert.ok(page);
        const start = await runBrowserUse(
          {
            kind: "start",
            isShopping: true,
            url: server.url.href.replace("127.0.0.1", "localhost"),
          },
          () =>
            Promise.resolve({
              ...b,
              send: (method, params, session, ms) => {
                if (
                  mode !== "tapped" &&
                  method === "Runtime.callFunctionOn" &&
                  String(params.functionDeclaration).includes("execCommand")
                ) {
                  inserts++;
                  assert.ok(browserId.length > 0);
                  assert.ok(
                    readFileSync(OWNER_REQUESTS, "utf8")
                      .split("\n")
                      .some(
                        (line) =>
                          line.includes(browserId) &&
                          line.includes('"lastFour":"4242"')
                      )
                  );
                }
                return b.send(method, params, session, ms);
              },
            }),
          undefined,
          assignment
        );
        assert.ok("text" in start);
        const id = /session: (\S+)/u.exec(start.text)?.[1];
        assert.ok(id !== undefined);
        browserId = id;
        for (
          let i = 0;
          i < 80 &&
          (await page.evaluate("window.ready")) !== (mode === "tapped" ? 3 : 1);
          i++
        )
          await Bun.sleep(250);
        await Bun.sleep(1500);
        if (mode === "tapped") {
          setSettings({ host: { screenOnPhone: true } });
          await runBrowserUse(
            { id, kind: "hand" },
            undefined,
            undefined,
            assignment
          );
          for (const [i, part] of parts.entries()) {
            await page.evaluate(`void focusPart(${i})`);
            await Bun.sleep(400);
            assert.deepEqual(await fillCard([part], true, () => true), [
              part.part,
            ]);
          }
          assert.equal(await page.evaluate("complete()"), true);
          return;
        }
        const current = await runBrowserUse(
          { id, kind: "look" },
          undefined,
          undefined,
          assignment
        );
        assert.ok("text" in current);
        const button = /\[(\d+-\d+)\] button: Payer/u.exec(current.text)?.[1];
        assert.ok(button !== undefined);
        const deadline = new Date(Date.now() + 300000).toISOString();
        const need = await inspectPurchase(
          {
            kind: "purchase",
            browser: id,
            button,
            item: "Crayon",
            variant: "bleu",
            quantity: "x1",
            orderLine: "Crayon bleu x1",
            total,
            amount,
            currency: "EUR",
          },
          assignment,
          deadline
        );
        const { id: ref } = await submitOwnerRequest(
          "planner",
          {
            ask: "Buy one pencil",
            context: "Delivery included.",
            deadline,
            onSilence: null,
            question: "Buy one pencil?",
            title: "One pencil",
            needs: [need],
            options: [
              { id: "pay", label: "Pay", pays: true },
              { id: "no", label: "No" },
            ],
          },
          undefined,
          undefined,
          {
            assignment,
            purchaseWorker: true,
            claim: (_s, _m, _r, _merge, write) => write({ assignment }),
          }
        );
        const { cardVersion } = await readOpenRequestForOwner(ref);
        assert.ok(cardVersion);
        using power = spyOn(work, "readOpenAssignmentWork").mockResolvedValue({
          matter: undefined,
          power: "full",
        });
        const approve = () =>
          payByHisWord({ cardVersion, ref, parts: [...parts] });
        if (scenario === "failed") {
          using flush = spyOn(attempts, "flushPurchase").mockImplementationOnce(
            () => {
              throw new Error("failed");
            }
          );
          await assert.rejects(approve());
          assert.equal(flush.mock.calls.length, 1);
          assert.equal(entered, 0);
          assert.equal(inserts, 0);
        } else {
          const changed = ["disable", "change", "remove"].includes(scenario);
          assert.deepEqual(await approve(), {
            outcome: changed ? "unknown" : "paid",
          });
          assert.equal(clicks, changed ? 0 : 1);
          if (!real) assert.equal(entered, 1);
          assert.equal(inserts, 3);
        }
        expect(power).toHaveBeenCalled();
      } finally {
        await closeBrowserSessions();
        await server.stop(true);
      }
    }, 70000);
  }
}
