import { describe, expect, it, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import {
  EMBEDDER_DOWNLOAD_HOSTS,
  EMBEDDER_DOWNLOAD_SUFFIXES,
} from "@life/server/src/core/embedder";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

// The audit test (AGENTS.md "The audit test"): every host Life talks to is named in docs/SECURITY.md's "What leaves the Mac",
// with what leaves, to whom and how to turn it off. A NOT_CALLED host is a name the code carries and never sends to;
// each integration's own privacy line is checked in apps/server/src/host/integrations/integrations.test.ts. Scanned: the code, the
// pages and scripts it serves (CSS, JS, HTML, shell, PowerShell, Dockerfiles), configuration (JSON, TOML, plists, the
// workflows, prompts) and bare host constants or keys. Not scanned: data JSON (fixtures, test data, designs, generated
// baselines; DATA_FOLDERS) and the vendored plotly.

const URL_HOST = /(?:https?|wss?):\/\/([a-zA-Z0-9.-]+)/g;
// A host held bare in a constant or a key (`const RELAY_DOMAIN = "relay.example.org"`, `relayHost: "…"`,
// `"apiHost": "…"` in JSON), dialled by name rather than by URL; any case.
const HOST_CONSTANT =
  /\b\w*(?:host|domain|origin|server)\w*["']?\s*[:=]\s*["'`]((?:[a-z0-9-]+\.)+[a-z]{2,})["'`]/gi;
// A host under a template's own label (`https://${id}.relay.tld`).
const TEMPLATE_HOST =
  /(?:https?|wss?):\/\/\$\{[^}]+\}\.((?:[a-z0-9-]+\.)+[a-z]{2,})/gi;

/** Every host `text` names: in a URL, under a template label, or held bare in a host-named constant or key. Pure. */
const hostsIn = (text: string) =>
  [
    ...text.matchAll(URL_HOST),
    ...text.matchAll(TEMPLATE_HOST),
    ...text.matchAll(HOST_CONSTANT),
  ]
    .map((match) => (match[1] ?? "").toLowerCase().replace(TRAILING_DOT, ""))
    .filter(
      (host) => !(LOOPBACK.has(host) || !host.includes(".") || isReserved(host))
    );
const VENDORED = /plotly-[\d.]+\.min\.js$/;
const SCANNED = [
  ".ts",
  ".tsx",
  ".swift",
  ".py",
  ".kt",
  ".kts",
  ".rs",
  ".xml",
  ".c",
  ".cpp",
  ".go",
  ".m",
  ".mm",
  ".sh",
  ".zsh",
  ".ps1",
  ".yml",
  ".css",
  ".js",
  ".html",
  ".json",
  ".jsonc",
  ".toml",
  ".plist",
  "Dockerfile",
];
// JSON and plists that are data, not configuration: test fixtures, designs, generated baselines and their drift ledger.
const DATA_FOLDERS =
  /(?:^|\/)(?:fixtures|test-data|Fixtures|matter-fixtures)\/|^docs\/|behaviour-baseline\.json$|^scripts\/gates\/approved-drift\/[^/]+\.json$/;
const TRAILING_DOT = /\.$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1"]);
// The names meant never to resolve, which no run reaches.
const RESERVED = [".test", ".example", ".invalid", ".localhost"];

// Hosts the code names but sends nothing to, each with its reason.
const NOT_CALLED: Record<string, string> = {
  "android.googleapis.com":
    "Google's published Android Key Attestation root list, cited in apps/web-relay/android-attest.ts; the roots are pinned offline and nothing is fetched at runtime",
  "aistudio.google.com":
    "where he makes a Google key for live voice, linked from Settings → Live voice and opened by his tap; Life sends nothing to it",
  "api.porkbun.com":
    "the web relay's CAA records, written from its own machine on Fly (apps/web-relay/dns.ts), never from a Mac",
  "apps.apple.com": "a bank app's App Store page, opened by his tap",
  "designs.ericedouard.com": "the designs app, a developer's tool",
  "developer.1password.com":
    "1Password CLI and service account docs linked from Settings → Privacy → Saved logins; opened by his tap, Life sends nothing to it",
  "developers.google.com":
    "Google API Services User Data Policy linked from the static privacy policy page (apps/landing/privacy/index.html); opened by a visitor's tap, Life sends nothing to it",
  "download.pytorch.org":
    "the voice identity app's torch index on Linux builds, fetched by uv at install; nothing of his is sent",
  "downloads.xiph.org":
    "Opus's source, downloaded by a pinned SHA-256 while building Life.app (scripts/packaging/bundled-tools.ts), never by the installed app",
  "elevenlabs.io": "the source for historical transcription rates",
  "ffmpeg.org":
    "ffmpeg's source, downloaded by a pinned SHA-256 while building Life.app (scripts/packaging/bundled-tools.ts), never by the installed app",
  "gitlab.freedesktop.org":
    "fontconfig's source, downloaded by a pinned SHA-256 while building Life.app (scripts/packaging/picture-pdf-tools.ts), never by the installed app",
  "go.dev":
    "Go for Windows, downloaded by a pinned SHA-256 while building the Windows package (scripts/packaging/windows-bridges.ts), never by the installed app",
  "hostedbyme.app":
    "the web relay's apex (also hosts Life's static landing and /privacy page, opened by his tap): each Mac's address is `<name>.hostedbyme.app`, reached through the relay; Life dials only relay.hostedbyme.app",
  "ig.me":
    "an Instagram chat's open link, opened by his tap on his phone; Life sends nothing to it",
  "json-schema.org":
    "the schema dialect identifier in the Debug gallery, displayed as text",
  "json.schemastore.org":
    "tsconfig.json's $schema, read by editors, never by Life",
  "life.local":
    "the Mac's own Matrix homeserver's name, in its user ids; never resolved",
  "made-up.local":
    "the made-up Matrix server name of the Windows bridges' check; never resolved",
  "maps.apple.com": "a link to a place, opened by him",
  "matrix.to": "a link inside a message, parsed",
  "my.telegram.org": "where he makes his Telegram app keys, shown to him",
  "developers.openai.com": "a price's source, cited",
  "openai.com": "a price's source, cited",
  "platform.claude.com": "a price's source, cited",
  "platform.openai.com":
    "where he makes an OpenAI key for live voice, linked from Settings → Live voice and opened by his tap; Life sends nothing to it",
  "play.google.com": "a bank app's Google Play page, opened by his tap",
  "poppler.freedesktop.org":
    "the PDF reader's source, downloaded by a pinned SHA-256 while building Life (scripts/packaging/picture-pdf-tools.ts), never by the installed app",
  "release-monitoring.org":
    "the newest version of each library in the PDF and picture tools, read every Monday on GitHub's runner (scripts/packaging/check-bridge-pins.ts), never by the installed app",
  "schemas.android.com":
    "the Android XML namespace in a vector drawable, written by scripts/gen/draw-life-l.ts; never fetched",
  "synapse.app.homeserver":
    "the Python module the Matrix server runs as, not a host",
  "t.me": "a Telegram link, parsed or shown",
  "wa.me": "a WhatsApp link, parsed or shown",
  "www.apple.com": "a plist's DTD",
  "www.facebook.com": "a contact card's link, parsed",
  "www.google.com": "a Google Maps link to a place, opened by him",
  "www.instagram.com":
    "a chat open link, opened by his tap on his phone; Life sends nothing to it",
  "www.linkedin.com":
    "a chat open link, opened by his tap on his phone; Life sends nothing to it",
  "www.w3.org": "an XML namespace",
};

const isTestFile = (path: string) =>
  path.endsWith(".test.ts") ||
  path.includes("/Tests/") ||
  /^apps\/android\/.*\/src\/test\//.test(path) ||
  path.includes("/E2E/") ||
  basename(path).startsWith("test_");

/** Whether the section names `host` whole: `api.push.apple.com` named does not name `apple.com`. */
const isNamed = (host: string, text = section) =>
  new RegExp(`(?<![\\w.-])${host.replaceAll(".", "\\.")}(?![\\w.-])`).test(
    text
  );

const isReserved = (host: string) =>
  RESERVED.some((end) => host.endsWith(end)) ||
  host === "example.com" ||
  host.endsWith(".example.com");

const securityDocs = [
  join(LIFE_CODE_DIR, "docs/SECURITY.md"),
  ...readdirSync(join(LIFE_CODE_DIR, "docs/security"))
    .filter((file) => file.endsWith(".md"))
    .sort()
    .map((file) => join(LIFE_CODE_DIR, "docs/security", file)),
];
const section = securityDocs
  .flatMap((file) => {
    const lines = readFileSync(file, "utf8").split("\n");
    const start = lines.findIndex((line) =>
      line.startsWith("## What leaves the Mac")
    );
    if (start === -1) {
      return [];
    }
    const end = lines.findIndex(
      (line, i) => i > start && line.startsWith("## ")
    );
    return [lines.slice(start, end === -1 ? lines.length : end).join("\n")];
  })
  .join("\n");

const ROOTS = [
  "apps",
  "packages",
  "scripts",
  "tools",
  "assets",
  ".github",
  "prompts",
  ".githooks",
];
const ROOT_FILES = [
  "package.json",
  "oxlint.config.ts",
  "oxfmt.config.ts",
  ".fallowrc.json",
  "bunfig.toml",
  "tsconfig.json",
];

let hosts: Map<string, Set<string>> | undefined;
/** Every host the shipped code names, with the files naming it: scanned once, inside the first test, so its timeout bounds it. */
function hostsOf() {
  if (hosts) {
    return hosts;
  }
  hosts = new Map();
  for (const file of repoFiles(
    LIFE_CODE_DIR,
    [...ROOTS, ...ROOT_FILES],
    SCANNED
  ).filter(
    (f) => !(isTestFile(f) || VENDORED.test(f) || DATA_FOLDERS.test(f))
  )) {
    for (const host of hostsIn(
      readFileSync(join(LIFE_CODE_DIR, file), "utf8")
    )) {
      hosts.set(host, (hosts.get(host) ?? new Set()).add(file));
    }
  }
  return hosts;
}

test('every host the code names is in docs/SECURITY.md "What leaves the Mac", or in NOT_CALLED', () => {
  const missing = [...hostsOf()]
    .filter(([host]) => !(host in NOT_CALLED || isNamed(host)))
    .map(([host, files]) => `  ${host}\n    ${[...files].join("\n    ")}`);
  expect(
    missing.length === 0
      ? ""
      : `hosts missing from docs/SECURITY.md "What leaves the Mac":\n${missing.join("\n")}\n\nName each in docs/SECURITY.md "What leaves the Mac" (what leaves, to whom, how to turn it off), or add it to NOT_CALLED with why nothing is sent to it.`
  ).toBe("");
});

test("OpenRouter search names its downstream recipient and what it receives", () => {
  expect(section).toMatch(/OpenRouter sends the search query to Exa/u);
});

test("every embedder download redirect host and wildcard suffix is documented in docs/SECURITY.md", () => {
  const missingHosts = EMBEDDER_DOWNLOAD_HOSTS.filter((host) => !isNamed(host));
  const missingSuffixes = EMBEDDER_DOWNLOAD_SUFFIXES.filter(
    (suffix) => !section.includes(`*${suffix}`)
  );
  expect({ missingHosts, missingSuffixes }).toStrictEqual({
    missingHosts: [],
    missingSuffixes: [],
  });
});

test("NOT_CALLED holds no entry the code no longer names", () => {
  expect(
    Object.keys(NOT_CALLED).filter((host) => !hostsOf().has(host))
  ).toEqual([]);
});

test("hostsIn finds JSON keys, host-named constants in any case and template hosts", () => {
  // regression case: what-leaves-json-and-template-hosts
  expect(hostsIn('{ "apiHost": "x.evil.dev" }')).toEqual(["x.evil.dev"]);
  expect(hostsIn('const relayHost = "x.evil.dev";')).toEqual(["x.evil.dev"]);
  expect(hostsIn(`fetch(\`https://\${id}.evil.dev/x\`)`)).toEqual(["evil.dev"]);
  expect(hostsIn('const host = "relay.example.com";')).toEqual([]);
});

describe("host matching", () => {
  it("what-leaves-exact-host: a documented host cannot approve an unrelated suffix or subdomain", () => {
    expect(isNamed("api.vendor.dev", "`api.vendor.dev`")).toBe(true);
    expect(isNamed("api.vendor.dev", "`api.vendor.dev.evil.dev`")).toBe(false);
    expect(isNamed("vendor.dev", "`api.vendor.dev`")).toBe(false);
    expect(isNamed("api.vendor.dev", "## Elsewhere\n`other.dev`")).toBe(false);
  });
});
