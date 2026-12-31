// The real isolated browser, launched as Life launches it and driven as an agent drives it, on made-up local pages.
// Run: bun run e2e:browser-sessions <absolute path of Life's Chrome for Testing>.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock } from "../../../apps/server/src/core/clock";
import {
  launchIsolatedBrowser,
  provePageLoads,
} from "../../../apps/server/src/host/platform/browser-broker";
import {
  closeBrowserSessions,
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
    <button onclick="this.remove()">Vanish</button><button onclick="document.title='said '+confirm('Delete it?')">Ask</button>`,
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
const words = async (
  use: Parameters<typeof runBrowserUse>[0]
): Promise<string> => {
  const answer = await runBrowserUse(use, (options) =>
    launchIsolatedBrowser({ executablePath, ...options })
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
  let cameInFront = false;
  const watch = setInterval(() => {
    cameInFront ||= isBrowserInFront();
  }, 100);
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
  assert.match(
    await words({ id: shop, kind: "hand" }),
    /owner has this browser[\s\S]*computerFocus: \{"height":0\.\d+/u
  );
  assert.equal(isBrowserInFront(), true);
  for (const use of [
    { id: shop, kind: "look" },
    { id: shop, kind: "screenshot" },
    { id: shop, kind: "goto", url: at("/") },
    { id: shop, key: "Enter", kind: "press" },
    { id: shop, kind: "hand" },
  ] as const) {
    await assert.rejects(runBrowserUse(use), /owner has this browser/u);
  }
  assert.equal(await words({ id: shop, kind: "close" }), "Closed.");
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
  const isLeft = readdirSync(tmpdir()).some(
    (name) =>
      name.startsWith("life-browser-") &&
      existsSync(join(tmpdir(), name, "life.pid")) &&
      readFileSync(join(tmpdir(), name, "life.pid"), "utf8") ===
        String(process.pid)
  );
  assert.equal(isLeft, false);
  process.stdout.write("Isolated browser sessions: passed.\n");
} finally {
  await server.stop(true);
}
process.exit(0);
