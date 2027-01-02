import { join } from "node:path";

import { clock, DAY } from "../../core/clock";
import { readJson } from "../../core/files";
import { DEVELOPER_CONTACT, LIFE_ASKER } from "../../core/life-names";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { writePrivate } from "../../core/secret";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { resolveDraft } from "../../memory/owner-requests/requests-for-owner";
import { enabledSources } from "../../memory/units/sources";
import type { PausedImport } from "./paused-imports";
import { pausedImportsNow } from "./paused-imports";

// Deterministic card for export copies Life cannot read yet (`pausedImportsNow`): offers the zero-PII shape report
// as a mail draft to `DEVELOPER_CONTACT` once per report digest, with no agent or model call. Sent only on his Send.

const offeredFilePath = () =>
  join(LIFE_STATE_DIR, "paused-imports-offered.json");
const OFFER_DEADLINE_MS = 14 * DAY;
const MAX_DRAFT_CHARS = 4000;

export interface OfferPausedImportsDeps {
  mailSource?: () => {
    name: string;
    ownAccounts?: () => { allOwnAddresses: string[] };
    send: { block: () => Promise<string | undefined> };
  } | null;
  now?: () => Date;
  offeredFile?: string;
  ownAddresses?: () => Promise<string[]> | string[];
  paused?: () => Promise<readonly PausedImport[]>;
  readChat?: typeof resolveDraft;
}

const readOffered = (path: string): string[] => {
  const raw = readJson<unknown>(path);
  return Array.isArray(raw)
    ? raw.filter((x): x is string => typeof x === "string")
    : [];
};

const writeOffered = (path: string, digests: readonly string[]) =>
  writePrivate(path, JSON.stringify([...new Set(digests)]));

/** The deterministic card payload for one paused export's structural report (no messages or personal content). */
export function pausedImportRequestOf(
  p: PausedImport,
  mail: { channel: string; from: string; isSendBlocked: boolean },
  now: Date
) {
  const reportJson = JSON.stringify(
    { report: p.report, source: p.source },
    null,
    2
  ).slice(0, MAX_DRAFT_CHARS);
  return {
    ask: "Send export structure to Life's developer",
    context: `Life paused importing this ${p.source} export because its format isn't recognized yet. Only file-name patterns, keys, and counts are included — no messages or personal content. The import resumes by itself after an update.`,
    deadline: new Date(now.getTime() + OFFER_DEADLINE_MS).toISOString(),
    draft: {
      channel: mail.channel,
      from: mail.from,
      subject: `Paused ${p.source} export format (${p.report.format})`,
      text: reportJson,
      to: DEVELOPER_CONTACT,
    },
    onSilence: null,
    options: mail.isSendBlocked
      ? [
          { id: "done", label: "Sent it myself" },
          { icon: "drop", id: "skip", label: "Skip" },
        ]
      : [
          { id: "send", label: "Send", outgoing: true as const },
          { icon: "drop", id: "skip", label: "Don't send" },
        ],
    question:
      "Life can't read this export yet. Send its structure (no messages) to Life's developer so an update can read it?",
    recommended: mail.isSendBlocked ? "done" : "send",
    title: `Send ${p.source} export structure`,
  };
}

/**
 * Emits one owner-request email draft card per unread paused export digest, once ever, when a mail send source and
 * owner mail address are available. Never sends on its own; skips silently when mail isn't configured.
 */
export async function offerPausedImportReports(
  deps: OfferPausedImportsDeps = {}
): Promise<string[]> {
  const paused = await (deps.paused ?? pausedImportsNow)();
  if (paused.length === 0) {
    return [];
  }
  const offeredPath = deps.offeredFile ?? offeredFilePath();
  const offered = new Set(readOffered(offeredPath));
  const pending = paused.filter((p) => !offered.has(p.digest));
  if (pending.length === 0) {
    return [];
  }
  const mailSource =
    deps.mailSource === undefined
      ? (enabledSources().find(
          (s) => s.kind === "mail" && s.send !== undefined
        ) ?? null)
      : deps.mailSource();
  if (!mailSource?.send) {
    return [];
  }
  const [from] = deps.ownAddresses
    ? await deps.ownAddresses()
    : (mailSource.ownAccounts?.().allOwnAddresses ?? []);
  if (from === undefined || from === "") {
    return [];
  }
  const isSendBlocked = Boolean(await mailSource.send.block());
  const now = (deps.now ?? clock)();
  const created: string[] = [];
  for (const p of pending) {
    try {
      const ask = pausedImportRequestOf(
        p,
        { channel: mailSource.name, from, isSendBlocked },
        now
      );
      const res = await submitOwnerRequest(
        LIFE_ASKER,
        ask,
        now,
        deps.readChat ?? resolveDraft
      );
      if ("id" in res && typeof res.id === "string") {
        offered.add(p.digest);
        writeOffered(offeredPath, [...offered]);
        created.push(res.id);
      }
    } catch (error) {
      log("paused_imports.offer", {
        ...errorOf(error),
        digest: p.digest,
        ok: false,
        source: p.source,
      });
    }
  }
  return created;
}
