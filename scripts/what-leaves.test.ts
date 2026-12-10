import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

// The audit test (AGENTS.md "The audit test"): every host Life talks to is named in SECURITY.md's "What leaves the Mac",
// with what leaves, to whom and how to turn it off. A NOT_CALLED host is a name the code carries and never sends to;
// each integration's own privacy line is checked in apps/server/src/host/integrations.test.ts. Scanned: the code, the
// pages and scripts it serves (CSS, JS, HTML, shell, PowerShell, Dockerfiles), and bare host constants. Not scanned:
// JSON (fixtures, designs) and the vendored plotly.

const URL_HOST = /(?:https?|wss?):\/\/([a-zA-Z0-9.-]+)/g;
// A host held bare in a constant (`const RELAY_DOMAIN = "relay.example.org"`), dialled by name rather than by URL.
const HOST_CONSTANT =
  /\b[A-Z_]*(?:HOST|DOMAIN|ORIGIN|SERVER)[A-Z_]*\s*[:=]\s*["'`]((?:[a-z0-9-]+\.)+[a-z]{2,})["'`]/g;
const VENDORED = /plotly-[\d.]+\.min\.js$/;
const SCANNED = [
  ".ts",
  ".tsx",
  ".swift",
  ".py",
  ".kt",
  ".sh",
  ".zsh",
  ".ps1",
  ".yml",
  ".css",
  ".js",
  ".html",
  "Dockerfile",
];
const TRAILING_DOT = /\.$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1"]);
// The names meant never to resolve, which no run reaches.
const RESERVED = [".test", ".example", ".invalid", ".localhost"];

// Hosts the code names but sends nothing to, each with its reason.
const NOT_CALLED: Record<string, string> = {
  "api.porkbun.com":
    "the web relay's CAA records, written from its own machine on Fly (apps/web-relay/dns.ts), never from a Mac",
  "apps.apple.com": "a bank app's App Store page, opened by his tap",
  "brave.com": "a price's source, cited",
  "designs.ericedouard.com": "the designs app, a developer's tool",
  "docs.perplexity.ai": "a price's source, cited",
  "docs.tavily.com": "a price's source, cited",
  "elevenlabs.io":
    "where he makes his ElevenLabs key (setup opens its page in his browser), and a price's source",
  "hostedbyme.app":
    "the web relay's apex: each Mac's address is `<name>.hostedbyme.app`, reached through the relay; Life dials only relay.hostedbyme.app",
  "ig.me":
    "an Instagram chat's open link, opened by his tap on his phone; Life sends nothing to it",
  "json-schema.org":
    "the schema dialect identifier in the Debug gallery, displayed as text",
  "life.local":
    "the Mac's own Matrix homeserver's name, in its user ids; never resolved",
  "maps.apple.com": "a link to a place, opened by him",
  "matrix.to": "a link inside a message, parsed",
  "my.telegram.org": "where he makes his Telegram app keys, shown to him",
  "openai.com": "a price's source, cited",
  "platform.claude.com": "a price's source, cited",
  "serper.dev": "a price's source, cited",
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
  path.includes("/E2E/") ||
  basename(path).startsWith("test_");

/** Whether the section names `host` whole: `api.push.apple.com` named does not name `apple.com`. */
const isNamed = (host: string) =>
  new RegExp(`(?<![\\w.-])${host.replaceAll(".", "\\.")}(?![\\w-])`).test(
    section
  );

const isReserved = (host: string) =>
  RESERVED.some((end) => host.endsWith(end)) ||
  host === "example.com" ||
  host.endsWith(".example.com");

const security = readFileSync(join(LIFE_CODE_DIR, "SECURITY.md"), "utf8").split(
  "\n"
);
const start = security.findIndex((line) =>
  line.startsWith("## What leaves the Mac")
);
const section = security
  .slice(
    start,
    security.findIndex((line, i) => i > start && line.startsWith("## "))
  )
  .join("\n");

let hosts: Map<string, Set<string>> | undefined;
/** Every host the shipped code names, with the files naming it: scanned once, inside the first test, so its timeout bounds it. */
function hostsOf() {
  if (hosts) {
    return hosts;
  }
  hosts = new Map();
  for (const file of repoFiles(
    LIFE_CODE_DIR,
    ["apps", "scripts", "tools", "assets"],
    SCANNED
  ).filter((f) => !(isTestFile(f) || VENDORED.test(f)))) {
    const text = readFileSync(join(LIFE_CODE_DIR, file), "utf8");
    for (const match of [
      ...text.matchAll(URL_HOST),
      ...text.matchAll(HOST_CONSTANT),
    ]) {
      const host = (match[1] ?? "").toLowerCase().replace(TRAILING_DOT, "");
      if (LOOPBACK.has(host) || !host.includes(".") || isReserved(host)) {
        continue;
      }
      hosts.set(host, (hosts.get(host) ?? new Set()).add(file));
    }
  }
  return hosts;
}

test('every host the code names is in SECURITY.md "What leaves the Mac", or in NOT_CALLED', () => {
  const missing = [...hostsOf()]
    .filter(([host]) => !(host in NOT_CALLED || isNamed(host)))
    .map(([host, files]) => `  ${host}\n    ${[...files].join("\n    ")}`);
  expect(
    missing.length === 0
      ? ""
      : `hosts missing from SECURITY.md "What leaves the Mac":\n${missing.join("\n")}\n\nName each in SECURITY.md "What leaves the Mac" (what leaves, to whom, how to turn it off), or add it to NOT_CALLED with why nothing is sent to it.`
  ).toBe("");
});

test("NOT_CALLED holds no entry the code no longer names", () => {
  expect(
    Object.keys(NOT_CALLED).filter((host) => !hostsOf().has(host))
  ).toEqual([]);
});
