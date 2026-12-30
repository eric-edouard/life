import { writeFile } from "node:fs/promises";

import { Command } from "commander";

import { errorOf } from "../../core/log-line";
import {
  launchIsolatedBrowser,
  provePageLoads,
} from "../platform/browser-broker";
import { checkBrowserReadiness } from "../platform/browser-probe";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";

const MAX_TEXT_CHARS = 40_000;
const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

/** Validates that a public browser URL uses http or https only (refusing file:, javascript:, chrome:, etc.). */
export function parsePublicBrowserUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `Refused URL scheme "${parsed.protocol}": only http and https are allowed.`
    );
  }
  return parsed.toString();
}

const readStdinUrl = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
};

const resolveInputUrl = async (rawUrl: string): Promise<string> =>
  parsePublicBrowserUrl(rawUrl === "-" ? await readStdinUrl() : rawUrl);

const openPublicPage = async (rawUrl: string): Promise<0 | 1> => {
  const url = await resolveInputUrl(rawUrl);
  const session = await launchIsolatedBrowser();
  try {
    const [page] = await session.browser.context.pages();
    if (page === undefined) {
      throw new Error("Isolated browser opened no page.");
    }
    await page.goto(url);
    const title = await page.title();
    const currentUrl = page.url();
    const bodyText = await page.evaluate(
      () => document.querySelector("body")?.innerText ?? ""
    );
    const text =
      typeof bodyText === "string"
        ? bodyText.trim().slice(0, MAX_TEXT_CHARS)
        : "";
    process.stdout.write(
      `${JSON.stringify({ text, title, truncated: typeof bodyText === "string" && bodyText.trim().length > MAX_TEXT_CHARS, url: currentUrl })}\n`
    );
    return 0;
  } finally {
    await session.close();
  }
};

const screenshotPublicPage = async (
  rawUrl: string,
  outPath: string
): Promise<0 | 1> => {
  const url = await resolveInputUrl(rawUrl);
  const session = await launchIsolatedBrowser();
  try {
    const [page] = await session.browser.context.pages();
    if (page === undefined) {
      throw new Error("Isolated browser opened no page.");
    }
    await page.goto(url);
    const image = await page.screenshot();
    await writeFile(outPath, image);
    process.stdout.write(
      `${JSON.stringify({ path: outPath, url: page.url() })}\n`
    );
    return 0;
  } finally {
    await session.close();
  }
};

/** Builds `life browser` (`status|open|screenshot`) for public isolated Stagehand browsing. */
export function buildBrowserCommand(slot: ExitSlot): Command {
  const cmd = new Command("browser");
  addSub(cmd, "status", slot, async () => {
    const readiness = await checkBrowserReadiness({ useCache: false });
    if (readiness !== "idle") {
      process.stdout.write(`${JSON.stringify({ readiness })}\n`);
      return 0;
    }
    try {
      await provePageLoads();
    } catch (error) {
      process.stdout.write(
        `${JSON.stringify({ readiness: "unavailable", reason: errorOf(error).error })}\n`
      );
      return 1;
    }
    process.stdout.write(`${JSON.stringify({ readiness: "ready" })}\n`);
    return 0;
  });
  addSub(cmd, "open <url>", slot, (url: string) => openPublicPage(url));
  addSub(cmd, "screenshot <url> <out>", slot, (url: string, out: string) =>
    screenshotPublicPage(url, out)
  );
  return cmd;
}
