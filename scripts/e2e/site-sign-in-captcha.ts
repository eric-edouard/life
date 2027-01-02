import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findLifeBrowser } from "@life/server/src/core/chrome";
import type {
  SiteSession,
  SiteSignInResult,
} from "@life/server/src/host/site-sign-in/site-sign-in";
import { signInOnSite } from "@life/server/src/host/site-sign-in/site-sign-in";

import { parseScriptArgs } from "../shared/script-cli";

// A CAPTCHA in Life's sign-in browser end to end: the real browser, a made-up HTTPS site, and a made-up CAPTCHA company
// answering at Google's address (`--host-resolver-rules`), so nothing leaves this computer. Each case holds at one of the
// four points a CAPTCHA may wait, is solved by a press on its picture as his phone sends it, and goes on by itself. The
// password is counted at the site: sent once, never twice, never to the CAPTCHA company. A proof run by hand: `bun run
// e2e:sign-in-captcha [path of Life's Chrome for Testing]` on a Mac.

const ACCOUNT = "avery@example.com";
const PASSWORD = "synthetic-Pa55-marker-7f3c";
const WRONG = "synthetic-Wr0ng-marker-2b1d";
const CODE = "424242";
const OPENSSL = "/usr/bin/openssl";
const PROVIDER = "https://www.google.com/recaptcha/api2";
const FORBIDDEN = 403;

const { positionals } = parseScriptArgs({
  allowPositionals: true,
  options: {},
  usage: "usage: site-sign-in-captcha.ts [absolute-browser-path]",
});
const BROWSER_PATH = positionals[0] ?? findLifeBrowser();
if (BROWSER_PATH === undefined || !(await Bun.file(OPENSSL).exists())) {
  throw new Error(`needs Life's browser and ${OPENSSL} on this Mac`);
}

const dir = await mkdtemp(join(tmpdir(), "captcha-sign-in-"));
const [keyPath, certPath] = [join(dir, "key.pem"), join(dir, "cert.pem")];
await Bun.spawn(
  [
    ...[OPENSSL, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"],
    ...["-keyout", keyPath, "-out", certPath, "-subj", "/CN=127.0.0.1"],
  ],
  { stderr: "ignore", stdout: "ignore" }
).exited;
const tls = {
  cert: await Bun.file(certPath).text(),
  key: await Bun.file(keyPath).text(),
};

const page = (body: string, status = 200): Response =>
  new Response(`<!doctype html><html><body>${body}</body></html>`, {
    headers: { "content-type": "text/html" },
    status,
  });

/** What reached the CAPTCHA company. */
const toProvider: string[] = [];
const provider = Bun.serve({
  fetch: async (req) => {
    toProvider.push(
      `${req.method} ${new URL(req.url).search} ${await req.text()}`
    );
    return page(
      `<style>body{margin:0;background:#cde;height:100vh}</style><script>onclick = async () => { await fetch("/recaptcha/api2/userverify", { method: "POST", body: "made-up" }); parent.postMessage("made-up-token", "*"); }</script>`
    );
  },
  hostname: "127.0.0.1",
  port: 0,
  tls,
});

const FIELD = `<textarea name="g-recaptcha-response" style="display:none"></textarea>`;
const boxOf = (kind: "anchor" | "bframe", query = ""): string =>
  `<iframe src="${PROVIDER}/${kind}?${query}" width="304" height="78"></iframe>`;
/** A script that fills the answer's field, then runs `after`. */
const solvedThen = (after = ""): string =>
  `<script>addEventListener("message", (e) => { if (e.data !== "made-up-token") return; document.querySelector("[name=g-recaptcha-response]").value = e.data; ${after} })</script>`;
const PASSWORD_FIELDS = `<input name="email" type="email" autocomplete="username"><input name="pw" type="password">`;
const loginOf = (inside = "", action = "/login"): string =>
  `<form method="post" action="${action}">${PASSWORD_FIELDS}${inside}<button>Go</button></form>`;
/** Adds the CAPTCHA `kind` to the page once `event` fires on \`target\`. */
const adding = (kind: "anchor" | "bframe"): string =>
  `document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(boxOf(kind))});`;

const PAGES: Record<string, () => Response> = {
  // Beside the filled form: it appears once the password is typed.
  "/appears": () =>
    page(
      `${loginOf(`${FIELD}<input type="hidden" name="needs" value="1">`)}${solvedThen()}<script>document.querySelector("[name=pw]").addEventListener("input", () => { ${adding("anchor")} }, { once: true })</script>`
    ),
  // The same, on a site that submits by itself once it is solved.
  "/appears-auto": () =>
    page(
      `${loginOf(`${FIELD}<input type="hidden" name="needs" value="1">`)}${solvedThen("document.forms[0].submit()")}<script>document.querySelector("[name=pw]").addEventListener("input", () => { ${adding("anchor")} }, { once: true })</script>`
    ),
  // An invisible CAPTCHA's badge alone asks nothing.
  "/badge": () => page(`${loginOf()}${boxOf("anchor", "size=invisible")}`),
  // Its checkbox shown with the form from the start.
  "/beside": () =>
    page(
      `${loginOf(`${FIELD}<input type="hidden" name="needs" value="1">${boxOf("anchor")}`)}${solvedThen()}`
    ),
  // A signed-in page with one, as a contact form has, in the site's own way and by its script.
  "/after": () =>
    page(
      `${boxOf("anchor", "after-sign-in")}<script>fetch("${PROVIDER}/userverify?after-sign-in", { method: "POST", mode: "no-cors" })</script>`
    ),
  // A code asked after it.
  "/coded": () =>
    page(
      `${loginOf(`${FIELD}<input type="hidden" name="needs" value="1"><input type="hidden" name="coded" value="1">${boxOf("anchor")}`)}${solvedThen()}`
    ),
  // A check page before any form, answered with an error status as Cloudflare does.
  "/gate": () =>
    page(
      `<form method="post" action="/gate">${FIELD}${boxOf("anchor")}</form>${solvedThen("document.forms[0].submit()")}`,
      FORBIDDEN
    ),
  // A puzzle that opens on the submit, the site submitting by itself once solved.
  "/puzzle": () =>
    page(
      `${loginOf(`${FIELD}<input type="hidden" name="needs" value="1">`)}${solvedThen("document.forms[0].submit()")}<script>document.forms[0].addEventListener("submit", (e) => { e.preventDefault(); ${adding("bframe")} })</script>`
    ),
  // The form tries to post into the CAPTCHA's own frame.
  "/steal": () =>
    page(
      `${loginOf("", `${PROVIDER}/anchor`).replace("<form ", '<form target="in" ')}<iframe name="in" src="${PROVIDER}/anchor?size=invisible" width="304" height="78"></iframe>`
    ),
  "/two-step": () =>
    page(
      `<form method="post" action="/email"><input name="email" type="email" autocomplete="username"><button>Next</button></form>`
    ),
};

/** Every form the site got. */
const posts: string[] = [];
const site = Bun.serve({
  fetch: async (req) => {
    const { pathname } = new URL(req.url);
    if (req.method !== "POST") {
      return PAGES[pathname]?.() ?? page(loginOf());
    }
    const body = await req.text();
    posts.push(body);
    const form = new URLSearchParams(body);
    const isSolved = form.get("g-recaptcha-response") === "made-up-token";
    if (pathname === "/gate") {
      return isSolved ? page(loginOf()) : page("Still checking", FORBIDDEN);
    }
    if (pathname === "/email") {
      return page(
        `<form method="post" action="/checked">${FIELD}${boxOf("anchor")}</form>${solvedThen("document.forms[0].submit()")}`
      );
    }
    if (pathname === "/checked") {
      return page(
        `<form method="post" action="/login"><input name="pw" type="password"></form>`
      );
    }
    if (pathname === "/code") {
      return page(
        form.get("otp") === CODE
          ? `<p>Invoices ${ACCOUNT}</p><a href="/logout">Sign out</a>`
          : "Wrong code"
      );
    }
    if (
      form.get("pw")?.startsWith(PASSWORD) !== true ||
      (form.get("needs") === "1" && !isSolved)
    ) {
      return page(
        `Not signed in ${loginOf(`${FIELD}${boxOf("anchor")}`)}${solvedThen()}`
      );
    }
    return page(
      form.get("coded") === "1"
        ? `<form method="post" action="/code"><input name="otp" autocomplete="one-time-code"></form>`
        : `<p>Invoices ${ACCOUNT}</p><a href="/logout">Sign out</a>`
    );
  },
  hostname: "127.0.0.1",
  port: 0,
  tls,
});

const signIn = (path: string, password: string) =>
  signInOnSite({
    account: ACCOUNT,
    browserArgs: [
      "--ignore-certificate-errors",
      `--host-resolver-rules=MAP www.google.com 127.0.0.1:${provider.port}`,
    ],
    browserPath: BROWSER_PATH,
    password,
    url: `https://127.0.0.1:${site.port}${path}`,
  });

const expectSame = (what: string, seen: unknown, want: unknown): void => {
  if (JSON.stringify(seen) !== JSON.stringify(want)) {
    throw new Error(
      `${what}: saw ${JSON.stringify(seen)}, want ${JSON.stringify(want)}`
    );
  }
};

/** Solves the CAPTCHA \`session\` waits on as his phone does: a picture, then a press in its middle; a stale press does nothing. */
const solve = async (session: SiteSession): Promise<SiteSignInResult> => {
  const { view } = await session.handleCaptcha();
  if (view === undefined) {
    throw new Error("no picture of the CAPTCHA");
  }
  const jpeg = Buffer.from(view.picture, "base64");
  expectSame("a JPEG", jpeg.subarray(0, 2).toString("hex"), "ffd8");
  const at = { x: view.width / 2, y: view.height / 2 };
  const stale = await session.handleCaptcha({
    generation: "older",
    kind: "press",
    ...at,
  });
  const outside = await session.handleCaptcha({
    generation: view.generation,
    kind: "press",
    x: view.width + 1,
    y: 1,
  });
  expectSame(
    "a stale press and one outside",
    [stale.outcome, outside.outcome],
    ["captchaNeeded", "captchaNeeded"]
  );
  let result = await session.handleCaptcha({
    generation: view.generation,
    kind: "press",
    ...at,
  });
  // The company may answer after the press: his phone keeps asking.
  for (let i = 0; i < 10 && result.outcome === "captchaNeeded"; i += 1) {
    await Bun.sleep(300);
    result = await session.handleCaptcha();
  }
  return result;
};

const timesSent = (password: string): number =>
  posts.filter((p) => new URLSearchParams(p).get("pw") === password).length;

/** A sign-in at \`path\` that waits on a CAPTCHA, then goes on to \`want\`, the password sent once. */
const proveSolved = async (path: string, want = "signedIn"): Promise<void> => {
  // Its own, so the cases run side by side.
  const password = `${PASSWORD}${path}`;
  const held = await signIn(path, password);
  expectSame(
    `${path}: held`,
    [held.outcome, timesSent(password)],
    ["captchaNeeded", 0]
  );
  if (held.session === undefined) {
    throw new Error("no session");
  }
  const result = await solve(held.session);
  expectSame(
    `${path}: solved`,
    [result.outcome, timesSent(password)],
    [want, 1]
  );
  if (want === "codeNeeded") {
    const coded = await held.session.enterCode(CODE);
    expectSame(`${path}: the code`, coded.outcome, "signedIn");
  }
  const width = await held.session.page.send(
    "Runtime.evaluate",
    { expression: "innerWidth", returnByValue: true },
    held.session.page.session
  );
  expectSame(
    `${path}: the page's own shape back`,
    JSON.stringify(width).includes('"value":400'),
    false
  );
  await held.session.close();
};

/** An invisible CAPTCHA's badge asks nothing, and hides no wrong password. */
const proveBadge = async (): Promise<void> => {
  const right = `${PASSWORD}/badge`;
  const badge = await signIn("/badge", right);
  await badge.session?.close();
  const wrong = await signIn("/badge", WRONG);
  expectSame(
    "a badge asks nothing; a wrong password beside one, its form shown again with a checkbox, is refused",
    [badge.outcome, wrong.outcome, timesSent(right), timesSent(WRONG)],
    ["signedIn", "failed", 1, 1]
  );
};

/** Signed in, the browser is a worker's: a page with a CAPTCHA reaches its company no more. */
const proveAfter = async (): Promise<void> => {
  const { outcome, session } = await signIn("/", `${PASSWORD}/after`);
  if (session === undefined) {
    throw new Error(`no session: ${outcome}`);
  }
  await session.page.send(
    "Page.navigate",
    { url: `https://127.0.0.1:${site.port}/after` },
    session.page.session
  );
  await Bun.sleep(2000);
  await session.close();
  expectSame(
    "the CAPTCHA company, once he is signed in",
    toProvider.filter((r) => r.includes("after-sign-in")),
    []
  );
};

const proveStolen = async (): Promise<void> => {
  const stolen = await signIn("/steal", `${PASSWORD}/steal`);
  expectSame(
    "a form posting into the CAPTCHA's frame, refused",
    [stolen.outcome, stolen.why.includes("Life refused")],
    ["unknown", true]
  );
};

try {
  await Promise.all([
    proveSolved("/gate"),
    proveSolved("/two-step"),
    proveSolved("/beside"),
    proveSolved("/appears"),
    proveSolved("/appears-auto"),
    proveSolved("/puzzle"),
    proveSolved("/coded", "codeNeeded"),
    proveBadge(),
    proveStolen(),
    proveAfter(),
  ]);
  expectSame(
    "the CAPTCHA company got its own requests and no password",
    [
      toProvider.some((r) => r === "POST  made-up"),
      toProvider.some((r) => r.includes("marker")),
    ],
    [true, false]
  );
} finally {
  void provider.stop(true);
  void site.stop(true);
  await rm(dir, { force: true, recursive: true });
}
process.stdout.write(
  "sign-in CAPTCHA: held on a check page, between account and password, beside the form, as it is filled, and after the submit; solved by one press on its picture, each went on by itself with the password sent once, a code step after included; a stale press and one outside did nothing; a badge asked nothing; a wrong password read as one; no password reached the CAPTCHA company, and none of its frames or posts did once signed in\n"
);
