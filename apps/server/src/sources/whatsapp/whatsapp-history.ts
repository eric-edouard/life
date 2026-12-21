import type { Database } from "bun:sqlite";
import { join } from "node:path";

import { SECOND } from "../../core/clock";
import { hasFullDiskAccessFor, isFileAbsent } from "../../core/file-access";
import { readJson, writeJson } from "../../core/files";
import { openNativeStore } from "../../core/sqlite";
import { withWhatsappArchive } from "../archive/archive-store";
import { ARCHIVE, archiveCheckpointPath } from "../archive/archived";
import { BRIDGES, withBridgeDb } from "../matrix/matrix-homeserver";
import { loginIdsOf } from "../matrix/matrix-login";
import { toAppleS } from "../shared/normalize";
import {
  outgoingWhatsappMessages,
  pendingWhatsappAdoption,
  WHATSAPP_CAPTURE_SHAPE,
} from "./whatsapp-bridge-copy";
import { copyWhatsappHistorySlice, WHATSAPP_COPY_SHAPE } from "./whatsapp-copy";
import {
  readWhatsappLidPhones,
  WHATSAPP,
  whatsappChatKeyOf,
  whatsappChatKeysOf,
} from "./whatsapp-lids";

interface Link {
  login: string;
  linkedAt: number;
}
interface Progress {
  added: number;
  phase:
    | "ready"
    | "copying"
    | "access"
    | "missing"
    | "unverified"
    | "disconnected"
    | "failed"
    | "done";
}
interface Request extends Progress, Link {
  afterPk: number;
  top?: number;
}
const requestPath = (dir: string) =>
  archiveCheckpointPath("whatsapp-history", dir);

function activeLink(dir: string, bridges: string) {
  const link =
    readJson<Link>(archiveCheckpointPath("whatsapp-bridge", dir)) ??
    pendingWhatsappAdoption(dir);
  if (
    !link ||
    link.login.length === 0 ||
    !Number.isFinite(link.linkedAt) ||
    link.linkedAt <= 0
  ) {
    return undefined;
  }
  const ids = loginIdsOf("whatsapp", bridges);
  return ids.length === 1 && ids[0] === link.login ? link : undefined;
}

/** Helpers never open Desktop or the archive. A repeated click cannot reset an active copy. */
export function whatsappHistory(
  action: "status" | "start",
  dir = ARCHIVE,
  bridges = BRIDGES
): Progress {
  const saved = readJson<Request>(requestPath(dir));
  if (action === "status") {
    return saved
      ? { phase: saved.phase, added: saved.added }
      : { phase: "ready", added: 0 };
  }
  const link = activeLink(dir, bridges);
  if (!link) {
    return { phase: "disconnected", added: 0 };
  }
  if (saved?.phase === "copying" && saved.login === link.login) {
    return { phase: saved.phase, added: saved.added };
  }
  const request: Request = {
    phase: "copying",
    added: 0,
    afterPk: 0,
    login: link.login,
    linkedAt: link.linkedAt,
  };
  writeJson(requestPath(dir), request);
  return { phase: request.phase, added: 0 };
}

interface Outgoing {
  chat: string;
  id: string;
  ms: number;
}

/** A contact in common proves nothing. Match a sent stanza with its direct peer and timestamp on both sides. */
function matchesOwner(
  db: Database,
  login: string,
  bridges: string,
  phones: Map<string, string>
) {
  const candidates = withBridgeDb(
    "whatsapp",
    (bridge) => {
      const matches = new Map<string, Outgoing>();
      for (const row of outgoingWhatsappMessages(bridge, login)) {
        matches.set(row.id, row);
      }
      return matches;
    },
    WHATSAPP_CAPTURE_SHAPE,
    bridges
  );
  if (!candidates || candidates.size === 0) return false;
  const rows = db
    .query<{ chat: string; id: string; at: number }, [string]>(`
    select s.ZCONTACTJID as chat, m.ZSTANZAID as id, m.ZMESSAGEDATE as at
    from ZWAMESSAGE m join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
    where m.ZISFROMME = 1 and m.ZSTANZAID in (select value from json_each(?))
      and s.ZCONTACTJID is not null`)
    .all(JSON.stringify([...candidates.keys()]));
  return rows.some((row) => {
    const sentRow = candidates.get(row.id);
    return (
      sentRow !== undefined &&
      Math.abs(row.at - toAppleS(sentRow.ms)) < 2 &&
      whatsappChatKeyOf(row.chat, phones) ===
        whatsappChatKeyOf(sentRow.chat, phones)
    );
  });
}

/** Desktop can span a gap between the last archived message and the first bridge message.
 * Only after matching the bridge, prove a second outgoing direct message against the existing archive. */
function verifyAdoption(
  db: Database,
  link: Link,
  dir: string,
  bridges: string,
  source: string,
  phones: Map<string, string>
) {
  const candidate = pendingWhatsappAdoption(dir);
  if (!candidate) {
    const saved = readJson<Link>(archiveCheckpointPath("whatsapp-bridge", dir));
    return saved?.login === link.login && saved.linkedAt === link.linkedAt;
  }
  if (candidate.login !== link.login || candidate.linkedAt !== link.linkedAt)
    return false;
  return withWhatsappArchive(dir, (archive) => {
    const { last } = archive.nativeSpan();
    if (last === undefined || archive.lastBridgeRow() !== candidate.baseline)
      return false;
    const sent = db
      .query<{ chat: string; id: string; at: number }, [number]>(`
      select s.ZCONTACTJID as chat, m.ZSTANZAID as id, m.ZMESSAGEDATE as at
      from ZWAMESSAGE m join ZWACHATSESSION s on s.Z_PK=m.ZCHATSESSION
      where m.ZISFROMME=1 and m.ZMESSAGEDATE<=? and m.ZSTANZAID<>'' and m.ZSTANZAID not like '%:%'
        and (s.ZCONTACTJID like '%@s.whatsapp.net' or s.ZCONTACTJID like '%@lid')
      order by m.Z_PK desc limit 200`)
      .all(toAppleS(Date.parse(last) + SECOND));
    for (const row of sent) {
      const chat = whatsappChatKeyOf(row.chat, phones);
      if (
        !/^\d+@(s\.whatsapp\.net|lid)$/.test(chat) ||
        chat === `${link.login}@s.whatsapp.net`
      )
        continue;
      for (const key of whatsappChatKeysOf(chat, bridges, source)) {
        const match = archive.bridgeVersion(key, row.id);
        if (
          match?.fromMe === 1 &&
          Math.abs(toAppleS(Date.parse(match.at)) - row.at) < 1
        ) {
          writeJson(archiveCheckpointPath("whatsapp-bridge", dir), candidate);
          return true;
        }
      }
    }
    return false;
  });
}

/** Only the archive loop consumes the request. The proof and slice see the same read-only Desktop snapshot. */
export function copyRequestedWhatsappHistory(
  dir = ARCHIVE,
  bridges = BRIDGES,
  source = WHATSAPP,
  slice = 1000
): number {
  const path = requestPath(dir);
  const request = readJson<Request>(path);
  if (request?.phase !== "copying") return 0;
  const stop = (phase: Progress["phase"]) => {
    writeJson(path, { ...request, phase });
    return 0;
  };
  try {
    const link = activeLink(dir, bridges);
    if (
      !link ||
      link.login !== request.login ||
      link.linkedAt !== request.linkedAt
    )
      return stop("disconnected");
    const file = join(source, "ChatStorage.sqlite");
    if (!hasFullDiskAccessFor(file)) return stop("access");
    if (isFileAbsent(file)) return stop("missing");
    const whatsapp = openNativeStore(file, "whatsapp", WHATSAPP_COPY_SHAPE);
    try {
      const phones = readWhatsappLidPhones(bridges, source);
      const copied = whatsapp.transaction(() => {
        if (
          !matchesOwner(whatsapp, link.login, bridges, phones) ||
          !verifyAdoption(whatsapp, link, dir, bridges, source, phones)
        )
          return undefined;
        return copyWhatsappHistorySlice(
          { dir, source, whatsapp, phones, slice },
          { afterPk: request.afterPk, top: request.top, before: link.linkedAt }
        );
      })();
      if (!copied) return stop("unverified");
      writeJson(path, {
        ...request,
        added: request.added + copied.messages,
        afterPk: copied.lastPk ?? copied.top,
        top: copied.top,
        phase: copied.lastPk === undefined ? "done" : "copying",
      });
      return copied.messages + copied.chatRows;
    } finally {
      whatsapp.close();
    }
  } catch {
    return stop("failed");
  }
}
