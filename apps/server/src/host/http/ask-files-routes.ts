import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  liveAskFileOf,
  MAX_ASK_FILE_BYTES,
  storeAskFile,
} from "../../desk-store/ask-files";
import { readDesk } from "../../desk-store/desk-read";
import { deletionsNow } from "../../memory/memory-files";
import { isGoneOf } from "../life-thread";
import type { Verify } from "./auth";
import { text } from "./http";

// Ask Life's files on the connector (his ask of 5 Dec 2026), his app's token only, never a paired agent's: `POST /files`
// keeps the body's bytes (up to 25 MiB, its own cap before Life's 256 KiB one) and answers `{id, size}`, which his
// next `ask_main_session` names in `files`; `GET /files/<id>` gives back the bytes of a file an entry of his thread
// still shows, as a download. The only routes beside `/mcp` that take his token (.claude/rules/acts-and-sends.md, "Life
// serves no page").

const ID = /^file_[0-9a-f]{64}$/;

/** `/files` behind `verify`: his own app's token (no agent claim), else 401 or 403. */
export function askFileRoutes(verify: Verify) {
  const isHis = async (header: string | undefined) => {
    const auth = await verify(
      header?.startsWith("Bearer ") ? header.slice(7) : ""
    );
    if ("refusal" in auth) {
      return auth.refusal === "forbidden"
        ? text("forbidden", 403)
        : text("unauthorized", 401);
    }
    return auth.extra?.agent ? text("his app's token only", 403) : undefined;
  };
  return new Hono()
    .post(
      "/files",
      bodyLimit({
        maxSize: MAX_ASK_FILE_BYTES,
        onError: () => text("over 25 MiB", 413),
      }),
      async (c) => {
        const refused = await isHis(c.req.header("authorization"));
        if (refused) {
          return refused;
        }
        const bytes = new Uint8Array(await c.req.arrayBuffer());
        if (bytes.byteLength === 0) {
          return text("empty", 400);
        }
        return c.json(await storeAskFile(bytes));
      }
    )
    .get("/files/:id", async (c) => {
      const refused = await isHis(c.req.header("authorization"));
      if (refused) {
        return refused;
      }
      const id = c.req.param("id");
      const gone = deletionsNow().refs;
      const read = ID.test(id)
        ? readDesk(
            (db) => liveAskFileOf(db, id, (e) => isGoneOf(gone, e)),
            undefined
          )
        : undefined;
      const file = read?.state === "ok" ? read.value : undefined;
      if (!file) {
        return text("not found", 404);
      }
      return new Response(Bun.file(file.path), {
        headers: {
          // Never kept by a cache: his deletion must take it back.
          "cache-control": "no-store",
          // Never drawn as a page by anything that opens it: his phone saves it and shows it itself.
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
          "content-type": file.type,
          "x-content-type-options": "nosniff",
        },
      });
    });
}
