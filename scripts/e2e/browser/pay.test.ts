import { test, spyOn, expect } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import * as work from "../../../apps/server/src/agent-service-reads/assignment-power";
import { setSettings } from "../../../apps/server/src/core/settings";
import {
  CheckoutChanged,
  payByHisWord,
} from "../../../apps/server/src/host/acts/pay-by-his-word";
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
state[name]=false;e.on("ready",()=>window.ready++);e.on("change",x=>{state[name]=x.complete;pay.disabled=!window.complete()});e.mount("#f"+i)}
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
  const cases = [
    "price",
    "covered",
    "hidden",
    "item",
    "second",
    "replaced",
    "failed",
    "disable",
    "change",
    "remove",
    "never",
    "slow",
    "paid",
  ];
  for (const scenario of mode === "durability" ? cases : [mode]) {
    test(`browser approval ${scenario}`, async () => {
      const real = mode !== "durability";
      const amount = 1590 - cases.indexOf(scenario) - 1;
      const total = `15,${amount % 100} €`;
      let entered = 0;
      let clicks = 0;
      let inserts = 0;
      let replaced = false;
      let browserId = "";
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req): Response {
          const path = new URL(req.url).pathname;
          if (path === "/click") clicks++;
          if (path === "/done")
            return new Response(
              `<header><input type=search><button>Recherche</button></header><div style="height:150vh"></div><h1>Merci !</h1><p>Votre commande a bien été enregistrée.</p><li>Crayon bleu 1 × ${total}</li><p>Total TTC ${total}</p><button>Retour</button>`,
              { headers: { "content-type": "text/html; charset=utf-8" } }
            );
          if (path === "/entry") entered++;
          const html =
            path === "/form"
              ? `<input autocomplete=cc-number oninput="fetch('/entry')"><input autocomplete=cc-exp><input autocomplete=cc-csc oninput="parent.postMessage('done','*')">`
              : `<!doctype html><meta charset=utf-8><title>Test</title><style>.row{display:flex;gap:12px}</style>
 <details><summary>Récapitulatif ${total}</summary><ul><li>Crayon bleu 1 × ${total}</li></ul><p>Total TTC ${total}</p></details>
 <ul style="max-height:90px;overflow:auto"><li id=item style="margin-top:240px"><a href="/product">Crayon</a><div>bleu</div><div>1 × ${total}</div><span>${total}</span></li>${scenario === "second" ? "<li style='margin-top:200px'>Papier 4,00 €</li>" : ""}</ul>
 ${["Articles", "Livraison", "Remise", "dont TVA", "Total TTC"].map((label, i) => `<div class=row><span>${label}</span><span>${[total, "2,00 €", "- 2,00 €", "2,65 €", total][i]}</span></div>`).join("")}
 <p>Livraison offerte dès 49 €</p>
 <fieldset style="min-height:140vh"><legend>Livraison</legend><label>Adresse<input></label><label>Ville<input></label></fieldset>
 <div id=f0></div><div id=f1></div><div id=f2></div>
 ${real ? payment : `<iframe src="http://127.0.0.1:${server.port}/form"></iframe><script>window.ready=1;window.complete=()=>true;onmessage=()=>setTimeout(()=>{${scenario === "slow" ? "setTimeout(()=>pay.disabled=false,1200)" : scenario === "disable" ? "pay.disabled=true" : scenario === "change" ? "pay.textContent='Payer 90 €'" : scenario === "remove" ? "pay.remove()" : scenario === "item" ? "item.querySelector('a').textContent='Papier'" : ""}},350)</script>`}
 <div style="height:170vh"></div>
 <div style="position:relative"><button id=pay ${real || scenario === "never" || scenario === "slow" ? "disabled" : ""} onclick="if(complete()){fetch('/click');setTimeout(()=>location.href='/done',${real ? 5000 : 100})}">Payer ${total}</button>${scenario === "covered" ? "<div style='position:absolute;inset:0;background:white'></div>" : ""}</div>`;
          return new Response(html, {
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        },
      });
      try {
        const b = await launchIsolatedBrowser({
          executablePath: exe,
          hasWindow: mode !== "headless" && mode !== "durability",
          localShop: true,
        });
        if (mode !== "headless" && mode !== "durability" && mode !== "tapped") {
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
                // Replace the real cross-origin frame after Chrome confirms the last value, before focus cleanup.
                if (
                  scenario === "replaced" &&
                  inserts === 3 &&
                  method === "Runtime.callFunctionOn" &&
                  String(params.functionDeclaration).includes("this.value")
                ) {
                  return b
                    .send(method, params, session, ms)
                    .then(async (result) => {
                      await page.evaluate(
                        "document.querySelector('iframe').replaceWith(document.createElement('iframe'))"
                      );
                      replaced = true;
                      await Bun.sleep(100);
                      return result;
                    });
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
        if (mode === "headless" || mode === "durability") {
          assert.equal(
            await page.evaluate(
              "outerWidth===520 && outerHeight===900 && innerWidth<=520 && innerHeight<=900 && document.body.scrollHeight>3*innerHeight"
            ),
            true
          );
        }
        if (mode === "tapped") {
          setSettings({ host: { screenOnPhone: true } });
          await runBrowserUse(
            { id, kind: "hand" },
            undefined,
            undefined,
            assignment
          );
          await Bun.sleep(1500);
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

        const row = /\[(\d+-\d+)\] listitem/u.exec(current.text)?.[1];
        assert.ok(row !== undefined);
        let text = current.text;
        for (let i = 0; i < 5; i++) {
          if (text.includes("button: Payer")) break;
          const from = /--from (\d+)$/u.exec(text)?.[1];
          if (from === undefined) break;
          const next = await runBrowserUse(
            { id, kind: "look", from: Number(from) },
            undefined,
            undefined,
            assignment
          );
          assert.ok("text" in next);
          text = next.text;
        }
        const button = /\[(\d+-\d+)\] button: Payer/u.exec(text)?.[1];
        assert.ok(button !== undefined);
        const deadline = new Date(Date.now() + 9 * 60_000).toISOString();
        const inspection = inspectPurchase(
          {
            kind: "purchase",
            browser: id,
            button,
            item: "Crayon",
            variant: "bleu",
            quantity: "1",
            row,
            total,
            amount,
            currency: "EUR",
          },
          assignment,
          deadline
        );
        if (scenario === "covered" || scenario === "second") {
          await assert.rejects(inspection, /verify the checkout/u);
          assert.equal(inserts + clicks, 0);
          return;
        }
        const need = await inspection;
        assert.equal(
          await page.evaluate(
            "item.getBoundingClientRect().bottom<0 && pay.getBoundingClientRect().top<innerHeight"
          ),
          true
        );
        const ask = (purchase: typeof need) =>
          submitOwnerRequest(
            "planner",
            {
              ask: "Buy one pencil",
              context: "Delivery included.",
              deadline,
              onSilence: null,
              question: "Buy one pencil?",
              title: "One pencil",
              needs: [purchase],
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
        const { id: ref } = await ask(need);
        const { cardVersion } = await readOpenRequestForOwner(ref);
        assert.ok(cardVersion);
        using power = spyOn(work, "readOpenAssignmentWork").mockResolvedValue({
          matter: undefined,
          power: "full",
        });
        const approve = () =>
          payByHisWord({ cardVersion, ref, parts: [...parts] });
        const look = () =>
          runBrowserUse({ id, kind: "look" }, undefined, undefined, assignment);
        if (scenario === "price") {
          const next = "20,00 €";
          await page.evaluate(
            `(()=>{const nodes=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);while(nodes.nextNode()){const node=nodes.currentNode;node.data=node.data.replaceAll("${total}","${next}")}})()`
          );
          await assert.rejects(approve(), CheckoutChanged);
          await assert.rejects(approve());
          assert.equal(inserts + clicks, 0);
          await look();
          const renewed = await inspectPurchase(
            { ...need, checkout: undefined, total: next, amount: 2000 },
            assignment,
            deadline
          );
          assert.equal(renewed.checkout?.earlierTotal, total);
          assert.equal(renewed.total, next);
          const fresh = await ask(renewed);
          const card = await readOpenRequestForOwner(fresh.id);
          assert.ok(card.cardVersion);
          assert.equal(inserts + clicks, 0);
          assert.deepEqual(
            await payByHisWord({
              cardVersion: card.cardVersion,
              ref: fresh.id,
              parts: [...parts],
            }),
            { outcome: "paid" }
          );
          assert.equal(clicks, 1);
          await assert.rejects(look());
        } else if (scenario === "hidden") {
          await page.evaluate("item.hidden=true");
          await assert.rejects(approve(), CheckoutChanged);
          assert.equal(inserts + clicks, 0);
        } else if (scenario === "failed") {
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
          const changed = [
            "disable",
            "change",
            "remove",
            "never",
            "item",
          ].includes(scenario);
          assert.deepEqual(await approve(), {
            outcome: changed ? "unknown" : "paid",
          });
          assert.equal(clicks, changed ? 0 : 1);
          if (!real) assert.equal(entered, 1);
          assert.equal(inserts, 3);
          assert.equal(replaced, scenario === "replaced");
          await assert.rejects(look());
        }
        expect(power).toHaveBeenCalled();
      } finally {
        await closeBrowserSessions();
        await server.stop(true);
      }
    }, 70000);
  }
}
