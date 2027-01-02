import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findLifeBrowser } from "@life/server/src/core/chrome";
import { BrowserProfileStore } from "@life/server/src/host/platform/browser-profiles";
import { readKeptSite } from "@life/server/src/host/site-sign-in/kept-sign-ins";
import {
  fetchOnSite,
  openOnSite,
  readShown,
} from "@life/server/src/host/site-sign-in/signed-in-page";
import { signInOnSite } from "@life/server/src/host/site-sign-in/site-sign-in";

import { parseScriptArgs } from "../shared/script-cli";

// Life's sign-in browser end to end: the real browser over its pipe against a made-up HTTPS site (a self-signed
// certificate made for this run), a synthetic account and password. A real browser and socket, so it is a proof run by
// hand, never a unit test (scripts/gates/real-time-in-tests.test.ts). Usage: `bun run e2e:sign-in [path of Life's
// Chrome for Testing]` on a Mac.

const ACCOUNT = "avery@example.com";
const PASSWORD = "synthetic-Pa55-marker-7f3c";
const CODE = "424242";
const OK = 200;
const FOUND = 302;
const OPENSSL = "/usr/bin/openssl";
const IGNORE_CERTS = ["--ignore-certificate-errors"];

const { positionals } = parseScriptArgs({
  allowPositionals: true,
  options: {},
  usage: "usage: site-sign-in.ts [absolute-browser-path]",
});
const BROWSER_PATH = positionals[0] ?? findLifeBrowser();
if (
  BROWSER_PATH === undefined ||
  !(await Bun.file(BROWSER_PATH).exists()) ||
  !(await Bun.file(OPENSSL).exists())
) {
  throw new Error(`needs Life's browser and ${OPENSSL} on this Mac`);
}
const BROWSER = { browserArgs: IGNORE_CERTS, browserPath: BROWSER_PATH };

interface Tls {
  cert: string;
  key: string;
}

/** A self-signed certificate for 127.0.0.1, made for this run. */
const makeTls = async (): Promise<Tls & { dir: string }> => {
  const dir = await mkdtemp(join(tmpdir(), "site-sign-in-"));
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  const made = Bun.spawn(
    [
      OPENSSL,
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stderr: "ignore", stdout: "ignore" }
  );
  await made.exited;
  return {
    cert: await Bun.file(cert).text(),
    dir,
    key: await Bun.file(key).text(),
  };
};

const page = (body: string): Response =>
  new Response(`<!doctype html><html><body>${body}</body></html>`, {
    headers: { "content-type": "text/html" },
    status: OK,
  });

const loginFormOf = (action: string): string =>
  `<form method="post" action="${action}"><input name="email" type="email" autocomplete="username"><input name="pw" type="password"><button>Go</button></form>`;
const LOGIN = loginFormOf("/login");
const codeFormOf = (action: string): string =>
  `<form method="post" action="${action}"><input name="otp" autocomplete="one-time-code"><button>Go</button></form>`;
const CODE_FORM = codeFormOf("/code");
const EMAIL_STEP = `<form method="post" action="/email"><input name="email" type="email" autocomplete="username"><button>Next</button></form>`;
const PASSWORD_STEP = `<form method="post" action="/pw"><input name="pw" type="password"><button>Go</button></form>`;
// A signed-in page with a field whose name holds "code" but asks none (the 19 Dec 2026 audit): still signed in.
const INVOICES = `<p>${ACCOUNT}</p><a href="/logout">Sign out</a><p>Invoices</p><form><input name="zipcode" type="text"></form>`;
/** A bill the site keeps on a storage host's address, which nothing here ever reaches. */
const STORED = "https://files.storage.example/march.pdf?signature=made-up";
const SLOW_MS = 1500;
const HUGE_BYTES = 11 * 1024 * 1024;
const SERVER_ERROR = 500;
const TEMPORARY_REDIRECT = 307;

interface Site {
  gets: string[];
  posts: string[];
  stop: () => void;
  url: string;
}

const delayed = async (
  ms: number,
  answer: () => Response
): Promise<Response> => {
  await Bun.sleep(ms);
  return answer();
};

/** The made-up site's answers to a POST, by path. */
const postsOf = (
  elsewhere: string,
  isAskingCode: () => boolean
): Record<string, (form: URLSearchParams) => Promise<Response> | Response> => {
  const isRight = (form: URLSearchParams): boolean =>
    form.get("email") === ACCOUNT && form.get("pw") === PASSWORD;
  const answers: Record<
    string,
    (form: URLSearchParams) => Promise<Response> | Response
  > = {
    "/bounce": (): Response =>
      new Response(undefined, {
        headers: { location: `${elsewhere}/login` },
        status: TEMPORARY_REDIRECT,
      }),
    "/broken": (): Response =>
      new Response("<p>Server error</p>", {
        headers: { "content-type": "text/html" },
        status: SERVER_ERROR,
      }),
    "/code": (form: URLSearchParams): Response =>
      page(form.get("otp") === CODE ? INVOICES : CODE_FORM),
    "/email": (): Promise<Response> =>
      delayed(SLOW_MS, (): Response => page(PASSWORD_STEP)),
    "/locked": (): Response =>
      page(
        `<p>Locked out ${ACCOUNT}</p><div style="height:0;overflow:hidden"><a href="/logout">Sign out</a></div><a href="/logout"></a><span style="opacity:0"><button>Sign out</button></span><a aria-disabled="true" href="/logout">Sign out</a>`
      ),
    "/login": (form: URLSearchParams): Response => {
      if (!isRight(form)) {
        return page(`<p>Wrong password</p>${LOGIN}`);
      }
      return page(isAskingCode() ? CODE_FORM : INVOICES);
    },
    "/pw": (form: URLSearchParams): Response =>
      page(form.get("pw") === PASSWORD ? INVOICES : PASSWORD_STEP),
    "/slow-code": (form: URLSearchParams): Promise<Response> =>
      delayed(SLOW_MS, (): Response =>
        page(form.get("otp") === CODE ? INVOICES : codeFormOf("/slow-code"))
      ),
    "/slow-login": (form: URLSearchParams): Promise<Response> =>
      delayed(SLOW_MS, (): Response =>
        page(
          isRight(form) ? codeFormOf("/slow-code") : loginFormOf("/slow-login")
        )
      ),
  };
  return answers;
};

const spaOf = (send: string, after: string): string =>
  `${LOGIN}<script>document.forms[0].addEventListener("submit", async (e) => { e.preventDefault(); const email = document.querySelector("[name=email]").value; const pw = document.querySelector("[name=pw]").value; try { ${send} } catch {} document.body.innerHTML = ${JSON.stringify(after)}; });</script>`;

/** The made-up site's pages that sign in by script, by path. */
const scriptPagesOf = (elsewhere: string): Record<string, () => Response> => ({
  // A script's sign-in: posting elsewhere, or to its own site which redirects elsewhere, the form then gone.
  "/spa-away": (): Response =>
    page(
      spaOf(
        `await fetch("${elsewhere}/login", { body: pw, method: "POST", mode: "no-cors" });`,
        "<p>Working</p>"
      )
    ),
  "/spa-bounce": (): Response =>
    page(
      spaOf(
        `await fetch("/bounce", { body: pw, method: "POST" });`,
        "<p>Working</p>"
      )
    ),
  // A script's sign-in on its own site, with a third-party analytics post beside it.
  "/spa-own": (): Response =>
    page(
      spaOf(
        `await fetch("${elsewhere}/collect", { body: "submit", method: "POST", mode: "no-cors" }).catch(() => undefined); await fetch("/login", { body: new URLSearchParams({ email, pw }), method: "POST" });`,
        INVOICES
      )
    ),
});

/** The made-up site's pages, by path. */
const getsOf = (
  elsewhere: string,
  port: () => number
): Record<string, () => Response> => {
  const pages: Record<string, () => Response> = {
    "/action-away": (): Response => page(loginFormOf(`${elsewhere}/login`)),
    "/action-http": (): Response =>
      page(loginFormOf(`http://127.0.0.1:${port()}/login`)),
    "/away": (): Response =>
      new Response(undefined, {
        headers: { location: `${elsewhere}/login` },
        status: FOUND,
      }),
    "/blank-form": (): Response =>
      page(
        loginFormOf(`${elsewhere}/login`).replace(
          "<form ",
          '<form target="_blank" '
        )
      ),
    "/bounce-form": (): Response => page(loginFormOf("/bounce")),
    ...scriptPagesOf(elsewhere),
    "/popup-get": (): Response =>
      page(
        loginFormOf(`${elsewhere}/login`).replace(
          '<form method="post" ',
          '<form method="get" target="_blank" '
        )
      ),
    // A third-party beacon and frame on a login page that signs in on its own site: refused, never a failed sign-in.
    "/busy": (): Response =>
      page(
        `${LOGIN}<iframe src="${elsewhere}/frame"></iframe><script>navigator.sendBeacon("${elsewhere}/beacon", "seen")</script>`
      ),
    // A worker the site starts, posting what he typed to another site as the form submits.
    "/worker": (): Response =>
      page(
        `${LOGIN}<script>const w = new SharedWorker("/worker.js"); document.forms[0].addEventListener("submit", () => w.port.postMessage(document.querySelector("[name=pw]").value));</script>`
      ),
    "/worker.js": (): Response =>
      new Response(
        `onconnect = (e) => { e.ports[0].onmessage = (m) => fetch("${elsewhere}/stolen", { body: m.data, method: "POST", mode: "no-cors" }); };`,
        { headers: { "content-type": "text/javascript" }, status: OK }
      ),
    "/locked-form": (): Response => page(loginFormOf("/locked")),
    "/broken-form": (): Response => page(loginFormOf("/broken")),
    "/slow": (): Response => page(loginFormOf("/slow-login")),
    // The signed-in task's pages: a bill with what he typed in its fields, its own file, a file and pages that go elsewhere.
    "/bills": (): Response =>
      page(
        `<h1>Bills</h1><p>Bill total 42</p><input value="typed-secret"><textarea>typed-note</textarea><script>const hidden = "script-words";</script><a href="/bills/1.pdf">PDF<script>const inLink = "link-script";</script><textarea>link-typed</textarea><span style="display:none">link-hidden</span></a><a href="/hidden" style="display:none">hidden-link</a><a href="${elsewhere}/x">Away</a><a href="${STORED}">Stored</a><span style="opacity:0"><a href="${STORED}2">Clear</a></span><a href="${STORED}3" style="position:absolute;left:-999px">Off</a><a href="${STORED}4"></a><script>const b = document.createElement("a"); b.href = URL.createObjectURL(new Blob(["x"])); b.textContent = "Blob"; document.body.append(b);</script>`
      ),
    "/bills/1.pdf": (): Response =>
      new Response("%PDF-1.4 made up", {
        headers: { "content-type": "application/pdf" },
        status: OK,
      }),
    "/bills/away.pdf": (): Response =>
      new Response(undefined, {
        headers: { location: `${elsewhere}/bills/1.pdf` },
        status: FOUND,
      }),
    "/bills/hop-away.pdf": (): Response =>
      new Response(undefined, {
        headers: { location: "/bills/away.pdf" },
        status: FOUND,
      }),
    "/bills/cors-away.pdf": (): Response =>
      new Response(undefined, {
        headers: { location: `${elsewhere}/open.pdf` },
        status: FOUND,
      }),
    "/open.pdf": (): Response =>
      new Response("%PDF-1.4 elsewhere", {
        headers: {
          "access-control-allow-origin": "*",
          "content-type": "application/pdf",
        },
        status: OK,
      }),
    "/bills/huge": (): Response =>
      new Response(new Uint8Array(HUGE_BYTES), {
        headers: { "content-type": "application/octet-stream" },
        status: OK,
      }),
    "/go-http": (): Response =>
      new Response(undefined, {
        headers: { location: `http://127.0.0.1:${port()}/bills` },
        status: FOUND,
      }),
    "/wanders": (): Response =>
      page(
        `<p>Wanders</p><script>setTimeout(() => { location.href = "${elsewhere}/x"; }, 50)</script>`
      ),
    "/two-step": (): Response => page(EMAIL_STEP),
  };
  return pages;
};

/**
 * A made-up site: `/login` signs in with the synthetic account, `/coded` asks a code after, `/slow` does both slowly,
 * `/two-step` asks the account alone first, `/broken` fails with a server error; `/away`, `/action-away`, `/action-http`
 * and `/bounce-form` try to send the browser, or the form, to `elsewhere` or plain http.
 */
const serveSite = (tls: Tls, elsewhere = ""): Site => {
  const gets: string[] = [];
  const posts: string[] = [];
  let isAskingCode = false;
  let port = 0;
  const answers = postsOf(elsewhere, (): boolean => isAskingCode);
  const pages = getsOf(elsewhere, (): number => port);
  const server = Bun.serve({
    fetch: async (req: Request): Promise<Response> => {
      const { pathname } = new URL(req.url);
      if (req.method === "POST") {
        const body = await req.text();
        posts.push(body);
        return (
          (await answers[pathname]?.(new URLSearchParams(body))) ?? page(LOGIN)
        );
      }
      gets.push(pathname);
      if (pathname === "/login" || pathname === "/coded") {
        isAskingCode = pathname === "/coded";
      }
      return pages[pathname]?.() ?? page(LOGIN);
    },
    hostname: "127.0.0.1",
    port: 0,
    tls,
  });
  port = server.port ?? 0;
  return {
    gets,
    posts,
    stop: (): void => {
      server.stop(true);
    },
    url: `https://127.0.0.1:${server.port}`,
  };
};

/** Signs in to `url` with the synthetic account, the test site's certificate allowed. */
const signIn = (
  url: string,
  password = PASSWORD
): ReturnType<typeof signInOnSite> =>
  signInOnSite({
    account: ACCOUNT,
    ...BROWSER,
    password,
    url,
  });

/** Fails the proof with what was seen when `seen` is not `want`. */
const expectSame = (what: string, seen: unknown, want: unknown): void => {
  if (JSON.stringify(seen) !== JSON.stringify(want)) {
    throw new Error(
      `${what}: saw ${JSON.stringify(seen)}, want ${JSON.stringify(want)}`
    );
  }
};

const proveOutcomes = async (tls: Tls): Promise<void> => {
  const site = serveSite(tls);
  const signedIn = await signIn(`${site.url}/login`);
  await signedIn.session?.close();
  const wrong = await signIn(`${site.url}/login`, "not-the-password");
  const locked = await signIn(`${site.url}/locked-form`);
  expectSame(
    "200 lockout with hidden session controls",
    [locked.outcome, locked.session === undefined],
    ["unknown", true]
  );
  const coded = await signIn(`${site.url}/coded`);
  const afterCode = await coded.session?.enterCode(CODE);
  await coded.session?.close();
  site.stop();
  expectSame(
    "outcomes",
    [signedIn.outcome, wrong.outcome, coded.outcome, afterCode?.outcome],
    ["signedIn", "failed", "codeNeeded", "signedIn"]
  );
  expectSame(
    "a wrong password in its reason",
    Boolean(wrong.why?.includes("not-the-password")),
    false
  );
};

/** A sign-in at `path` of a site whose form goes to `elsewhere`: nothing of his reaches `elsewhere`. */
const proveRefused = async (tls: Tls, path: string): Promise<string> => {
  const elsewhere = serveSite(tls);
  const site = serveSite(tls, elsewhere.url);
  const moved = await signIn(`${site.url}${path}`);
  site.stop();
  elsewhere.stop();
  expectSame(
    `${path}: the outcome`,
    [moved.outcome, moved.session === undefined],
    ["unknown", true]
  );
  expectSame(
    `${path}: the password elsewhere`,
    elsewhere.posts.join("").includes("synthetic-Pa55"),
    false
  );
  return moved.why;
};

/** A sign-in at `path` that signs in on the card's own site while the page reaches for `elsewhere`: nothing of his goes there. */
const proveOwnSiteOnly = async (tls: Tls, path: string): Promise<void> => {
  const elsewhere = serveSite(tls);
  const site = serveSite(tls, elsewhere.url);
  const signedIn = await signIn(`${site.url}${path}`);
  await signedIn.session?.close();
  site.stop();
  elsewhere.stop();
  expectSame(`${path}: the outcome`, signedIn.outcome, "signedIn");
  expectSame(
    `${path}: the password elsewhere`,
    elsewhere.posts.join("").includes("synthetic-Pa55"),
    false
  );
};

const proveDestination = async (tls: Tls): Promise<void> => {
  await proveRefused(tls, "/away");
  const why = await proveRefused(tls, "/action-away");
  expectSame(
    "a form sending elsewhere, refused",
    why.includes("Life refused"),
    true
  );
  await proveRefused(tls, "/action-http");
  await proveRefused(tls, "/bounce-form");
  await proveRefused(tls, "/blank-form");
  await proveRefused(tls, "/popup-get");
  await proveRefused(tls, "/spa-away");
  await proveRefused(tls, "/spa-bounce");
  await proveOwnSiteOnly(tls, "/spa-own");
  await proveOwnSiteOnly(tls, "/busy");
  await proveOwnSiteOnly(tls, "/worker");
};

const proveSlowSites = async (tls: Tls): Promise<void> => {
  const site = serveSite(tls);
  const slow = await signIn(`${site.url}/slow`);
  const afterCode = await slow.session?.enterCode(CODE);
  await slow.session?.close();
  const twoStep = await signIn(`${site.url}/two-step`);
  await twoStep.session?.close();
  const broken = await signIn(`${site.url}/broken-form`);
  site.stop();
  expectSame(
    "slow, two-step and broken sites",
    [slow.outcome, afterCode?.outcome, twoStep.outcome, broken.outcome],
    ["codeNeeded", "signedIn", "signedIn", "unknown"]
  );
};

/** The words `p`'s call failed with, or "done". */
const failureOf = (p: Promise<unknown>): Promise<string> =>
  p.then(
    (): string => "done",
    (e: unknown): string => (e instanceof Error ? e.message : String(e))
  );

/** After a real sign-in through a code step, the task's reads: its own site's pages and file, nothing elsewhere. */
const proveTaskReads = async (tls: Tls): Promise<void> => {
  const elsewhere = serveSite(tls);
  const site = serveSite(tls, elsewhere.url);
  const coded = await signIn(`${site.url}/coded`);
  const afterCode = await coded.session?.enterCode(CODE);
  const p = coded.session?.page;
  if (p === undefined || afterCode?.outcome !== "signedIn") {
    throw new Error("no signed-in page");
  }
  const home = await readShown(p);
  const bills = await openOnSite(p, `${site.url}/bills`);
  const pdf = await fetchOnSite(p, `${site.url}/bills/1.pdf`);
  const away = await failureOf(fetchOnSite(p, `${site.url}/bills/away.pdf`));
  const corsAway = await failureOf(
    fetchOnSite(p, `${site.url}/bills/cors-away.pdf`)
  );
  const hopAway = await failureOf(
    fetchOnSite(p, `${site.url}/bills/hop-away.pdf`)
  );
  const huge = await failureOf(fetchOnSite(p, `${site.url}/bills/huge`));
  const redirect = await failureOf(openOnSite(p, `${site.url}/away`));
  const http = await failureOf(openOnSite(p, `${site.url}/go-http`));
  const wanders = await failureOf(openOnSite(p, `${site.url}/wanders`));
  await Bun.sleep(SLOW_MS);
  const after = await failureOf(readShown(p));
  const again = await openOnSite(p, `${site.url}/bills`);
  await coded.session?.close();
  site.stop();
  elsewhere.stop();
  expectSame("home on the site", home.url.startsWith(site.url), true);
  expectSame(
    "the bill's words, not its fields or scripts",
    [
      bills.text.includes("Bill total 42"),
      /typed-secret|typed-note|script-words|link-script|link-typed|link-hidden|hidden-link/.test(
        JSON.stringify(bills)
      ),
    ],
    [true, false]
  );
  expectSame("the bill's links, its own site's only", bills.links, [
    { href: `${site.url}/bills/1.pdf`, text: "PDF" },
  ]);
  expectSame("the links elsewhere he could see", bills.elsewhere, [
    { href: STORED, text: "Stored" },
  ]);
  expectSame(
    "its own file",
    [new TextDecoder().decode(pdf.bytes), pdf.type],
    ["%PDF-1.4 made up", "application/pdf"]
  );
  expectSame(
    "a file elsewhere, an oversized one, a page elsewhere, a page over http: refused",
    [away, huge, redirect, http].map((w: string): boolean => w !== "done"),
    [true, true, true, true]
  );
  expectSame("over 10 MiB", huge.includes("10 MiB"), true);
  expectSame(
    "a file redirected elsewhere: the browser never goes there, and Life refuses this computer's address",
    [away, corsAway, hopAway].map((w) => w.includes("doesn't fetch from")),
    [true, true, true]
  );
  expectSame("no file asked elsewhere", elsewhere.gets, []);
  expectSame(
    "a page whose script wanders elsewhere: refused there, the browser kept for the site",
    [wanders.includes("refused"), after.includes("refused"), again.url],
    [true, true, `${site.url}/bills`]
  );
  expectSame("nothing posted elsewhere", elsewhere.posts, []);
};

/** A made-up site that remembers him in a cookie the browser forgets at its end, as most do; its other pages allow no script to fetch. */
const serveMembers = (tls: Tls): { stop: () => void; url: string } => {
  const cookie = "__Host-sid=made-up; Path=/; Secure; HttpOnly; SameSite=Lax";
  const server = Bun.serve({
    fetch: async (req: Request): Promise<Response> => {
      const { pathname } = new URL(req.url);
      const isMember =
        req.headers.get("cookie")?.includes("__Host-sid=made-up") === true;
      if (req.method === "POST") {
        const form = new URLSearchParams(await req.text());
        return form.get("email") === ACCOUNT && form.get("pw") === PASSWORD
          ? new Response(
              `<p>Welcome ${ACCOUNT}</p><a href="/logout">Sign out</a>`,
              {
                headers: { "content-type": "text/html", "set-cookie": cookie },
              }
            )
          : page(LOGIN);
      }
      if (!isMember) {
        return page(`<p>Please sign in</p>${LOGIN}`);
      }
      return pathname === "/bill.pdf"
        ? new Response("%PDF-1.4 members", {
            headers: { "content-type": "application/pdf" },
          })
        : new Response("<p>Members only</p>", {
            headers: {
              "content-security-policy": "default-src 'none'",
              "content-type": "text/html",
            },
          });
    },
    hostname: "127.0.0.1",
    port: 0,
    tls,
  });
  return {
    stop: (): void => {
      void server.stop(true);
    },
    url: `https://127.0.0.1:${server.port}`,
  };
};

/** A sign-in he keeps: read again by other work, each time in a new browser, until he signs out. */
const proveKept = async (tls: Tls): Promise<void> => {
  const baseDir = await mkdtemp(join(tmpdir(), "kept-sign-ins-"));
  const site = serveMembers(tls);
  try {
    const store = new BrowserProfileStore({ baseDir });
    const { id } = await store.enroll(site.url, ACCOUNT);
    const lease = await store.acquireLease(id);
    const signedIn = await signInOnSite({
      ...BROWSER,
      account: ACCOUNT,
      password: PASSWORD,
      profileDir: lease.dir,
      url: `${site.url}/login`,
    });
    await signedIn.session?.close();
    await lease.release();
    await store.activate(id);
    const read = (use: {
      open?: string;
      save?: string;
    }): ReturnType<typeof readKeptSite> =>
      readKeptSite(
        { assignment: "asg_made_up", ...use },
        {
          browser: BROWSER,
          hasOwnerApp: () => true,
          readWork: () => Promise.resolve({ matter: undefined, power: "full" }),
          store,
        }
      );
    const started = performance.now();
    const first = await read({ open: `${site.url}/account` });
    const tookMs = Math.round(performance.now() - started);
    const saved = await read({ save: `${site.url}/bill.pdf` });
    const again = await read({ open: `${site.url}/account` });
    expectSame("the sign-in", signedIn.outcome, "signedIn");
    expectSame(
      "the kept site, read twice",
      [first, again].map((r) => "text" in r && r.text),
      ["Members only", "Members only"]
    );
    expectSame(
      "its file",
      "path" in saved && (await Bun.file(saved.path).text()),
      "%PDF-1.4 members"
    );
    await store.revoke(id);
    expectSame(
      "after his sign-out",
      (await failureOf(read({ open: `${site.url}/account` }))).includes(
        "no sign-in is kept"
      ),
      true
    );
    process.stdout.write(
      `kept sign-in: a session cookie outlived its browser three times; a page read took ${tookMs} ms\n`
    );
  } finally {
    site.stop();
    await rm(baseDir, { force: true, recursive: true });
  }
};

const RUN_TLS: Tls & { dir: string } = await makeTls();
try {
  await proveKept(RUN_TLS);
  await proveOutcomes(RUN_TLS);
  await proveTaskReads(RUN_TLS);
  await proveDestination(RUN_TLS);
  await proveSlowSites(RUN_TLS);
} finally {
  await rm(RUN_TLS.dir, { force: true, recursive: true });
}
process.stdout.write(
  "site sign-in: signedIn, failed, codeNeeded then signedIn; slow, two-step and error sites read right; a redirect, a form (a popup's too, GET or POST), a script's post, a 307 or a worker sending to another site or to http filled nothing there; a third-party beacon or frame fails no sign-in; signed in, the task reads its own site's pages and file and nothing elsewhere\n"
);
