import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import {
  liveAskFileOf,
  MAX_ASK_FILE_BYTES,
  storeAskFile,
} from "../../agent-service-reads/ask-files";
import { MAX_FILES } from "../../memory/asks/draft";
import { deletionsNow } from "../../memory/corrections/corrections";
import { readVerifiedFile } from "../../memory/owner-requests/draft-send-parts";
import {
  isHiddenByDeletion,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import { SubmittedRequestId } from "../../memory/refs/ref-kinds";
import { text } from "../connector/connector-http";
import { isGoneOf } from "../owner-requests/life-thread";
import type { Admitted } from "./auth";
import { chatFilesDepsNow, posterInto } from "./chat-files-routes";

// Ask Life's files on the connector (his ask of 5 Dec 2026), his app's token only, never a paired agent's: `POST /files`
// keeps the body's bytes (up to 25 MiB, its own cap before Life's 256 KiB one) and answers `{id, size}`, which his
// next `ask_life` names in `files`; `GET /files/<id>` gives back the bytes of a file an entry of his thread
// still shows, as a download; `GET /files/<card>/<n>` the bytes of a card's draft's file `n` (his ask of 8 Dec 2026),
// only as stamped when asked and while his deletion hides neither the card nor its step; `?form=thumb` a picture of it
// for a tile: a photo as it is, a video's first frame (`posterInto`), never kept on the Mac. With `/chat-files`
// (`chat-files-routes.ts`), the only routes beside `/mcp` that take his token (.claude/rules/acts-and-sends.md, "Life
// serves no page").

const ID = /^file_[0-9a-f]{64}$/;

/** `/files`, his own app's token only (`PUBLIC_PORT_ROUTES`). */
export function askFileRoutes() {
  return new Hono<Admitted>()
    .post(
      "/files",
      bodyLimit({
        maxSize: MAX_ASK_FILE_BYTES,
        onError: () => text("over 25 MiB", 413),
      }),
      async (c) => {
        const bytes = new Uint8Array(await c.req.arrayBuffer());
        if (bytes.byteLength === 0) {
          return text("empty", 400);
        }
        return c.json(await storeAskFile(bytes));
      }
    )
    .get("/files/:id", (c) => {
      const id = c.req.param("id");
      const gone = deletionsNow().refs;
      const read = ID.test(id)
        ? readAgentServiceStore(
            (db) => liveAskFileOf(db, id, (e) => isGoneOf(gone, e)),
            undefined
          )
        : undefined;
      const file = read?.state === "ok" ? read.value : undefined;
      if (!file) {
        return text("not found", 404);
      }
      return downloadOf(Bun.file(file.path), file.name, file.type);
    })
    .get("/files/:card/:n", async (c) => {
      const card = c.req.param("card");
      const n = Number(c.req.param("n"));
      const stored =
        SubmittedRequestId.safeParse(card).success &&
        Number.isInteger(n) &&
        n >= 0 &&
        n < MAX_FILES
          ? readAll().get(card)
          : undefined;
      const file =
        stored && !isHiddenByDeletion(deletionsNow().refs, stored)
          ? stored.draft?.files?.[n]
          : undefined;
      // Only the bytes he was asked about: a file gone or changed since is no longer this card's.
      const bytes = file
        ? await readVerifiedFile(file).catch(() => undefined)
        : undefined;
      if (!(file && bytes)) {
        return text("not found", 404);
      }
      if (c.req.query("form") !== "thumb" || file.mime.startsWith("image/")) {
        return downloadOf(bytes, file.name, file.mime);
      }
      const poster = file.mime.startsWith("video/")
        ? await readPoster(file.path)
        : undefined;
      return poster
        ? downloadOf(poster, "poster.jpg", "image/jpeg")
        : text("not found", 404);
    });
}

/** A video's poster frame, made in a folder of its own and gone at once: his deletion leaves no copy behind. */
async function readPoster(path: string) {
  const dir = mkdtempSync(join(tmpdir(), "life-poster-"));
  try {
    const out = join(dir, "poster.jpg");
    return (await posterInto(
      path,
      out,
      chatFilesDepsNow.ffmpegMs,
      chatFilesDepsNow.ffmpeg
    ))
      ? await Bun.file(out).bytes()
      : undefined;
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

/** A file as a download: never kept by a cache (his deletion must take it back), never drawn as a page by anything that opens it (his phone saves it and shows it itself). */
const downloadOf = (body: BodyInit, name: string, type: string) =>
  new Response(body, {
    headers: {
      "cache-control": "no-store",
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      "content-type": type,
      "x-content-type-options": "nosniff",
    },
  });
