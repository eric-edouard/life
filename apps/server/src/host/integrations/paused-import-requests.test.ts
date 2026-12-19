import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEVELOPER_CONTACT } from "../../core/life-names";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { offerPausedImportReports } from "./paused-import-requests";
import type { PausedImport } from "./paused-imports";

const PAUSED: PausedImport = {
  at: "2026-12-01T00:00:00.000Z",
  digest: "abc123def456",
  report: {
    counts: { lines: 12 },
    files: ["<12 hex>.txt"],
    format: "whatsapp-export",
    keys: ["messages"],
  },
  source: "whatsapp",
};

const NOW = new Date("2026-12-15T12:00:00.000Z");
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const tempOffered = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-paused-import-"));
  dirs.push(dir);
  return join(dir, "offered.json");
};

const fakeResolve = async (draft: {
  channel?: string;
  from?: string;
  subject?: string;
  text?: string;
  to: string;
}) => ({
  channel: draft.channel ?? "gmail",
  from: draft.from,
  recent: [],
  subject: draft.subject,
  text: draft.text,
  to: draft.to,
});

describe("offerPausedImportReports", () => {
  test("emits one email draft card to DEVELOPER_CONTACT per digest and skips on repeat", async () => {
    const offeredFile = tempOffered();
    const deps = {
      mailSource: () => ({
        name: "gmail",
        send: { block: async () => undefined },
      }),
      now: () => NOW,
      offeredFile,
      ownAddresses: async () => ["owner@example.com"],
      paused: async () => [PAUSED],
      readChat: fakeResolve,
    };

    const first = await offerPausedImportReports(deps);
    expect(first).toHaveLength(1);
    const card = agentQuestionsNow(NOW).find((c) => c.id === first[0]);
    expect(card).toBeDefined();
    expect(card?.asker).toBe("life");
    expect(card?.draft?.to).toBe(DEVELOPER_CONTACT);
    expect(card?.draft?.from).toBe("owner@example.com");
    expect(card?.draft?.text).toContain('"whatsapp-export"');
    expect(card?.options.find((o) => o.outgoing)?.id).toBe("send");

    // Second pass with same digest creates nothing more.
    const second = await offerPausedImportReports(deps);
    expect(second).toEqual([]);
  });

  test("skips cleanly when no mail sending source is enabled", async () => {
    const offeredFile = tempOffered();
    const created = await offerPausedImportReports({
      mailSource: () => null,
      now: () => NOW,
      offeredFile,
      ownAddresses: async () => ["owner@example.com"],
      paused: async () => [PAUSED],
      readChat: fakeResolve,
    });
    expect(created).toEqual([]);
  });
});
