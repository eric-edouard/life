import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";

import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import {
  askFilePathOf,
  isAskFileId,
  liveAskFileOf,
} from "../../agent-service-reads/ask-files";
import { isReviewFileIntact } from "../../memory/asks/needs";
import { chatOfRef } from "../../memory/communication-styles/communication-style-read";
import { deletionsNow } from "../../memory/corrections/corrections";
import { isAsStamped } from "../../memory/owner-requests/owner-request-delivery";
import {
  isHiddenByDeletion,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import { SubmittedRequestId } from "../../memory/refs/refs";
import { enabledSources } from "../../memory/units/sources";
import { liftIdleLimit, text } from "../connector/connector-http";
import type { UploadRefusal } from "../connector/upload-stream";
import { isGoneOf } from "../life-thread/life-thread";
import { storeAskFile } from "../owner-requests/ask-file-writes";
import type { Admitted } from "./auth";
import { chatFilesDepsNow, posterInto } from "./chat-files-routes";

// Ask Life's files on the connector (his ask of 5 Dec 2026), his app's token only, never a paired agent's: `POST /files`
// keeps the body's bytes, of any size, as they come (before Life's 256 KiB cap) and answers `{id, size}`, which his
// next `ask_life` names in `files`; `GET /files/<id>` gives back the bytes of a file an entry of his thread
// still shows, as a download; `GET /files/<card>/<n>` the bytes of a card's draft's file `n` (his ask of 8 Dec 2026),
// only as stamped when asked and while his deletion hides neither the card nor its step; `?form=thumb` a picture of it
// for a tile: a photo as it is, a video's first frame (`posterInto`), never kept on the Mac. With `/chat-files`
// (`chat-files-routes.ts`), the only routes beside `/mcp` that take his token (.claude/rules/acts-and-sends.md, "Life
// serves no page").

/** Each refused upload's answer; the phone shows the full disk's words as they are. */
const REFUSED = {
  cut: ["the file came short", 400],
  "disk full": ["The Mac’s disk is full.", 507],
  empty: ["empty", 400],
  stalled: ["no byte came for a minute", 408],
} as const satisfies Record<UploadRefusal, readonly [string, number]>;

/** The chat an upload is for, percent-encoded, when his chat composer sends it: never in the URL, which others log. */
const CHAT_HEADER = "x-life-chat";

/**
 * Why chat `ref` can't take a file of this type and size, by its send path's own rule (`SendPath.refusal`), said before
 * a byte of it is read; none for an ask's file, or a chat Life can't tell: its Send says it then.
 */
async function readChatRefusal(
  ref: string | undefined,
  type = "application/octet-stream",
  size = 0
): Promise<string | undefined> {
  if (ref === undefined) {
    return undefined;
  }
  const { chat, source } = chatOfRef(decodeURIComponent(ref));
  const path = enabledSources().find(
    (s) => s.name === source && s.kind === "chat"
  )?.send;
  const refusal = await path?.refusal({
    chat,
    files: [
      {
        mime: type.split(";")[0] ?? type,
        name: "file",
        path: "",
        size,
      },
    ],
  });
  const why = typeof refusal === "string" ? refusal : refusal?.words;
  return why === undefined
    ? undefined
    : `${why.charAt(0).toUpperCase()}${why.slice(1)}.`;
}

/** `/files`, his own app's token only (`PUBLIC_PORT_ROUTES`). */
export function askFileRoutes() {
  return new Hono<Admitted>()
    .post("/files", async (c) => {
      liftIdleLimit(c);
      const length = c.req.header("content-length");
      let refusal: string | undefined;
      try {
        refusal = await readChatRefusal(
          c.req.header(CHAT_HEADER),
          c.req.header("content-type"),
          Number(length)
        );
      } catch {
        // A check that can't be made never stops an upload.
      }
      if (refusal !== undefined) {
        return text(refusal, 422);
      }
      const kept = await storeAskFile(c.req.raw.body, {
        length: length === undefined ? undefined : Number(length),
      });
      if ("refused" in kept) {
        const [why, status] = REFUSED[kept.refused];
        return text(why, status);
      }
      return c.json(kept);
    })
    .get("/files/:id", (c) => {
      liftIdleLimit(c);
      const id = c.req.param("id");
      const gone = deletionsNow().refs;
      const read = isAskFileId(id)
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
    .get("/files/:card/review/:n", async (c) => {
      liftIdleLimit(c);
      const card = c.req.param("card");
      const n = Number(c.req.param("n"));
      const stored =
        SubmittedRequestId.safeParse(card).success &&
        Number.isInteger(n) &&
        n >= 0
          ? readAll().get(card)
          : undefined;
      const file =
        stored && !isHiddenByDeletion(deletionsNow().refs, stored)
          ? stored.reviewFiles?.[n]
          : undefined;
      // Only the exact stamped bytes bound to this request revision: missing, tampered, or wrong-type files return 404.
      if (!(file && (await isReviewFileIntact(file)))) {
        return text("not found", 404);
      }
      if (c.req.query("form") === "thumb" && !file.mime.startsWith("image/")) {
        return text("not found", 404);
      }
      return downloadOf(Bun.file(askFilePathOf(file.id)), file.name, file.mime);
    })
    .get("/files/:card/:n", async (c) => {
      liftIdleLimit(c);
      const card = c.req.param("card");
      const n = Number(c.req.param("n"));
      const stored =
        SubmittedRequestId.safeParse(card).success &&
        Number.isInteger(n) &&
        n >= 0
          ? readAll().get(card)
          : undefined;
      const file =
        stored && !isHiddenByDeletion(deletionsNow().refs, stored)
          ? stored.draft?.files?.[n]
          : undefined;
      // Only the bytes he was asked about: a file gone or changed since is no longer this card's.
      if (!(file && (await isAsStamped(file)))) {
        return text("not found", 404);
      }
      if (c.req.query("form") !== "thumb" || file.mime.startsWith("image/")) {
        return downloadOf(Bun.file(file.path), file.name, file.mime);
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
