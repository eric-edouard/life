import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { CodeChange } from "../backups/code-save-schema";
import {
  CodeSavesFull,
  changeCodeSaves,
  readCodeSaves,
} from "../backups/code-saves";
import { HEADERS, text } from "../connector/connector-http";
import { type Admitted, requireOwnerRoute } from "./auth";

export function codeSaveRoutes() {
  const app = new Hono<Admitted>();
  const owner = requireOwnerRoute("phoneOrMac");
  for (const collection of ["saves", "items"] as const) {
    const path = collection === "items" ? "/vault/items" : "/code-saves";
    app
      .get(path, owner, () => {
        try {
          return Response.json(readCodeSaves(undefined, collection), {
            headers: HEADERS,
          });
        } catch {
          return text("Encrypted saves unavailable", 503);
        }
      })
      .post(
        path,
        owner,
        bodyLimit({
          maxSize: 90 * 1024,
          onError: () => text("Too large", 413),
        }),
        async (c) => {
          const change = CodeChange.safeParse(
            await c.req.json<unknown>().catch(() => null)
          );
          if (!change.success) return text("Invalid encrypted save", 400);
          try {
            changeCodeSaves(change.data, undefined, undefined, collection);
            return Response.json({ ok: true }, { headers: HEADERS });
          } catch (error) {
            if (error instanceof CodeSavesFull)
              return text("Encrypted saves are full", 413);
            return text("Encrypted save not confirmed", 409);
          }
        }
      );
  }
  return app;
}
