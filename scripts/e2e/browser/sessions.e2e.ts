// The real isolated browser, launched as Life launches it and driven as an agent drives it, on made-up local pages.
// Run: bun run e2e:browser-sessions <absolute path of Life's Chrome for Testing>.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../../apps/server/src/core/clock";
import type { IsolatedBrowserSession } from "../../../apps/server/src/host/platform/browser-broker";
import {
  launchIsolatedBrowser,
  provePageLoads,
} from "../../../apps/server/src/host/platform/browser-broker";
import {
  closeBrowserSessions,
  closeOwnerBrowser,
  fillOwnerBrowserCard,
  lookAtOwnerBrowser,
  runBrowserUse,
} from "../../../apps/server/src/host/platform/browser-sessions";
import { parseScriptArgs } from "../../shared/script-cli";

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
    <button onclick="window.open('/popup')">Opens</button><button disabled onclick="document.title='disabled ran'">Off</button>`,
  "/card-form": `<title>Payment company</title><label for="number" style="position:absolute;padding:4px 60px">Card</label><input id="number" autocomplete="cc-number"><input id="expiry" autocomplete="cc-exp" placeholder="MM / YY">
    <input id="long" placeholder="MM/YYYY"><input id="short" maxlength="4"><input id="code" autocomplete="cc-csc" type="password"><input id="off" readonly>
    <script>expiry.oninput=()=>{const d=expiry.value.replace(/\\D/g,"");expiry.value=d.slice(0,2)+" / "+d.slice(2)}</script>`,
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
  const answer = await runBrowserUse(use, async () => {
    launched = await launchIsolatedBrowser({ executablePath });
    noteProfiles();
    return launched;
  });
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
const startedOn = async (url: string): Promise<string> =>
  /session: (\S+)/u.exec(await words({ kind: "start", url }))?.[1] ?? "";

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
  // Headless one-way checkout hand-over (`mode: "page"`): works without a desktop window or Screen Recording.
  const shop = await startedOn(at("/checkout"));
  page = await words({ id: shop, kind: "look" });
  await words({
    id: shop,
    kind: "type",
    ref: refOf(page, "textbox: Card"),
    text: "kept",
  });
  assert.ok(launched !== undefined);
  const { send } = launched;
  const pagesNow = async (): Promise<string[]> =>
    TargetsNow.parse(await send("Target.getTargets", {}))
      .targetInfos.filter((t) => t.type === "page")
      .map((t) => t.targetId);
  const [filled] = await pagesNow();
  assert.ok(filled !== undefined);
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
  assert.match(
    await words({ id: shop, kind: "hand" }),
    /"kind":"browser","mode":"page"/u
  );
  for (const use of [
    { id: shop, kind: "look" },
    { id: shop, kind: "screenshot" },
    { id: shop, kind: "goto", url: at("/") },
    { id: shop, key: "Enter", kind: "press" },
    { id: shop, kind: "hand" },
  ] as const) {
    await assert.rejects(runBrowserUse(use), /owner has this browser/u);
  }
  const initialView = await lookAtOwnerBrowser(shop, undefined, {
    canFillCard: true,
    viewport: { height: 760, width: 400 },
  });
  assert.ok(
    typeof initialView === "object" &&
      initialView.view !== undefined &&
      initialView.view.picture.length > 0
  );
  assert.equal(initialView.view.canFillCard, true);
  assert.equal(
    await inTab(filled, 'document.querySelector("input").value'),
    "kept"
  );
  // Fill card, in the frame of another site inside the shop's page (headless, no desktop window).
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
  for (const hidden of ["opacity:0", "position:absolute;left:-9999px"]) {
    await styled(hidden);
    assert.deepEqual(
      await fillOwnerBrowserCard(
        shop,
        [number, expiry, code],
        false,
        () => true
      ),
      []
    );
    assert.equal(await held(), ",,");
  }
  await styled("");
  await inTab(filled, 'void document.querySelector("iframe").scrollIntoView()');
  await Bun.sleep(200);
  await inTab(
    frame,
    `void document.body.insertAdjacentHTML("beforeend", '<p id="cover" style="position:fixed;inset:0;margin:0;background:#fff">Sale</p>')`
  );
  assert.deepEqual(
    await fillOwnerBrowserCard(shop, [number, expiry, code], false, () => true),
    []
  );
  await inTab(frame, "cover.remove()");
  await Bun.sleep(200);
  await assert.rejects(
    fillOwnerBrowserCard(shop, [number], false, () => false),
    /he left/u
  );
  assert.equal(await held(), ",,");
  assert.deepEqual(
    await fillOwnerBrowserCard(shop, [number, expiry, code], false, () => true),
    ["number", "expiry", "code"]
  );
  assert.equal(await held(), "4242424242424242,08 / 29,123");
  const put = async (
    field: string,
    card: Parameters<typeof fillOwnerBrowserCard>[1][number]
  ): Promise<unknown[]> => {
    await inTab(frame, `void document.getElementById("${field}").focus()`);
    const said = await fillOwnerBrowserCard(shop, [card], true, () => true);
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
  // Headless popup + JS confirm() dialog: surfaced on view.dialog without hanging Chrome, answered via action.dialog.
  await inTab(filled, 'void window.open("/popup")');
  await Bun.sleep(500);
  const popupView = await lookAtOwnerBrowser(shop, undefined, {
    canFillCard: true,
  });
  assert.ok(typeof popupView === "object" && popupView.view?.isPopup === true);
  const popupId = (await pagesNow()).find((t) => t !== filled);
  assert.ok(popupId !== undefined);
  await inTab(
    popupId,
    'void setTimeout(() => { document.title = "said " + confirm("Pay?") }, 0)'
  );
  await Bun.sleep(400);
  const withDialog = await lookAtOwnerBrowser(shop, undefined, {
    canFillCard: true,
  });
  assert.ok(
    typeof withDialog === "object" &&
      withDialog.view !== undefined &&
      withDialog.view.dialog?.message === "Pay?"
  );
  const afterDialog = await lookAtOwnerBrowser(
    shop,
    { accept: true, generation: withDialog.view.generation, kind: "dialog" },
    { canFillCard: true }
  );
  assert.ok(
    typeof afterDialog === "object" &&
      afterDialog.applied === "sent" &&
      afterDialog.view?.dialog === undefined
  );
  assert.equal(await inTab(popupId, "document.title"), "said true");
  assert.deepEqual(launched.takeDialogs(), []);
  // Closing the card immediately closes the browser and wipes its profile.
  await closeOwnerBrowser(shop);
  assert.equal(await words({ id: shop, kind: "close" }), "Already closed.");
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
  await closeBrowserSessions();
  await server.stop(true);
}
process.exit(0);
