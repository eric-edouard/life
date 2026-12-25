import { Hono } from "hono";
import { z } from "zod";

import githubMark from "../../../../../../assets/marks/networks/github.svg" with { type: "file" };
import gmailMark from "../../../../../../assets/marks/networks/gmail.svg" with { type: "file" };
import imessageMark from "../../../../../../assets/marks/networks/imessage.svg" with { type: "file" };
import instagramMark from "../../../../../../assets/marks/networks/instagram.png" with { type: "file" };
import lineMark from "../../../../../../assets/marks/networks/line.png" with { type: "file" };
import linkedinMark from "../../../../../../assets/marks/networks/linkedin.png" with { type: "file" };
import messengerMark from "../../../../../../assets/marks/networks/messenger.png" with { type: "file" };
import telegramMark from "../../../../../../assets/marks/networks/telegram.png" with { type: "file" };
import { SECOND } from "../../../core/clock";
import { OverviewAction } from "../../../wire/overview";
import { isBackupKeyUnsaved } from "../../backups/backup";
import { HEADERS, LOCAL_PORT, text } from "../../connector/connector-http";
import { localKey } from "../../connector/local-key";
import type { openInBrowser, SetupRunner } from "../../platform/children";
import type { whatsappLive } from "../../platform/whatsapp-live";
import { exportUploads } from "./export-upload";
import { overviewActions } from "./overview-actions";
import activityJs from "./overview-activity.js" with { type: "file" };
import drawJs from "./overview-draw.js" with { type: "file" };
import mapJs from "./overview-map.js" with { type: "file" };
import pageHtml from "./overview-page.html" with { type: "file" };
import panelJs from "./overview-panel.js" with { type: "file" };
import screenJs from "./overview-screen.js" with { type: "file" };
import settingsJs from "./overview-settings.js" with { type: "file" };
import overviewJs from "./overview.js" with { type: "file" };

import overviewCss from "./overview.css" with { type: "file" };

// Life's window on Windows (`docs/glossary.md`, "computer overview"): a page of the setup server's, on the same address,
// behind the same local key, `Host` and origin checks. It reads the gateway's answer as it is and runs what its buttons
// name (`overview-actions.ts`). Its words come from the host, and Activity shows what strangers wrote, on a page that can
// run commands as the owner: so every word is drawn as text, and the policy below runs no script but these files.

const JS = "text/javascript; charset=utf-8";
const FILES: Record<string, { file: string; type: string }> = {
  "/overview": {
    file: pageHtml,
    type: "text/html; charset=utf-8",
  },
  "/overview.css": { file: overviewCss, type: "text/css; charset=utf-8" },
  "/overview.js": { file: overviewJs, type: JS },
  "/overview-activity.js": { file: activityJs, type: JS },
  "/overview-draw.js": { file: drawJs, type: JS },
  "/overview-map.js": { file: mapJs, type: JS },
  "/overview-panel.js": { file: panelJs, type: JS },
  "/overview-screen.js": { file: screenJs, type: JS },
  "/overview-settings.js": { file: settingsJs, type: JS },
  "/marks/networks/github.svg": { file: githubMark, type: "image/svg+xml" },
  "/marks/networks/gmail.svg": { file: gmailMark, type: "image/svg+xml" },
  "/marks/networks/imessage.svg": { file: imessageMark, type: "image/svg+xml" },
  "/marks/networks/instagram.png": { file: instagramMark, type: "image/png" },
  "/marks/networks/line.png": { file: lineMark, type: "image/png" },
  "/marks/networks/linkedin.png": { file: linkedinMark, type: "image/png" },
  "/marks/networks/messenger.png": { file: messengerMark, type: "image/png" },
  "/marks/networks/telegram.png": { file: telegramMark, type: "image/png" },
};

/** Only this server's own files, nothing inline, no other origin, no frame around it, and no word turned into markup. */
const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join("; ");

/** One of the window's own files, or null. */
export function overviewFileOf(pathname: string): Response | null {
  const file = FILES[pathname];
  return file
    ? new Response(Bun.file(file.file), {
        headers: {
          "content-security-policy": POLICY,
          "content-type": file.type,
          "referrer-policy": "no-referrer",
          "x-content-type-options": "nosniff",
        },
      })
    : null;
}

/** How long the gateway may take to answer one read or settings write. */
const READ_MS = 20 * SECOND;
const readGateway = (path: string, init?: RequestInit) => {
  const headers = new Headers(init?.headers);
  headers.set("authorization", `Bearer ${localKey()}`);
  return fetch(`http://127.0.0.1:${LOCAL_PORT}${path}`, {
    ...init,
    headers,
    signal: AbortSignal.timeout(READ_MS),
  });
};

/** What the window needs of this PC beyond setup's page: the supervisor gives `retry`, a test the rest. */
export interface OverviewPageHost {
  isKeyUnsaved?: () => boolean;
  open?: typeof openInBrowser;
  /** One of the gateway's local status reads or settings writes. */
  read?: (path: string, init?: RequestInit) => Promise<Response>;
  retry?: (part: string) => Promise<boolean>;
  uploads?: { dir?: string; most?: number; waitsMs?: number };
}

/** Between the last minute and a day back, as `life computer-screen forget` takes it. */
const ForgetBody = z.strictObject({ minutes: z.number().min(1).max(1440) });
const StartBody = z.strictObject({ id: z.string().min(1) });
/** An assistant's name as the import command takes it, never a flag; the command refuses one it doesn't know. */
const SOURCE_NAME = /^[a-z]+$/;

/** A request's JSON, or nothing: the shape it is then checked against says no. */
async function readBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return undefined;
  }
}

/** The window's routes. The setup server has checked the key and the `Host`; `isOwnPage` checks a POST's origin. */
export function overviewRoutes({
  host: {
    isKeyUnsaved = isBackupKeyUnsaved,
    open,
    read = readGateway,
    retry,
    uploads,
  } = {},
  isOwnPage,
  onMutate,
  run,
  whatsapp,
}: {
  host?: OverviewPageHost | undefined;
  isOwnPage: (req: Request) => boolean;
  onMutate: (() => void) | undefined;
  run: SetupRunner;
  whatsapp: ReturnType<typeof whatsappLive> | undefined;
}) {
  const press = overviewActions({
    onMutate,
    run,
    whatsapp,
    ...(open && { open }),
    ...(retry && { retry }),
  });
  const exports = exportUploads({ ...uploads, run });
  const app = new Hono();
  for (const path of [
    "/status/overview",
    "/status/overview/activity",
    "/status/overview/words",
    "/status/settings",
  ]) {
    app.get(path, async (c) => {
      try {
        const answer = await read(`${path}${new URL(c.req.url).search}`);
        // Always JSON, whatever came: never a page.
        return new Response(await answer.text(), {
          headers: { ...HEADERS, "content-type": "application/json" },
          status: answer.status,
        });
      } catch {
        return text("It may still be starting.", 503);
      }
    });
  }
  app.post("/status/settings", async (c) => {
    if (!isOwnPage(c.req.raw)) {
      return text("not our page", 403);
    }
    try {
      const answer = await read("/status/settings", {
        body: await c.req.text(),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      if (answer.ok) {
        onMutate?.();
      }
      return new Response(await answer.text(), {
        headers: { ...HEADERS, "content-type": "application/json" },
        status: answer.status,
      });
    } catch {
      return text("It may still be starting.", 503);
    }
  });
  app
    // His backup's key was made and he hasn't said he saved it: the window gives way to setup's page, which shows it.
    .get("/overview/key-unsaved", (c) =>
      c.json({ isKeyUnsaved: isKeyUnsaved() })
    )
    // Today's windows by title and time, one level under "Remember the screen": never a word Life read.
    .get("/overview/screen", async (c) => {
      const lines: string[] = [];
      const { code } = await run(
        ["computer-screen", "today"],
        undefined,
        (line) => {
          lines.push(line);
        },
        c.req.raw.signal
      );
      return code === 0
        ? new Response(lines.join("\n"), {
            headers: { ...HEADERS, "content-type": "application/json" },
          })
        : text("Life couldn’t read this.", 503);
    })
    .use("/overview/*", async (c, next) =>
      isOwnPage(c.req.raw) ? await next() : text("not our page", 403)
    )
    .post("/overview/press", async (c) => {
      const does = OverviewAction.safeParse(await readBody(c.req.raw));
      return does.success
        ? c.json(
            await press(
              does.data,
              c.req.raw.signal,
              // His yes to the question the choice asks first.
              c.req.query("confirmed") !== undefined
            )
          )
        : text("not an action", 400);
    })
    // His own press on Forget, for the time he chose.
    .post("/overview/screen/forget", async (c) => {
      const body = ForgetBody.safeParse(await readBody(c.req.raw));
      if (!body.success) {
        return text("not a time", 400);
      }
      const { code } = await run(
        ["computer-screen", "forget", String(body.data.minutes)],
        undefined,
        () => undefined
      );
      return c.json({ isForgotten: code === 0 });
    })
    .post("/overview/export", async (c) => {
      const source = c.req.query("source") ?? "";
      return SOURCE_NAME.test(source)
        ? c.json(await exports.preview(c.req.raw, source))
        : text("not a source", 400);
    })
    .post("/overview/import", async (c) => {
      const body = StartBody.safeParse(await readBody(c.req.raw));
      return body.success
        ? c.json(await exports.start(body.data.id))
        : text("not an export", 400);
    })
    .onError(() => text("Life couldn’t do this. Try again.", 500));
  return { app, close: exports.close };
}
