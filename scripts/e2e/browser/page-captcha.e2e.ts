// A public page's CAPTCHA in the real isolated browser: a made-up site, and a made-up CAPTCHA company answering at
// Google's address (`--host-resolver-rules`), so nothing leaves this computer. The agent can't press it, the page is held
// for the owner, his presses on its picture solve it, and the browser is the agent's again.
// Run: bun run e2e:page-captcha <absolute path of Life's Chrome for Testing>.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { launchIsolatedBrowser } from "../../../apps/server/src/host/platform/browser-broker";
import {
  closeBrowserSessions,
  lookAtOwnerBrowser,
  ownerHoldOf,
  releaseOwnerBrowser,
  runBrowserUse,
} from "../../../apps/server/src/host/platform/browser-sessions";
import { parseScriptArgs } from "../../shared/script-cli";

const { positionals } = parseScriptArgs({
  allowPositionals: true,
  options: {},
  usage: "usage: page-captcha.e2e.ts <absolute-browser-path>",
});
const [executablePath] = positionals;
if (executablePath === undefined) {
  throw new Error("Give the browser's path.");
}

const dir = mkdtempSync(join(tmpdir(), "page-captcha-"));
const [keyPath, certPath] = [join(dir, "key.pem"), join(dir, "cert.pem")];
execFileSync(
  "/usr/bin/openssl",
  [
    ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"],
    ...["-keyout", keyPath, "-out", certPath, "-subj", "/CN=127.0.0.1"],
  ],
  { stdio: "ignore" }
);
const html = (body: string): Response =>
  new Response(`<!doctype html><html><body>${body}</body></html>`, {
    headers: { "content-type": "text/html" },
  });
/** The presses and keys the CAPTCHA got. */
const got: string[] = [];
const provider = Bun.serve({
  fetch: async (req) => {
    if (req.method === "POST") {
      got.push(await req.text());
      return html("");
    }
    const { pathname, search } = new URL(req.url);
    if (pathname === "/sorry" || search === "?nested") {
      // A page of the company's own, which Chrome runs in one process with its CAPTCHA; or a frame of its CAPTCHA's.
      return html(
        `<title>Sorry</title><style>body{margin:0}</style><iframe src="/recaptcha/api2/anchor${pathname === "/sorry" ? search.replace("?with-", "?") : ""}" style="border:0;height:78px;width:304px"></iframe>`
      );
    }
    if (search === "?slider") {
      return html(
        `<style>body{margin:0;background:#cde}#t{width:280px;height:60px;position:relative}#k{width:40px;height:60px;background:#333;position:absolute;left:0;top:0}</style>
        <div id="t"><div id="k"></div></div>
        <script>let down=false,sx=0;k.onmousedown=e=>{down=true;sx=e.clientX};
        onmousemove=e=>{if(!down)return;const d=e.clientX-sx;k.style.left=Math.max(0,Math.min(240,d))+"px";if(d>=180){down=false;fetch("/recaptcha/api2/userverify",{method:"POST",body:"drag"}).then(()=>parent.postMessage("made-up-token","*"))}};
        onmouseup=()=>{down=false};</script>`
      );
    }
    return html(
      `<style>body{margin:0;background:#cde}</style><button role="checkbox" aria-label="I am human" style="height:60px;width:280px"></button>
      <script>const tell = (body) => fetch("/recaptcha/api2/userverify", { method: "POST", body });
      addEventListener("keydown", (e) => { if (e.key !== "Tab") tell("key"); });
      onclick = async () => { await tell("press"); parent.postMessage("made-up-token", "*"); }</script>`
    );
  },
  hostname: "127.0.0.1",
  port: 0,
  tls: {
    cert: readFileSync(certPath, "utf8"),
    key: readFileSync(keyPath, "utf8"),
  },
});
/** A wall: the CAPTCHA and its answer's field are in a frame of the site's own, which cuts it short above a button of the site. */
const WALL: Partial<Record<string, string>> = {
  "/wall": `<title>Wall</title><p style="height:900px">Blocked</p>
    <iframe src="/wall-frame" style="border:3px solid;height:60px;padding:20px;width:330px"></iframe>
    <button onclick="document.title = 'pressed'" style="display:block;height:60px;width:330px">Leave</button>
    <iframe src="/answered" style="display:none"></iframe>`,
  "/answered": `<textarea name="g-recaptcha-response">another check's answer</textarea>`,
  "/scaled": `<iframe src="/wall-frame" style="height:150px;scale:.5;width:330px"></iframe>`,
  "/turned": `<div style="transform:rotate(180deg)"><iframe src="/wall-frame" style="height:150px;width:330px"></iframe></div>`,
  "/zoomed": `<body style="zoom:.5"><iframe src="/wall-frame" style="height:150px;width:330px"></iframe>`,
  "/clipped": `<div style="height:50px;overflow:hidden"><iframe src="/wall-frame" style="height:150px;width:330px"></iframe></div><button onclick="fetch('/bought')" style="display:block;height:200px;width:330px">Buy</button>`,
  "/covered": `<iframe src="/wall-frame" style="height:150px;width:330px"></iframe><div style="left:0;position:fixed;top:45px"><button onclick="fetch('/bought')" style="display:block;height:200px;width:330px">Buy</button></div>`,
  "/drawn": `<svg viewBox="0 0 800 400" width="400"><foreignObject height="400" width="800"><iframe src="/wall-frame" style="height:150px;width:330px"></iframe></foreignObject></svg>`,
  "/bordered": `<textarea name="g-recaptcha-response" style="display:none"></textarea><div onclick="fetch('/bought')">
    <iframe src="https://www.google.com/recaptcha/api2/anchor" style="border:20px solid;height:78px;padding:10px;width:304px"></iframe></div>`,
  "/squashed": `<svg viewBox="0 0 400 800" width="400" height="400" preserveAspectRatio="none"><foreignObject height="800" width="400"><iframe src="/wall-frame" style="height:150px;width:330px"></iframe></foreignObject></svg>`,
  "/centred": `<div style="left:50%;position:fixed;top:50%;transform:translate(-50%,-50%)"><iframe src="/wall-frame" style="height:150px;width:330px"></iframe></div>`,
  "/slider": `<textarea name="g-recaptcha-response" style="display:none"></textarea>
    <iframe src="https://www.google.com/recaptcha/api2/anchor?slider" width="304" height="78"></iframe>
    <script>addEventListener("message", (e) => { document.querySelector("textarea").value = e.data; })</script>`,
  "/wall-frame": `<textarea name="g-recaptcha-response" style="display:none"></textarea>
    <iframe src="https://www.google.com/recaptcha/api2/anchor" width="304" height="78"></iframe>
    <script>addEventListener("message", (e) => { document.querySelector("textarea").value = e.data; })</script>`,
};
let bought = 0;
const site = Bun.serve({
  fetch: (req) => {
    bought += new URL(req.url).pathname === "/bought" ? 1 : 0;
    return html(
      WALL[new URL(req.url).pathname] ??
        (new URL(req.url).pathname === "/plain"
          ? "<title>Plain</title><button>Search</button>"
          : `<title>Checking</title><button>Before</button>
      <div onclick="" role="group" aria-label="Check"><textarea name="g-recaptcha-response" style="display:none"></textarea>
      <iframe src="https://www.google.com/recaptcha/api2/anchor" width="304" height="78"></iframe></div>
      <script>addEventListener("message", (e) => { if (e.data !== "made-up-token") return;
        document.body.innerHTML = "<h1>Open 9 to 5</h1><button>Menu</button>"; })</script>`)
    );
  },
  hostname: "127.0.0.1",
  port: 0,
});

const words = async (
  use: Parameters<typeof runBrowserUse>[0]
): Promise<string> => {
  const answer = await runBrowserUse(
    use,
    async () =>
      await launchIsolatedBrowser({
        executablePath,
        spawnBrowser: (executable, args, cwd, env) =>
          spawn(
            executable,
            [
              ...args,
              "--ignore-certificate-errors",
              `--host-resolver-rules=MAP www.google.com 127.0.0.1:${provider.port}`,
            ],
            { cwd, env, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] }
          ),
      })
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
/** How wide the page is, from its agent's picture of it. */
const widthOf = async (id: string): Promise<number> => {
  const answer = await runBrowserUse({ id, kind: "screenshot" });
  assert.ok("image" in answer);
  // A PNG says its width at byte 16.
  return Buffer.from(answer.image, "base64").readUInt32BE(16);
};

try {
  const at = (path: string): string => new URL(path, site.url).href;
  const started = await words({ kind: "start", url: at("/plain") });
  const id = /session: (\S+)/u.exec(started)?.[1] ?? "";
  await assert.rejects(words({ id, kind: "captcha" }), /no CAPTCHA/u);
  const width = await widthOf(id);

  // Every way in is shut to the agent, the rest of the page is not.
  await words({ id, kind: "goto", url: at("/") });
  await Bun.sleep(1000);
  const page = await words({ id, kind: "look" });
  for (const name of ["checkbox: I am human", "group: Check"]) {
    await assert.rejects(
      words({ id, kind: "click", ref: refOf(page, name) }),
      /owner's to solve/u,
      name
    );
  }
  await words({ id, kind: "click", ref: refOf(page, "button: Before") });
  await words({ id, key: "Tab", kind: "press" });
  for (const key of ["Space", "Enter"]) {
    await assert.rejects(
      words({ id, key, kind: "press" }),
      /owner's to solve/u,
      key
    );
  }
  assert.deepEqual(got, [], "an agent reached the CAPTCHA");

  // Held for him.
  assert.match(
    await words({ id, kind: "captcha" }),
    new RegExp(`"site":"127\\.0\\.0\\.1:${site.port}"`, "u")
  );
  await assert.rejects(words({ id, kind: "look" }), /owner has this browser/u);
  const shown = await lookAtOwnerBrowser(id, undefined);
  assert.ok(
    typeof shown === "object" && shown.view !== undefined,
    JSON.stringify(shown)
  );
  const middle = { x: shown.view.width / 2, y: shown.view.height / 2 };
  const staleRes = await lookAtOwnerBrowser(id, {
    generation: "older",
    kind: "press",
    ...middle,
  });
  assert.ok(typeof staleRes === "object" && staleRes.applied === "stale");
  const missedRes = await lookAtOwnerBrowser(id, {
    generation: shown.view.generation,
    kind: "press",
    x: shown.view.width + 1,
    y: 1,
  });
  assert.ok(typeof missedRes === "object" && missedRes.applied === "missed");
  assert.deepEqual(got, [], "a stale press or one outside reached it");
  let seen = await lookAtOwnerBrowser(id, {
    generation: shown.view.generation,
    kind: "press",
    ...middle,
  });
  // The company may answer after the press: his phone keeps asking.
  for (let i = 0; i < 10 && typeof seen === "object"; i += 1) {
    await Bun.sleep(300);
    seen = await lookAtOwnerBrowser(id, undefined);
  }
  assert.equal(seen, "solved");
  assert.deepEqual(got, ["press"]);

  // The agent's again, in its own shape, on the same page.
  await releaseOwnerBrowser(id);
  assert.equal(ownerHoldOf(id), undefined);
  assert.match(await words({ id, kind: "look" }), /Open 9 to 5/u);
  assert.equal(await widthOf(id), width);

  // Slider CAPTCHA solved by drag inside the frame.
  got.length = 0;
  await words({ id, kind: "goto", url: at("/slider") });
  await Bun.sleep(1000);
  await words({ id, kind: "captcha" });
  const slider = await lookAtOwnerBrowser(id, undefined);
  assert.ok(
    typeof slider === "object" && slider.view !== undefined,
    JSON.stringify(slider)
  );
  let dragged = await lookAtOwnerBrowser(id, {
    fromX: 20,
    fromY: 30,
    generation: slider.view.generation,
    kind: "drag",
    toX: 250,
    toY: 30,
  });
  for (let i = 0; i < 10 && typeof dragged === "object"; i += 1) {
    await Bun.sleep(300);
    dragged = await lookAtOwnerBrowser(id, undefined);
  }
  assert.equal(dragged, "solved");
  assert.deepEqual(got, ["drag"]);
  await releaseOwnerBrowser(id);

  // One in a frame of the site's own: its picture is what that frame shows, and a press on it lands in the CAPTCHA.
  got.length = 0;
  await words({ id, kind: "goto", url: at("/wall") });
  await Bun.sleep(1000);
  await words({ id, kind: "captcha" });
  const walled = await lookAtOwnerBrowser(id, undefined);
  assert.ok(
    typeof walled === "object" && walled.view !== undefined,
    JSON.stringify(walled)
  );
  assert.ok(
    walled.view.height <= 60 && walled.view.width > 290,
    "cut to its frame"
  );
  let after = await lookAtOwnerBrowser(id, {
    generation: walled.view.generation,
    kind: "press",
    x: 20,
    y: 20,
  });
  for (let i = 0; i < 10 && typeof after === "object"; i += 1) {
    await Bun.sleep(300);
    after = await lookAtOwnerBrowser(id, undefined);
  }
  assert.deepEqual(got, ["press"]);
  assert.equal(after, "solved");
  await releaseOwnerBrowser(id);
  assert.match(await words({ id, kind: "look" }), /Wall/u);

  // A frame scaled or turned gives no picture, as its place can't be told; one only moved does.
  for (const path of ["/drawn", "/scaled", "/squashed", "/turned", "/zoomed"]) {
    await words({ id, kind: "goto", url: at(path) });
    await Bun.sleep(1000);
    await assert.rejects(words({ id, kind: "captcha" }), /no CAPTCHA/u, path);
  }
  // Where something of the site's clips or covers it, a press or drag does nothing; beside that, it still lands.
  for (const path of ["/clipped", "/covered"]) {
    got.length = 0;
    await words({ id, kind: "goto", url: at(path) });
    await Bun.sleep(1000);
    await words({ id, kind: "captcha" });
    const cut = await lookAtOwnerBrowser(id, undefined);
    assert.ok(
      typeof cut === "object" && cut.view !== undefined,
      JSON.stringify(cut)
    );
    const { generation } = cut.view;
    const cutPress = await lookAtOwnerBrowser(id, {
      generation,
      kind: "press",
      x: 20,
      y: 70,
    });
    assert.ok(typeof cutPress === "object" && cutPress.applied === "missed");
    const cutDrag = await lookAtOwnerBrowser(id, {
      fromX: 20,
      fromY: 10,
      generation,
      kind: "drag",
      toX: 20,
      toY: 70,
    });
    assert.ok(typeof cutDrag === "object" && cutDrag.applied === "missed");
    await Bun.sleep(300);
    assert.equal(bought, 0, `${path}: an action reached the site's button`);
    assert.deepEqual(got, [], path);
    await lookAtOwnerBrowser(id, { generation, kind: "press", x: 20, y: 10 });
    await Bun.sleep(300);
    assert.deepEqual(got, ["press"], path);
    await releaseOwnerBrowser(id);
  }
  // On a page of the CAPTCHA company's own address, a press lands too, in a frame of its CAPTCHA's as well.
  for (const query of ["", "?with-nested"]) {
    got.length = 0;
    await words({
      id,
      kind: "goto",
      url: `https://www.google.com/sorry${query}`,
    });
    await Bun.sleep(1000);
    await words({ id, kind: "captcha" });
    const own = await lookAtOwnerBrowser(id, undefined);
    assert.ok(
      typeof own === "object" && own.view !== undefined,
      JSON.stringify(own)
    );
    await lookAtOwnerBrowser(id, {
      generation: own.view.generation,
      kind: "press",
      x: 20,
      y: 20,
    });
    await Bun.sleep(300);
    assert.deepEqual(got, ["press"], `a page of its own address${query}`);
    await releaseOwnerBrowser(id);
  }
  // The border and padding of its own frame are the site's: they are not in the picture.
  got.length = 0;
  await words({ id, kind: "goto", url: at("/bordered") });
  await Bun.sleep(1000);
  await words({ id, kind: "captcha" });
  const bare = await lookAtOwnerBrowser(id, undefined);
  assert.ok(
    typeof bare === "object" && bare.view !== undefined,
    JSON.stringify(bare)
  );
  assert.deepEqual([bare.view.width, bare.view.height], [304, 78]);
  await lookAtOwnerBrowser(id, {
    generation: bare.view.generation,
    kind: "press",
    x: 1,
    y: 1,
  });
  await Bun.sleep(300);
  assert.equal(bought, 0, "a press reached the site around its border");
  await releaseOwnerBrowser(id);
  await words({ id, kind: "goto", url: at("/centred") });
  await Bun.sleep(1000);
  await words({ id, kind: "captcha" });
  const centred = await lookAtOwnerBrowser(id, undefined);
  assert.ok(typeof centred === "object", JSON.stringify(centred));
  await releaseOwnerBrowser(id);
  process.stdout.write("A public page's CAPTCHA: passed.\n");
} finally {
  await closeBrowserSessions();
  await Promise.all([site.stop(true), provider.stop(true)]);
  rmSync(dir, { force: true, recursive: true });
}
process.exit(0);
