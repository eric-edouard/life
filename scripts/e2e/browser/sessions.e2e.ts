import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../../apps/server/src/core/clock";
import { setSettings } from "../../../apps/server/src/core/settings";
import type { IsolatedBrowserSession } from "../../../apps/server/src/host/platform/browser-broker";
import {
  launchIsolatedBrowser,
  provePageLoads,
} from "../../../apps/server/src/host/platform/browser-broker";
import {
  closeBrowserSessions,
  fillCard,
  inspectPurchase,
  withPaymentBrowser,
  runBrowserUse,
} from "../../../apps/server/src/host/platform/browser-sessions";
import { hostPlatform } from "../../../apps/server/src/host/platform/host-platform";
import { readPurchases } from "../../../apps/server/src/memory/owner-requests/purchase-attempts";
import { parseScriptArgs } from "../../shared/script-cli";
// The real isolated browser, launched as Life launches it and driven as an agent drives it, on made-up local pages.
// Run: bun run e2e:browser-sessions <absolute path of Life's Chrome for Testing>.
import { proveCheckout } from "./checkout-proof";

const { positionals } = parseScriptArgs({
  allowPositionals: true,
  options: {},
  usage: "usage: sessions.e2e.ts <absolute-browser-path>",
});
const [executablePath] = positionals;
if (executablePath === undefined) {
  throw new Error("Give the browser's path.");
}
const PAGES: Record<string, string> = {
  "/": `<title>Home</title>
    <form action="/found"><label>Name <input name="n"></label><input type="password" name="p" aria-label="Pin">
    <label>Size <select name="s"><option value="s">Small</option><option value="m">Medium</option></select></label><button>Go</button></form>
    <a href="/late">Late</a> <a href="/popup" target="_blank">Popup</a>
    <button onclick="this.remove()">Vanish</button><button onclick="document.title='said '+confirm('Delete it?')">Ask</button>
    <button onclick="window.open('/popup')">Opens</button><form action="/popup"><button formtarget="_blank"><span>Sends</span></button></form><button disabled onclick="document.title='disabled ran'">Off</button>`,
  "/card-form": `<title>Payment company</title><label for="number" style="position:absolute;padding:4px 60px">Card</label><input id="number" autocomplete="cc-number"><input id="expiry" autocomplete="cc-exp" placeholder="MM / YY">
    <input id="long" placeholder="MM/YYYY"><input id="short" maxlength="4"><input id="code" autocomplete="cc-csc" type="password"><input id="off" readonly>
    <script>expiry.oninput=()=>{const d=expiry.value.replace(/\\D/g,"");expiry.value=d.slice(0,2)+" / "+d.slice(2)}</script>`,
  "/first-shop":
    "<ul><li>Pencil Qty 1</li></ul><p>Total EUR 12.30</p><input autocomplete=cc-number><input autocomplete=cc-exp><input autocomplete=cc-csc><button>Pay</button>",
  "/checkout": "<title>Checkout</title><label>Card <input></label>",
  "/found": "<title>Found</title><h1>Results</h1>",
  "/hangs": `<title>Hangs</title><button onclick="setTimeout(()=>{while(true){}},50)">Hang</button>`,
  "/late": `<title>Late</title><p>shell</p><script>setTimeout(()=>{document.body.innerHTML="<button>Ready</button>"},200)</script>`,
  "/long": `<title>Long</title>${Array.from({ length: 1500 }, (_, i) => `<p>Row ${i}</p>`).join("")}`,
  "/moves": `<title>Moves</title><button>Same</button><script>if(!location.hash)setTimeout(()=>{location.href="/moves?again#x"},1500)</script>`,
  "/popup": "<title>Popup</title><p>In a new tab</p>",
};
const server = Bun.serve({
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/found") {
      await Bun.sleep(700);
    }
    return new Response(PAGES[pathname] ?? "", {
      headers: { "content-type": "text/html" },
    });
  },
  port: 0,
});
let launched: IsolatedBrowserSession | undefined;
const words = async (
  use: Parameters<typeof runBrowserUse>[0]
): Promise<string> => {
  const answer = await runBrowserUse(
    use,
    async (options) => {
      launched = await launchIsolatedBrowser({
        executablePath,
        ...options,
        localShop: true,
      });
      noteProfiles();
      return launched;
    },
    undefined,
    "asg_shop"
  );
  assert.ok("text" in answer);
  return answer.text;
};
const refOf = (text: string, name: string): string => {
  const ref = new RegExp(`\\[(\\d+-\\d+)\\] [^\\n]*${name}`, "u").exec(
    text
  )?.[1];
  assert.ok(ref !== undefined, `no ${name} in ${text}`);
  return ref;
};

const TargetsNow = z.object({
  targetInfos: z.array(z.object({ targetId: z.string(), type: z.string() })),
});
/** The folders this run's browsers keep their profiles in, noted while each is open. */
const profiles = new Set<string>();
const noteProfiles = (): void => {
  for (const name of readdirSync(tmpdir())) {
    const marker = join(tmpdir(), name, "life.pid");
    if (
      name.startsWith("life-browser-") &&
      existsSync(marker) &&
      readFileSync(marker, "utf8") === String(process.pid)
    ) {
      profiles.add(join(tmpdir(), name));
    }
  }
};
/** How many of them are still on disk, the folder itself and not only its marker. */
const leftProfiles = (): number =>
  [...profiles].filter((folder) => existsSync(folder)).length;
/** Whether Life's browser is the app in front on this Mac. */
const isBrowserInFront = (): boolean => {
  const front = execFileSync("/usr/bin/lsappinfo", ["front"]).toString().trim();
  return execFileSync("/usr/bin/lsappinfo", ["info", "-only", "name", front])
    .toString()
    .includes("Chrome for Testing");
};
const startedOn = async (url: string, isShopping?: true): Promise<string> =>
  /session: (\S+)/u.exec(
    await words({
      kind: "start",
      ...(isShopping === true ? { isShopping } : {}),
      url,
    })
  )?.[1] ?? "";

try {
  await provePageLoads({ executablePath });
  const at = (path: string): string => new URL(path, server.url).href;
  let page = await words({ kind: "start", url: at("/") });
  const id = /session: (\S+)/u.exec(page)?.[1] ?? "";
  const vanish = refOf(page, "button: Vanish");
  await words({ id, kind: "click", ref: vanish });
  await assert.rejects(
    words({ id, kind: "click", ref: vanish }),
    /look again/u
  );
  page = await words({ id, kind: "click", ref: refOf(page, "button: Ask") });
  assert.match(page, /title: said false[\s\S]*Delete it\?/u);
  await words({
    id,
    kind: "type",
    ref: refOf(page, "textbox: Name"),
    text: "Ann",
  });
  page = await words({
    id,
    kind: "type",
    ref: refOf(page, "textbox: Pin"),
    text: "hunter",
  });
  assert.doesNotMatch(page, /hunter/u);
  await words({
    id,
    kind: "select",
    option: "Medium",
    ref: refOf(page, "(?:combobox|select): Size"),
  });
  page = await words({ id, kind: "click", ref: refOf(page, "button: Go") });
  assert.match(page, /url: \S+\/found\?n=Ann&p=hunter&s=m\ntitle: Found/u);
  page = await words({ id, kind: "back" });
  assert.match(page, /title: Home|title: said/u);
  page = await words({ id, kind: "click", ref: refOf(page, "link: Late") });
  assert.match(page, /button: Ready/u);
  await words({ id, kind: "goto", url: at("/") });
  page = await words({ id, kind: "look" });
  page = await words({ id, kind: "click", ref: refOf(page, "link: Popup") });
  assert.match(page, /title: Popup/u);
  page = await words({ id, kind: "goto", url: at("/long") });
  const from = Number(/--from (\d+)/u.exec(page)?.[1]);
  page = await words({ from, id, kind: "look" });
  assert.doesNotMatch(page, /Row 0\b/u);
  // The page leaves by itself for one with the same button: another document, so another button.
  page = await words({ id, kind: "goto", url: at("/moves") });
  await Bun.sleep(2000);
  await assert.rejects(
    words({ id, kind: "click", ref: refOf(page, "button: Same") }),
    /look again/u
  );
  page = await words({ id, kind: "goto", url: "http://127.0.0.1:1/" });
  assert.match(page, /didn’t load/u);
  const picture = await runBrowserUse({ id, kind: "screenshot" });
  assert.ok("image" in picture && picture.image.length > 0);
  const [first, second] = await Promise.allSettled([
    words({ id, kind: "look" }),
    words({ id, kind: "look" }),
  ]);
  assert.deepEqual([first.status, second.status], ["fulfilled", "rejected"]);
  assert.equal(await words({ id, kind: "close" }), "Closed.");
  await assert.rejects(words({ id, kind: "look" }), /start again/u);
  // Shopping: hidden and usable, then his alone.
  await assert.rejects(
    words({ id: await startedOn(at("/")), kind: "hand" }),
    /--shop/u
  );
  // Before the watch: a bank's own window, opened by the payment, may come in front.
  await proveCheckout(executablePath, isBrowserInFront);
  let cameInFront = false;
  const watch = setInterval(() => {
    cameInFront ||= isBrowserInFront();
  }, 100);
  const firstShop = await startedOn(
    at("/first-shop").replace("localhost", "127.0.0.1"),
    true
  );
  const firstTree = await words({ kind: "look", id: firstShop });
  const firstPage = await launched?.browser.context.activePage();
  assert.ok(firstPage);
  await inspectPurchase(
    {
      kind: "purchase",
      browser: firstShop,
      row: refOf(firstTree, "listitem"),
      button: refOf(firstTree, "button: Pay"),
      item: "Pencil",
      quantity: "Qty 1",
      amount: 1230,
      currency: "EUR",
      total: "EUR 12.30",
    },
    "asg_shop",
    new Date(clock().getTime() + 60000).toISOString()
  );
  const clicked = await startedOn(at("/"), true);
  page = await words({ id: clicked, kind: "look" });
  page = await words({
    id: clicked,
    kind: "click",
    ref: refOf(page, "button: Vanish"),
  });
  assert.doesNotMatch(page, /button: Vanish/u);
  page = await words({
    id: clicked,
    kind: "click",
    ref: refOf(page, "link: Popup"),
  });
  assert.match(page, /title: Popup/u);
  page = await words({ id: clicked, kind: "goto", url: at("/") });
  page = await words({
    id: clicked,
    kind: "click",
    ref: refOf(page, "button: Off"),
  });
  assert.match(page, /title: Home/u);
  page = await words({
    id: clicked,
    kind: "click",
    ref: refOf(page, "button: Opens"),
  });
  assert.match(page, /title: Popup/u);
  page = await words({ id: clicked, kind: "goto", url: at("/") });
  page = await words({
    id: clicked,
    kind: "click",
    ref: refOf(page, "button: Sends"),
  });
  assert.match(page, /title: Popup/u);
  page = await words({ id: clicked, kind: "goto", url: at("/") });
  await words({
    id: clicked,
    kind: "select",
    option: "Medium",
    ref: refOf(page, "(?:combobox|select): Size"),
  });
  page = await words({ id: clicked, kind: "look" });
  page = await words({
    id: clicked,
    kind: "click",
    ref: refOf(page, "button: Go"),
  });
  assert.match(page, /found\?.*s=m/u);
  await words({ id: clicked, kind: "close" });
  const shop = await startedOn(at("/checkout"), true);
  page = await words({ id: shop, kind: "look" });
  await words({
    id: shop,
    kind: "type",
    ref: refOf(page, "textbox: Card"),
    text: "kept",
  });
  clearInterval(watch);
  assert.equal(cameInFront, false, "shopping came in front of him");
  const looking = words({ id: shop, kind: "look" });
  await assert.rejects(words({ id: shop, kind: "hand" }), /last command/u);
  await looking;
  // Another tab at the same address, not the one in front: he must get the one the agent filled.
  assert.ok(launched !== undefined);
  const { send } = launched;
  const pagesNow = async (): Promise<string[]> =>
    TargetsNow.parse(await send("Target.getTargets", {}))
      .targetInfos.filter((t) => t.type === "page")
      .map((t) => t.targetId);
  const [filled] = await pagesNow();
  assert.ok(filled !== undefined);
  await send("Target.createTarget", { background: true, url: at("/checkout") });
  const inTab = async (
    targetId: string,
    expression: string
  ): Promise<unknown> => {
    const { sessionId } = z
      .object({ sessionId: z.string() })
      .parse(await send("Target.attachToTarget", { flatten: true, targetId }));
    const { result } = z
      .object({ result: z.object({ value: z.unknown().optional() }) })
      .parse(
        await send(
          "Runtime.evaluate",
          { expression, returnByValue: true, userGesture: true },
          sessionId
        )
      );
    return result.value;
  };
  setSettings({ host: { screenOnPhone: false } });
  await assert.rejects(words({ id: shop, kind: "hand" }), /still yours/u);
  setSettings({ host: { screenOnPhone: true } });
  const lock = hostPlatform.readIsLocked;
  try {
    Object.assign(hostPlatform, { readIsLocked: () => Promise.resolve(true) });
    await assert.rejects(words({ id: shop, kind: "hand" }), /Unlock/u);
    assert.equal(readPurchases().has(shop), false);
  } finally {
    Object.assign(hostPlatform, { readIsLocked: lock });
  }
  await words({ id: firstShop, kind: "hand" });
  assert.match(
    await words({ id: shop, kind: "hand" }),
    /owner has this browser[\s\S]*computerFocus: \{"height":0\.\d+/u
  );
  await assert.rejects(
    withPaymentBrowser(shop, "asg_shop", () => Promise.resolve())
  );
  assert.equal(isBrowserInFront(), true);
  for (const use of [
    { id: shop, kind: "look" },
    { id: shop, kind: "screenshot" },
    { id: shop, kind: "goto", url: at("/") },
    { id: shop, key: "Enter", kind: "press" },
    { id: shop, kind: "hand" },
  ] as const) {
    await assert.rejects(
      runBrowserUse(use, undefined, undefined, "asg_shop"),
      /owner has this browser/u
    );
  }
  // macOS takes a moment to open a minimised window.
  const seenBy = clock().getTime() + 5000;
  let shown = await inTab(filled, "document.visibilityState");
  while (shown !== "visible" && clock().getTime() < seenBy) {
    await Bun.sleep(100);
    shown = await inTab(filled, "document.visibilityState");
  }
  assert.equal(shown, "visible");
  assert.equal(
    await inTab(filled, 'document.querySelector("input").value'),
    "kept"
  );
  // Fill card, in the frame of another site inside the shop's page.
  await inTab(
    filled,
    `void document.body.insertAdjacentHTML("beforeend", '<iframe src="${at("/card-form").replace("localhost", "127.0.0.1")}"></iframe>')`
  );
  await Bun.sleep(1000);
  const Frames = z.object({
    targetInfos: z.array(
      z.object({ targetId: z.string(), type: z.string(), url: z.string() })
    ),
  });
  const frame = Frames.parse(
    await send("Target.getTargets", {})
  ).targetInfos.find((t) => t.type === "iframe")?.targetId;
  assert.ok(frame !== undefined, "the frame is not in its own process");
  const number = { part: "number", value: "4242424242424242" } as const;
  const expiry = { part: "expiry", value: "08/29" } as const;
  const code = { part: "code", value: "123" } as const;
  const held = async () =>
    await inTab(frame, "[number, expiry, code].map((at) => at.value).join()");
  const styled = async (style: string) =>
    await inTab(
      filled,
      `void (document.querySelector("iframe").style.cssText = "${style}")`
    );
  // One tap fills only a form he can see.
  for (const hidden of ["opacity:0", "position:absolute;left:-9999px"]) {
    await styled(hidden);
    assert.deepEqual(
      await fillCard([number, expiry, code], false, () => true),
      []
    );
    assert.equal(await held(), ",,");
  }
  await styled("");
  await inTab(filled, 'void document.querySelector("iframe").scrollIntoView()');
  // Nor one covered by something else in its own page; its own label may lie over it.
  await inTab(
    frame,
    `void document.body.insertAdjacentHTML("beforeend", '<p id="cover" style="position:fixed;inset:0;margin:0;background:#fff">Sale</p>')`
  );
  assert.deepEqual(
    await fillCard([number, expiry, code], false, () => true),
    []
  );
  await inTab(frame, "cover.remove()");

  // Nor anything once he left the screen.
  await assert.rejects(
    fillCard([number], false, () => false),
    /he left/u
  );
  assert.equal(await held(), ",,");
  // His tap returns focus to the checkout after another app has come forward.
  if (!isBrowserInFront())
    await send("Target.activateTarget", { targetId: filled });
  assert.equal(
    isBrowserInFront(),
    true,
    "manual fill requires the checkout in front"
  );
  assert.equal(
    await inTab(filled, "document.hasFocus()"),
    true,
    "manual checkout lost focus"
  );
  assert.deepEqual(await fillCard([number, expiry, code], false, () => true), [
    "number",
    "expiry",
    "code",
  ]);
  assert.equal(await held(), "4242424242424242,08 / 29,123");
  assert.equal(
    await firstPage.evaluate(
      "document.hasFocus() || [...document.querySelectorAll('input')].some(e=>e.value)"
    ),
    false
  );
  await words({ id: firstShop, kind: "close" });
  // Then one part at a time, into the field he taps.
  const put = async (
    field: string,
    card: Parameters<typeof fillCard>[0][number]
  ): Promise<unknown[]> => {
    await inTab(frame, `void document.getElementById("${field}").focus()`);
    const said = await fillCard([card], true, () => true);
    return [
      said,
      await inTab(frame, `document.getElementById("${field}").value`),
    ];
  };
  assert.deepEqual(
    [
      await put("number", number),
      await put("long", expiry),
      await put("short", number),
      await put("off", code),
    ],
    [
      [["number"], number.value],
      [["expiry"], "08/2029"],
      [[], "4242"],
      [[], ""],
    ]
  );
  // His popup asks him to confirm: Life must leave it to him. His yes fails if Life answered first.
  const before = await pagesNow();
  await inTab(filled, 'void window.open("/popup")');
  await Bun.sleep(1000);
  const popup = (await pagesNow()).find((t) => !before.includes(t));
  assert.ok(popup !== undefined);
  // Attached first: a page waiting on its dialog answers nothing else.
  const { sessionId: his } = z
    .object({ sessionId: z.string() })
    .parse(
      await send("Target.attachToTarget", { flatten: true, targetId: popup })
    );
  await send("Page.enable", {}, his);
  await inTab(
    popup,
    'void setTimeout(() => { document.title = "said " + confirm("Pay?") }, 0)'
  );
  await Bun.sleep(1000);
  await send("Page.handleJavaScriptDialog", { accept: true }, his);
  assert.equal(await inTab(popup, "document.title"), "said true");
  assert.deepEqual(launched.takeDialogs(), []);
  // He closes every window: its browser and profile go without waiting for the 30 minutes.
  assert.equal(leftProfiles(), 2);
  for (const targetId of await pagesNow()) {
    await send("Target.closeTarget", { targetId });
  }
  await Bun.sleep(8000);
  assert.equal(leftProfiles(), 1);
  assert.equal(await words({ id: shop, kind: "close" }), "Already closed.");
  assert.equal(readPurchases().get(shop)?.outcome, "unknown");
  // A page that never answers again can't hold the close, nor the gateway's own stop.
  page = await words({ kind: "start", url: at("/hangs") });
  const hung = /session: (\S+)/u.exec(page)?.[1] ?? "";
  words({
    id: hung,
    kind: "click",
    ref: refOf(page, "button: Hang"),
  }).catch(() => undefined);
  await Bun.sleep(1000);
  const closing = clock().getTime();
  await closeBrowserSessions();
  assert.ok(clock().getTime() - closing < 15_000, "a hung page held the close");
  assert.equal(leftProfiles(), 0);
  process.stdout.write("Isolated browser sessions: passed.\n");
} finally {
  await server.stop(true);
}
process.exit(0);
