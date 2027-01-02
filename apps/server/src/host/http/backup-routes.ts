import { Hono } from "hono";
import { z } from "zod";

import { sha256Hex } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  cloudFoldersOf,
  foldersToOffer,
  readRecoveryKey,
  readUnsavedKey,
  saidKeySaved,
  startBackup,
} from "../backups/backup";
import { HEADERS, text } from "../connector/connector-http";
import {
  mayAskForRecoveryKey,
  recordRecoveryKeyKept,
} from "../connector/oauth-store";
import {
  isBackupKeyUnsaved,
  isRecoveryKeyUnconfirmed,
} from "../platform/backup-target";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";
import {
  signInBodyLimit,
  signInJsonOf,
  signInRefusalOf,
} from "./sign-in-routes";

// Backup from the phone (his "Yes, to all" of 23 Dec 2026; plan/2026-12-23-phone-onboarding.md, power 3): `GET /backup` for both owner apps,
// `POST /backup/start` and `POST /backup/key-saved`, his phone's app only and over the Mac link only. Never a connector
// tool, never an agent: the start's answer is the backup's key, which is never logged and is told until the phone says it
// has it. `POST /recovery-key`, for the same phone over the same link, tells each paired phone the key by itself, until that
// phone says it has it: nobody has to save one (plan/2027-01-02-encrypt-new-installs.md, "The key").

const BAD_REQUEST = 400;

const SavedBody = z
  .object({ keyId: z.string().regex(/^[a-f0-9]{16}$/u) })
  .strict();
const StartBody = z.object({ folder: z.string().min(1).max(4096) }).strict();

/**
 * Starts the backup in one of the cloud folders this computer offers, and answers its key. Asked again after a lost
 * answer, it is the same key: a backup is never started twice, and a key he saved is never told again.
 */
const startFromPhone = (
  folder: string,
  folders: ReturnType<typeof cloudFoldersOf>
): string => {
  if (!folders.some(({ path }) => path === folder)) {
    throw new Error(
      "Life can’t put a backup in that folder anymore. Try again."
    );
  }
  return isBackupKeyUnsaved() ? readUnsavedKey() : startBackup(folder, "tap");
};

/** Both phones name a stored key by the first eight bytes of its digest. */
const keyIdOf = (key: string) => sha256Hex(key).slice(0, 16);

/** This computer's key, none when it has none or can't read it. */
const keyOrNone = (): string | undefined => {
  try {
    return readRecoveryKey();
  } catch (error: unknown) {
    log("run.error", { ...errorOf(error), step: "recovery-key" });
    return undefined;
  }
};

/** `GET /backup`, `POST /backup/start`, `POST /backup/key-saved` and `POST /recovery-key`. */
export const backupRoutes = (
  readFolders: () => ReturnType<typeof cloudFoldersOf> = cloudFoldersOf
): Hono<Admitted> => {
  const limit = signInBodyLimit();
  const phoneOnly = requireOwnerRoute("phone", { macLink: true });
  return new Hono<Admitted>()
    .get(
      "/backup",
      requireOwnerRoute("phoneOrMac", {
        appMessage: "his phone's app only",
        macLink: true,
      }),
      () =>
        Response.json(
          {
            folders: foldersToOffer(readFolders()),
            isKeyUnsaved: isBackupKeyUnsaved(),
          },
          { headers: HEADERS }
        )
    )
    .post("/backup/start", phoneOnly, limit, async (c) => {
      const body = StartBody.safeParse(await signInJsonOf(c));
      if (!body.success) {
        return text("not a folder", BAD_REQUEST);
      }
      try {
        const key = startFromPhone(
          body.data.folder,
          foldersToOffer(readFolders())
        );
        return Response.json({ key }, { headers: HEADERS });
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    })
    .post("/backup/key-saved", phoneOnly, limit, async (c) => {
      const body = SavedBody.safeParse(await signInJsonOf(c));
      if (!body.success) return text("Missing backup key ID", BAD_REQUEST);
      const key = keyOrNone();
      const { clientId } = c.get("auth");
      const { keyId } = body.data;
      // Waiting for anyone, or for this phone.
      if (
        key === undefined ||
        !(isRecoveryKeyUnconfirmed() || mayAskForRecoveryKey(clientId, keyIdOf(key)))
      ) {
        return text("No readable backup key is waiting.", 409);
      }
      if (keyIdOf(key) !== keyId) {
        return text("This backup key is no longer waiting.", 409);
      }
      recordRecoveryKeyKept(clientId, keyId);
      saidKeySaved();
      return Response.json({ isKeyUnsaved: false }, { headers: HEADERS });
    })
    .post("/recovery-key", phoneOnly, (c) => {
      const key = keyOrNone();
      const isTold =
        key !== undefined &&
        mayAskForRecoveryKey(c.get("auth").clientId, keyIdOf(key));
      return Response.json({ key: isTold ? key : null }, { headers: HEADERS });
    });
};
