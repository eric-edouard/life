import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execOk } from "../../core/proc";
import type { ElsewhereDeps } from "./file-elsewhere";
import {
  fetchElsewhere,
  forgetElsewhere,
  isPublicAddress,
  linkElsewhereOf,
  nameElsewhere,
} from "./file-elsewhere";

const FILES = "files.storage.example";
const PUBLIC = "93.184.215.14";
const PDF = "%PDF-1.4 made up";
const DOCX = "PK\u0003\u0004 [Content_Types].xml word/document.xml";

const dir = mkdtempSync(join(tmpdir(), "file-elsewhere-"));
const key = join(dir, "key.pem");
const cert = join(dir, "cert.pem");
await execOk(
  [
    "openssl",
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
    "2",
    "-subj",
    `/CN=${FILES}`,
    "-addext",
    `subjectAltName=DNS:${FILES}`,
  ],
  { timeout: 20_000 }
);
const asked: { headers: Record<string, string>; path: string }[] = [];
const to = (location: string) =>
  new Response(null, { headers: { location }, status: 302 });
const PAGES: Record<string, () => Response> = {
  "/compressed": () =>
    new Response(Bun.gzipSync(PDF), {
      headers: { "content-encoding": "gzip" },
    }),
  "/docm": () => new Response(`${DOCX} word/vbaProject.bin`),
  "/docx": () => new Response(DOCX),
  "/huge": () =>
    new Response(
      Buffer.concat([Buffer.from(PDF), Buffer.alloc(11 * 1024 * 1024)])
    ),
  "/invoice.pdf": () => new Response(PDF),
  "/loop": () => to("/loop"),
  "/page.pdf": () =>
    new Response("<html>Sign in</html>", {
      headers: { "content-type": "application/pdf" },
    }),
  "/picture.svg": () => new Response("<svg onload='x()'></svg>"),
  "/refused": () => new Response("no", { status: 403 }),
  "/stalls": () =>
    new Response(
      new ReadableStream({
        start: (c) => {
          c.enqueue(new TextEncoder().encode(PDF));
        },
      })
    ),
  "/to-http": () => to(`http://${FILES}/invoice.pdf`),
  "/to-inside": () => to("https://inside.example/invoice.pdf"),
  "/to-invoice": () => to("/invoice.pdf"),
  "/zip": () => new Response("PK\u0003\u0004 program.exe"),
};
const server = Bun.serve({
  fetch: (r) => {
    const { pathname } = new URL(r.url);
    asked.push({ headers: Object.fromEntries(r.headers), path: pathname });
    return PAGES[pathname]?.() ?? new Response("", { status: 404 });
  },
  hostname: "127.0.0.1",
  port: 0,
  tls: { cert: readFileSync(cert, "utf8"), key: readFileSync(key, "utf8") },
});
afterAll(async () => {
  await server.stop(true);
  rmSync(dir, { recursive: true });
});

/** The made-up names, each at its addresses; a public one is answered by the local server. */
const NAMES: Record<string, string[]> = {
  "half.example": [PUBLIC, "192.168.1.1"],
  "inside.example": ["10.0.0.5"],
  "other.example": [PUBLIC],
  [FILES]: [PUBLIC],
};
const dialed: string[] = [];
const get = (path: string, more: ElsewhereDeps = {}) =>
  fetchElsewhere(path.startsWith("/") ? `https://${FILES}${path}` : path, {
    ca: readFileSync(cert, "utf8"),
    dial: (address) => {
      dialed.push(address);
      return { host: "127.0.0.1", port: server.port ?? 0 };
    },
    resolve: (name) => Promise.resolve(NAMES[name] ?? []),
    ...more,
  });
const refusal = (path: string, more?: ElsewhereDeps) =>
  get(path, more).then(
    () => "saved",
    (e: unknown) => (e instanceof Error ? e.message : String(e))
  );

describe("a file the signed-in site keeps on another address", () => {
  test("is saved by its bytes, through a redirect, with nothing of his in the request", async () => {
    asked.length = 0;
    const file = await get("/to-invoice");
    expect(new TextDecoder().decode(file.bytes)).toBe(PDF);
    expect(file.type).toBe("application/pdf");
    expect(asked.map((a) => a.path)).toEqual(["/to-invoice", "/invoice.pdf"]);
    for (const { headers } of asked) {
      expect(Object.keys(headers).toSorted()).toEqual([
        "accept-encoding",
        "connection",
        "host",
        "user-agent",
      ]);
      expect(headers.host).toBe(FILES);
    }
    expect((await get("/docx")).type).toContain("wordprocessingml");
  });

  test("is refused where the address could reach his own network or prove nothing", async () => {
    dialed.length = 0;
    for (const url of [
      "/to-inside",
      "https://inside.example/x",
      "https://half.example/x",
      "https://nowhere.example/x",
    ]) {
      expect(await refusal(url)).toContain("private network");
    }
    for (const url of [
      "/to-http",
      `http://${FILES}/invoice.pdf`,
      `https://${FILES}:8443/invoice.pdf`,
      `https://me:word@${FILES}/invoice.pdf`,
      "https://127.0.0.1/x",
      "https://[::1]/x",
      `https://${PUBLIC}/x`,
    ]) {
      expect(await refusal(url)).toContain("doesn't fetch from");
    }
    // Only the two redirecting pages were ever connected to.
    expect(dialed).toEqual([PUBLIC, PUBLIC]);
    // The certificate is checked for the name asked.
    asked.length = 0;
    expect(await refusal("https://other.example/invoice.pdf")).not.toBe(
      "saved"
    );
    expect(asked).toEqual([]);
  });

  test("is refused when it is no file, too big, compressed, endless or late", async () => {
    for (const path of ["/page.pdf", "/picture.svg", "/zip", "/docm"]) {
      expect(await refusal(path)).toContain("no PDF, picture or Office file");
    }
    expect(await refusal("/refused")).toContain("answered 403");
    expect(await refusal("/huge")).toContain("over 10 MiB");
    expect(await refusal("/compressed")).toContain("compressed");
    expect(await refusal("/loop")).toContain("too many times");
    expect(await refusal("/stalls", { limitMs: 100 })).toContain("too long");
  });

  test("no special range counts as public", () => {
    for (const address of [
      "0.0.0.1",
      "10.1.2.3",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.0.0.8",
      "192.168.0.1",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "::ffff:93.184.215.14",
      "64:ff9b::5db8:d70e",
      "2001::1",
      "2001:db8::1",
      "2002:0a00:0001::1",
      "fc00::1",
      "fe80::1",
      "ff02::1",
      "not an address",
    ]) {
      expect([address, isPublicAddress(address)]).toEqual([address, false]);
    }
    for (const address of [PUBLIC, "100.128.0.1", "2606:4700::6810:84e5"]) {
      expect([address, isPublicAddress(address)]).toEqual([address, true]);
    }
  });

  test("a link is known by its name alone, until its page moves on", () => {
    const page = (href?: string) => ({
      elsewhere: href === undefined ? [] : [{ href, text: "March" }],
      links: [],
      text: "",
      title: "",
      truncated: false,
      url: "https://portal.example.com/",
    });
    const on = { origin: "https://portal.example.com" };
    const href = `https://${FILES}/invoice.pdf?signature=made-up`;
    const shown = nameElsewhere("req_a", on, page(href));
    const name = shown.elsewhere?.[0]?.save ?? "";
    expect(shown.elsewhere).toEqual([
      { host: FILES, save: name, text: "March" },
    ]);
    expect(JSON.stringify(shown)).not.toContain("signature");
    expect(linkElsewhereOf("req_a", name).href).toBe(href);
    // Another card's worker, and a name made up, know nothing.
    expect(() => linkElsewhereOf("req_b", name)).toThrow(
      "not on the last page"
    );
    expect(() => linkElsewhereOf("req_a", "file-00000000-1")).toThrow();
    expect(nameElsewhere("req_a", on, page())).not.toHaveProperty("elsewhere");
    expect(() => linkElsewhereOf("req_a", name)).toThrow();
    nameElsewhere("req_a", on, page(href));
    forgetElsewhere("req_a");
    expect(() => linkElsewhereOf("req_a", name)).toThrow();
  });
});
