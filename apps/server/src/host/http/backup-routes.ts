import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import { notDone } from "../../core/refused";
import {
  cloudFoldersOf,
  isBackupKeyUnsaved,
  isBackupReady,
  readUnsavedKey,
  saidKeySaved,
  startBackup,
} from "../backups/backup";
import { HEADERS, text } from "../connector/connector-http";
import type { Admitted } from "./auth";
import { isOverMacLink } from "./mac-link";
import {
  isHisPhone,
  signInBodyLimit,
  signInJsonOf,
  signInRefusalOf,
} from "./sign-in-routes";

// Backup from the phone (his "Yes, to all" of 23 Dec 2026; plan/2026-12-23-phone-onboarding.md, power 3): `GET /backup`,
// `POST /backup/start` and `POST /backup/key-saved`, his phone's app only and over the Mac link only. Never a connector
// tool, never an agent: the start's answer is the backup's key, which is never logged and is told until the phone says it
// has it.

const BAD_REQUEST = 400;
const FORBIDDEN = 403;

const StartBody = z.object({ folder: z.string().min(1).max(4096) }).strict();

const refusalOf = (c: Context<Admitted>): Response | undefined => {
  if (!isHisPhone(c)) {
    return text("his phone's app only", FORBIDDEN);
  }
  return isOverMacLink(c.env, c.req.raw)
    ? undefined
    : text("over the Mac link only", FORBIDDEN);
};

/**
 * Starts the backup in one of the cloud folders this computer offers, and answers its key. Asked again after a lost
 * answer, it is the same key: a backup is never started twice, and a key he saved is never told again.
 */
const startFromPhone = (
  folder: string,
  folders: ReturnType<typeof cloudFoldersOf>
): string => {
  if (isBackupKeyUnsaved()) {
    return readUnsavedKey();
  }
  if (!folders.some(({ path }) => path === folder)) {
    throw notDone("Life can't keep a backup in that folder.");
  }
  return startBackup(folder, "tap");
};

/** `GET /backup`, `POST /backup/start` and `POST /backup/key-saved`. */
export const backupRoutes = (
  readFolders: () => ReturnType<typeof cloudFoldersOf> = cloudFoldersOf
): Hono<Admitted> => {
  const limit = signInBodyLimit();
  return new Hono<Admitted>()
    .get("/backup", async (c) => {
      const refused = refusalOf(c);
      if (refused) {
        return refused;
      }
      return Response.json(
        {
          folders: readFolders(),
          isKeyUnsaved: isBackupKeyUnsaved(),
          isOn: await isBackupReady(),
        },
        { headers: HEADERS }
      );
    })
    .post("/backup/start", limit, async (c) => {
      const refused = refusalOf(c);
      if (refused) {
        return refused;
      }
      const body = StartBody.safeParse(await signInJsonOf(c));
      if (!body.success) {
        return text("not a folder", BAD_REQUEST);
      }
      try {
        const key = startFromPhone(body.data.folder, readFolders());
        return Response.json({ key }, { headers: HEADERS });
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    })
    .post("/backup/key-saved", limit, (c) => {
      const refused = refusalOf(c);
      if (refused) {
        return refused;
      }
      saidKeySaved();
      return Response.json({ isKeyUnsaved: false }, { headers: HEADERS });
    });
};
