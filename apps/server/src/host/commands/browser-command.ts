import { writeFile } from "node:fs/promises";

import { Command } from "commander";
import { z } from "zod";

import { errorOf } from "../../core/log-line";
import { LOCAL_PORT } from "../connector/connector-http";
import { localKey } from "../connector/local-key";
import {
  launchIsolatedBrowser,
  provePageLoads,
} from "../platform/browser-broker";
import { checkBrowserReadiness } from "../platform/browser-probe";
import { BrowserUse, BrowserUseAnswer } from "../platform/browser-use";
import {
  validateCheckoutUrl,
  verifyZeroCookieCheckoutUrl,
} from "../platform/checkout-url";
import type { ExitSlot } from "./cli-output";
import { addSub, setExit } from "./cli-output";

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

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
};

const resolveInputUrl = async (rawUrl: string): Promise<string> =>
  parsePublicBrowserUrl(rawUrl === "-" ? await readStdin() : rawUrl);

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

const USE_MS = 90_000;

/** Asks the gateway for `use`; its refusal comes back as the error's words. */
const callBrowser = async (
  use: BrowserUse
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
  const request = new Request(`http://127.0.0.1:${LOCAL_PORT}/browser/use`, {
    body: JSON.stringify(use),
    headers: new Headers([
      ["x-life-thread", process.env.T3CODE_THREAD_ID ?? ""],
      ["authorization", `Bearer ${localKey()}`],
      ["content-type", "application/json"],
    ]),
    method: "POST",
    signal: AbortSignal.timeout(USE_MS),
  });
  let response: Response;
  try {
    response = await fetch(request);
  } catch (error) {
    throw new Error("Life isn’t running on this computer, or didn’t answer.", {
      cause: error,
    });
  }
  // A refusal before the route (the local key, the port) answers in plain words, not JSON.
  if (
    response.headers.get("content-type")?.includes("application/json") !== true
  ) {
    throw new Error(`Life refused the browser (HTTP ${response.status}).`);
  }
  const answer = BrowserUseAnswer.parse(await response.json());
  if ("error" in answer) {
    throw new Error(answer.error);
  }
  return answer;
};

/** One command on a browser that stays open in Life: prints the page as it is after it, or writes its picture to `out`. */
const useOpenBrowser = async (use: BrowserUse, out?: string): Promise<0> => {
  const parsed = BrowserUse.safeParse(use);
  if (!parsed.success) {
    throw new Error(
      "Give the session id `start` printed and an element’s id as the page lists it, like 0-12."
    );
  }
  const answer = await callBrowser(parsed.data);
  if ("image" in answer) {
    if (out !== undefined) {
      await writeFile(out, Buffer.from(answer.image, "base64"));
      process.stdout.write(`Saved ${out}\n`);
    }
    return 0;
  }
  process.stdout.write(`${answer.text}\n`);
  return 0;
};

/** Registers the commands on a browser that stays open: `start`, then the rest with the id it printed. */
const addOpenBrowserCommands = (cmd: Command, slot: ExitSlot): void => {
  addSub(
    cmd,
    "start <url>",
    slot,
    async (url: string) =>
      await useOpenBrowser({
        kind: "start",
        url: await resolveInputUrl(url),
      })
  );
  addSub(
    cmd,
    "hand <id>",
    slot,
    (
      id: string,
      { checkoutUrl, inApp }: { checkoutUrl?: string; inApp?: boolean }
    ) => {
      if (checkoutUrl !== undefined && inApp === true) {
        throw new Error("Pass either --checkout-url or --in-app, not both.");
      }
      if (checkoutUrl !== undefined) {
        validateCheckoutUrl(checkoutUrl);
      }
      return useOpenBrowser({
        ...(checkoutUrl === undefined ? {} : { checkoutUrl }),
        id,
        ...(inApp === true ? { inAppCheckout: true } : {}),
        kind: "hand",
      });
    },
    { options: ["--checkout-url <url>", "--in-app"] }
  );
  addSub(cmd, "captcha <id>", slot, (id: string) =>
    useOpenBrowser({ id, kind: "captcha" })
  );
  addSub(
    cmd,
    "look <id>",
    slot,
    (id: string, { from }: { from?: string }) =>
      useOpenBrowser({
        id,
        kind: "look",
        ...(from === undefined ? {} : { from: Number(from) }),
      }),
    { options: ["--from <line>"] }
  );
  addSub(cmd, "click <id> <ref>", slot, (id: string, ref: string) =>
    useOpenBrowser({ id, kind: "click", ref })
  );
  addSub(
    cmd,
    "type <id> <ref> <text>",
    slot,
    async (id: string, ref: string, text: string) =>
      await useOpenBrowser({
        id,
        kind: "type",
        ref,
        text: text === "-" ? await readStdin() : text,
      })
  );
  addSub(
    cmd,
    "select <id> <ref> <option>",
    slot,
    (id: string, ref: string, option: string) =>
      useOpenBrowser({ id, kind: "select", option, ref })
  );
  addSub(cmd, "press <id> <key>", slot, (id: string, key: string) =>
    useOpenBrowser({ id, key, kind: "press" })
  );
  addSub(
    cmd,
    "goto <id> <url>",
    slot,
    async (id: string, url: string) =>
      await useOpenBrowser({
        id,
        kind: "goto",
        url: await resolveInputUrl(url),
      })
  );
  addSub(cmd, "back <id>", slot, (id: string) =>
    useOpenBrowser({ id, kind: "back" })
  );
  addSub(cmd, "close <id>", slot, (id: string) =>
    useOpenBrowser({ id, kind: "close" })
  );
};

/** Builds `life browser` for public isolated Stagehand browsing: `status`, `open` and `screenshot` alone, or a browser that stays open. */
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
  addSub(
    cmd,
    "screenshot <url-or-id> <out>",
    slot,
    (page: string, out: string) =>
      page.startsWith("web_")
        ? useOpenBrowser({ id: page, kind: "screenshot" }, out)
        : screenshotPublicPage(page, out)
  );
  addOpenBrowserCommands(cmd, slot);
  cmd
    .command("verify-checkout-url [url]")
    .option(
      "--from <web_id>",
      "verify the current checkout URL and guest cookies from an open browser session"
    )
    .option(
      "--expect-item <text>",
      "expected item text in the rebuilt basket (repeatable)",
      (value: string, prev: string[]) => [...prev, value],
      [] as string[]
    )
    .option("--expect-total <amount>", "expected total amount in the basket")
    .action(
      setExit(
        slot,
        async (
          rawUrl: string | undefined,
          {
            expectItem,
            expectTotal,
            from,
          }: { expectItem?: string[]; expectTotal?: string; from?: string }
        ): Promise<0 | 1> => {
          if (rawUrl !== undefined && from !== undefined) {
            throw new Error(
              "Pass either a <url> or --from <web_id>, not both."
            );
          }
          if (from !== undefined) {
            const parsed = BrowserUse.safeParse({
              ...(expectItem !== undefined && expectItem.length > 0
                ? { expectedItems: expectItem }
                : {}),
              ...(expectTotal === undefined
                ? {}
                : { expectedTotal: expectTotal }),
              id: from,
              kind: "verifyCheckout",
            });
            if (!parsed.success) {
              throw new Error(
                "Give the session id `start` printed, like web_0123456789abcdef."
              );
            }
            const answer = await callBrowser(parsed.data);
            if ("image" in answer) {
              throw new Error("Unexpected image response from verifyCheckout.");
            }
            process.stdout.write(`${answer.text}\n`);
            const { ok } = z
              .object({ ok: z.boolean() })
              .parse(JSON.parse(answer.text));
            return ok ? 0 : 1;
          }
          if (rawUrl === undefined) {
            throw new Error("Pass a <url> or --from <web_id>.");
          }
          const url = rawUrl === "-" ? await readStdin() : rawUrl;
          const result = await verifyZeroCookieCheckoutUrl({
            expectedItems: expectItem,
            expectedTotal: expectTotal,
            url,
          });
          process.stdout.write(`${JSON.stringify(result)}\n`);
          return result.ok ? 0 : 1;
        }
      )
    );
  return cmd;
}
