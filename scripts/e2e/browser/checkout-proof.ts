import assert from "node:assert/strict";

import { launchIsolatedBrowser } from "../../../apps/server/src/host/platform/browser-broker";
import {
  inspectPurchase,
  runBrowserUse,
  withPaymentBrowser,
} from "../../../apps/server/src/host/platform/browser-sessions";
import { typeCard } from "../../../apps/server/src/host/platform/card-field";
import {
  inShop,
  checkCheckout,
  readCheckout,
  readReceipt,
} from "../../../apps/server/src/host/platform/checkout";

export async function proveCheckout(
  executablePath: string,
  inFront?: () => boolean
) {
  const assignment = "asg_shop";
  const parts = [
    { part: "number", value: "4242424242424242" },
    { part: "expiry", value: "09/39" },
    { part: "code", value: "731" },
  ] as const;
  for (const outcome of [
    "paid",
    "english",
    "declined",
    "retained",
    "bankCheck",
    "unknown",
    "changed",
    "bankPage",
    "otherShop",
    "unfillable",
    "moved",
    "charged",
  ]) {
    const confirmation =
      outcome === "english"
        ? "<header><input type=search><button>Search</button></header><h1>Your order is confirmed.</h1><p>Order total EUR 12.30</p>"
        : outcome === "paid"
          ? "<h1>Commande confirmée</h1><p>Order #0939</p>"
          : outcome === "bankCheck"
            ? "<iframe src=http://127.0.0.1:PORT/bank></iframe>"
            : "<h1>Card refused</h1><p>Approve payment in your bank app</p><p>Order confirmed</p>";
    let forbidden = 0;
    let opened = 0;
    let clicks = 0;
    let charges = 0;
    const shop = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req): Response {
        const path = new URL(req.url).pathname;
        if (path === "/product") opened++;
        if (path === "/catalog")
          return new Response(
            '<input autofocus><a href="/product">Pencil EUR 12.30</a><button>Buy EUR 12.30</button>',
            { headers: { "content-type": "text/html" } }
          );
        if (path === "/forbidden") forbidden++;
        if (path === "/bank")
          return new Response("<h1>Order confirmed</h1>", {
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        if (path === "/click") clicks++;
        const action =
          outcome === "declined"
            ? `document.body.insertAdjacentHTML('beforeend','<p>Payment declined</p>')`
            : outcome === "retained"
              ? `document.querySelector('button').remove();document.body.insertAdjacentHTML('beforeend','<h1>Thank you for your order</h1>')`
              : outcome === "bankPage"
                ? `location.href='http://127.0.0.1:${shop.port}/bank'`
                : `document.body.innerHTML='${confirmation.replace("PORT", String(shop.port))}'`;
        if (path === "/charged") charges++;
        const frame = path === "/form";
        const html = frame
          ? `<input ${outcome === "moved" ? "onfocus='this.nextElementSibling.focus()'" : ""} ${outcome === "charged" ? "oninput=\"fetch('/charged');parent.postMessage('charged','*')\"" : ""} autocomplete="${outcome === "unfillable" ? "off" : "cc-number"}"><input autocomplete="cc-exp"><input autocomplete="cc-csc">`
          : `<script>onmessage=()=>document.querySelector("span").textContent="EUR 17.30"</script><ul><li><strong>Pencil Blue Qty 1</strong></li></ul><p>${outcome === "english" ? "Order total" : "Total"} <span>EUR 12.30</span></p><iframe style="border:0" src="http://127.0.0.1:${shop.port}/form"></iframe><button onclick="fetch('/click',{keepalive:true});${action}">Pay${outcome === "english" ? "" : " EUR 12.30"}</button>`;
        return new Response(html, {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    try {
      if (outcome === "paid") {
        const page = await runBrowserUse(
          {
            kind: "start",
            isShopping: true,
            url: new URL("catalog", shop.url).href.replace(
              "127.0.0.1",
              "localhost"
            ),
          },
          (opts) =>
            launchIsolatedBrowser({ ...opts, executablePath, localShop: true }),
          undefined,
          assignment
        );
        assert.ok("text" in page);
        const id = /session: (\S+)/u.exec(page.text)?.[1];
        const ref = /\[(\d+-\d+)\] link: Pencil/u.exec(page.text)?.[1];
        const buy = /\[(\d+-\d+)\] button: Buy/u.exec(page.text)?.[1];
        const box = /\[(\d+-\d+)\] textbox/u.exec(page.text)?.[1];
        assert.ok(box !== undefined);
        assert.ok(id !== undefined && ref !== undefined && buy !== undefined);
        await runBrowserUse(
          { kind: "type", id, ref: box, text: "pencil" },
          undefined,
          undefined,
          assignment
        );
        await runBrowserUse(
          { kind: "press", id, key: "Enter" },
          undefined,
          undefined,
          assignment
        );
        await assert.rejects(
          runBrowserUse(
            { kind: "click", id, ref: buy },
            undefined,
            undefined,
            assignment
          )
        );
        await runBrowserUse(
          { kind: "click", id, ref },
          undefined,
          undefined,
          assignment
        );
        assert.equal(opened, 1);
        await runBrowserUse(
          { kind: "close", id },
          undefined,
          undefined,
          assignment
        );
      }
      const start = await runBrowserUse(
        {
          kind: "start",
          url: shop.url.href.replace("127.0.0.1", "localhost"),
          isShopping: true,
        },
        (opts) =>
          launchIsolatedBrowser({ ...opts, executablePath, localShop: true }),
        undefined,
        assignment
      );
      assert.ok("text" in start);
      const id = /session: (\S+)/u.exec(start.text)?.[1];
      const row = /\[(\d+-\d+)\] listitem/u.exec(start.text)?.[1];
      assert.ok(row !== undefined);
      const button = /\[(\d+-\d+)\] button: Pay/u.exec(start.text)?.[1];
      assert.ok(id !== undefined && button !== undefined);
      const ask = {
        kind: "purchase" as const,
        item: "Pencil",
        variant: "Blue",
        quantity: "Qty 1",
        row,
        total: "EUR 12.30",
        currency: "EUR",
        amount: 1230,
        button,
        browser: id,
      };
      const deadline = new Date(Date.now() + 60000).toISOString();
      await assert.rejects(inspectPurchase(ask, "unrelated", deadline));
      await assert.rejects(
        inspectPurchase(
          ask,
          assignment,
          new Date(Date.now() + 3600000).toISOString()
        )
      );
      await assert.rejects(
        inspectPurchase(ask, assignment, new Date(0).toISOString())
      );
      await assert.rejects(
        inspectPurchase({ ...ask, item: "Paper" }, assignment, deadline)
      );
      const need = await inspectPurchase(ask, assignment, deadline);
      const workerUse = (kind: "look" | "click" | "press") =>
        runBrowserUse(
          kind === "click"
            ? { id, kind, ref: button }
            : kind === "press"
              ? { id, kind, key: "Enter" }
              : { id, kind },
          undefined,
          undefined,
          assignment
        );
      await assert.rejects(workerUse("click"));
      await assert.rejects(workerUse("press"));
      await withPaymentBrowser(id, assignment, async (b, _hand, alive) => {
        await assert.rejects(workerUse("look"));
        await assert.rejects(workerUse("click"));
        await assert.rejects(workerUse("press"));
        await checkCheckout(b, need);
        if (outcome === "otherShop") {
          await inShop(
            b,
            `setTimeout(()=>location.href="http://127.0.0.1:${shop.port}/forbidden",0);true`
          );
          const end = Date.now() + 3000;
          while (!b.shopping.isBlocked() && Date.now() < end)
            await Bun.sleep(25);
          assert.equal(b.shopping.isBlocked(), true);
          await assert.rejects(checkCheckout(b, need, true));
          assert.equal(forbidden, 0);
          return;
        }
        if (outcome === "changed") {
          assert.ok(need.checkout);
          await inShop(
            b,
            'document.body.insertAdjacentHTML("beforeend","<div id=conflict style=display:flex><span>Total TTC</span><span>EUR 90.00</span></div>");true'
          );
          await assert.rejects(
            readCheckout(b, ask, need.checkout.path, need.checkout.rowPath)
          );
          await inShop(b, 'document.querySelector("#conflict").remove();true');
          for (const html of ["Paper EUR 12.30", "Pencil Blue Qty 1"]) {
            await inShop(
              b,
              `document.querySelector("ul").insertAdjacentHTML("beforeend","<li id=extra>${html}</li>");true`
            );
            await assert.rejects(
              readCheckout(b, ask, need.checkout.path, need.checkout.rowPath)
            );
            await inShop(b, 'document.querySelector("#extra").remove();true');
          }
          await inShop(
            b,
            'document.querySelector("button").textContent="Pay EUR 90.00";true'
          );
          await assert.rejects(
            readCheckout(b, ask, need.checkout.path, need.checkout.rowPath)
          );
          await inShop(
            b,
            'document.querySelector("button").textContent="Pay EUR 12.30";true'
          );
          const outsider = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch: () =>
              new Response('<input autocomplete="cc-number">', {
                headers: { "content-type": "text/html" },
              }),
          });
          try {
            await inShop(
              b,
              `document.querySelector("iframe").src="http://localhost:${outsider.port}/";true`
            );
            await Bun.sleep(500);
            assert.equal(b.shopping.isBlocked(), false);
            assert.deepEqual(
              await typeCard(b.send, [...parts], alive, {
                origin: new URL(need.checkout.address).origin,
                local: true,
                beforeValue: () => Promise.reject(new Error("Wrong origin")),
              }),
              []
            );
            await inShop(
              b,
              `document.querySelector("iframe").src="http://127.0.0.1:${shop.port}/form";true`
            );
            await Bun.sleep(500);
          } finally {
            await outsider.stop(true);
          }
          for (const style of [
            "opacity:0",
            "opacity:0.5",
            "position:absolute;left:-9999px",
            "visibility:hidden",
            "covered",
          ]) {
            await inShop(
              b,
              style === "covered"
                ? 'document.querySelector("iframe").style.cssText="";document.body.insertAdjacentHTML("beforeend","<div id=cover style=position:fixed;inset:0;background:white></div>");true'
                : `document.querySelector("iframe").style.cssText="${style}";true`
            );
            await Bun.sleep(300);
            assert.deepEqual(
              await typeCard(b.send, [...parts], alive, {
                origin: new URL(need.checkout.address).origin,
                local: true,
                beforeValue: () => Promise.reject(new Error("Hidden field")),
              }),
              []
            );
          }
          await inShop(
            b,
            'document.querySelector("#cover").remove();document.querySelector("iframe").style.cssText="border:0";true'
          );
          for (const [change, restore] of [
            [
              "document.body.insertAdjacentHTML('beforeend','<p id=second>Order total EUR 90.00</p>')",
              "document.querySelector('#second').remove()",
            ],
            [
              "document.querySelector('ul').insertAdjacentHTML('beforeend','<li id=second>Paper EUR 12.30</li>')",
              "document.querySelector('#second').remove()",
            ],
            [
              "document.querySelector('ul').insertAdjacentHTML('beforeend','<li id=second>Pencil Blue Qty 1</li>')",
              "document.querySelector('#second').remove()",
            ],
            [
              "document.querySelector('button').hidden=true",
              "document.querySelector('button').hidden=false",
            ],
            [
              "document.querySelector('button').disabled=true",
              "document.querySelector('button').disabled=false",
            ],
            [
              "document.querySelector('button').textContent='Pay EUR 12.31'",
              "document.querySelector('button').textContent='Pay EUR 12.30'",
            ],
            [
              "document.querySelector('li').textContent='Paper Blue Qty 1'",
              "document.querySelector('li').textContent='Pencil Blue Qty 1'",
            ],
            [
              "history.replaceState(null,'','/change')",
              "history.replaceState(null,'','/')",
            ],
            [
              "document.querySelector('span').textContent='EUR 12.31'",
              "document.querySelector('span').textContent='EUR 12.30'",
            ],
          ] as const) {
            await inShop(b, `${change};true`);
            await assert.rejects(checkCheckout(b, need, true));
            await inShop(b, `${restore};true`);
          }
          await inShop(
            b,
            'const btn=document.querySelector("button");btn.replaceWith(btn.cloneNode(true));true'
          );
          await assert.rejects(checkCheckout(b, need, true));
          return;
        }
        const filling = typeCard(b.send, [...parts], alive, {
          origin: shop.url.origin.replace("127.0.0.1", "localhost"),
          local: true,
          beforeValue: () => checkCheckout(b, need),
        });
        if (outcome === "charged") {
          await assert.rejects(filling);
          assert.equal(charges, 1);
          return;
        }
        const filled = await filling;
        if (outcome === "moved" || outcome === "unfillable") {
          assert.deepEqual(filled, []);
          return;
        }
        assert.deepEqual(filled, ["number", "expiry", "code"]);
        if (inFront) assert.equal(inFront(), false);
        await checkCheckout(b, need, true);
        await Bun.sleep(400);
        assert.deepEqual(await readReceipt(b, need), {
          outcome:
            outcome === "bankPage"
              ? "bankCheck"
              : outcome === "english"
                ? "paid"
                : ["declined", "retained"].includes(outcome)
                  ? "unknown"
                  : outcome,
        });
      });
      await assert.rejects(workerUse("look"));
      assert.equal(
        clicks,
        [
          "changed",
          "otherShop",

          "unfillable",
          "moved",
          "charged",
        ].includes(outcome)
          ? 0
          : 1
      );
    } finally {
      await shop.stop(true);
    }
  }
}
