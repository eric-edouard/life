import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeJson } from "../../core/files";
import { readOrCreateHostId } from "../../core/host-lease";
import { readSettings, setSettings } from "../../core/settings";
import { storageEncryptionEligibilityOf } from "../platform/host-platform";
import { BACKUP_STATUS } from "./backup-status";
import {
  hasLocalVoiceRecordings,
  encryptionBackupCutoff,
  isBackupVerifiedHere,
  readStorageEncryptionEligibility,
  voiceBackupStatusFileOf,
} from "./storage-encryption-gate";

const makeTempDir = (prefix: string) =>
  mkdtempSync(join(tmpdir(), `life-gate-${prefix}-`));

describe("readStorageEncryptionEligibility", () => {
  test("enforces backup on, verifiedAt, no verifyError, matching verifiedHostId, readable key, saved key, and voice backup when recordings exist", () => {
    const prevSettings = readSettings();
    const prevBackup = BACKUP_STATUS;
    const machineDir = makeTempDir("machine");
    const keyPath = join(machineDir, "backup.key");
    const voiceFile = voiceBackupStatusFileOf(machineDir);
    const hostId = readOrCreateHostId(machineDir);
    const repo = join(machineDir, "repo");
    const read = (hasVoice = false, after?: number) =>
      storageEncryptionEligibilityOf(
        readStorageEncryptionEligibility({
          after,
          backupKeyPath: keyPath,
          hasVoiceRecordings: () => hasVoice,
          machineDir,
          voiceBackupFile: voiceFile,
        })
      );

    try {
      // 1. Backup off -> no_backup.
      setSettings({ backup: null });
      expect(read()).toEqual({ eligible: false, reason: "no_backup" });

      // 2. Backup on, no verifiedAt -> no_backup.
      setSettings({ backup: { repository: repo } });
      writeJson(prevBackup, { okAt: "2026-12-31T00:00:00.000Z" });
      expect(read()).toEqual({ eligible: false, reason: "no_backup" });

      // 3. verifyError present -> no_backup.
      writeJson(prevBackup, {
        verifiedAt: "2026-12-31T00:00:00.000Z",
        verifiedHostId: hostId,
        verifyError: "restic check failed",
      });
      expect(read()).toEqual({ eligible: false, reason: "no_backup" });

      // 4. verifiedHostId from another computer -> no_backup.
      writeJson(prevBackup, {
        verifiedAt: "2026-12-31T00:00:00.000Z",
        verifiedHostId: "other-host-id-1234",
      });
      expect(read()).toEqual({ eligible: false, reason: "no_backup" });

      // 5. Verified here, but backup key missing/unreadable -> key_unreadable.
      writeJson(prevBackup, {
        verifiedAt: "2026-12-31T00:00:00.000Z",
        verifiedHostId: hostId,
      });
      expect(read()).toEqual({ eligible: false, reason: "key_unreadable" });

      // 6. Readable key, no voice recordings -> eligible.
      writeFileSync(keyPath, "synthetic-recovery-key\n");
      expect(read(false)).toEqual({ eligible: true });

      // 7. Voice recordings exist, no verified voice backup -> no_voice_backup.
      expect(read(true)).toEqual({
        eligible: false,
        reason: "no_voice_backup",
      });

      // 8. Voice backup verified on wrong host -> no_voice_backup.
      mkdirSync(join(machineDir, "voice"), { recursive: true });
      writeJson(voiceFile, {
        verifiedAt: "2026-12-31T00:00:00.000Z",
        verifiedHostId: "other-host-id-1234",
      });
      expect(read(true)).toEqual({
        eligible: false,
        reason: "no_voice_backup",
      });

      // 9. Voice backup verified on this host with no error -> eligible.
      writeJson(voiceFile, {
        verifiedAt: "2026-12-31T00:00:00.000Z",
        verifiedHostId: hostId,
        verifiedSnapshot: "abc12345",
      });
      expect(read(true)).toEqual({ eligible: true });
      const swap = Date.now() - 10_000;
      const verified = {
        verifiedHostId: hostId,
        verifiedAt: new Date(swap + 5000).toISOString(),
      };
      writeJson(prevBackup, {
        ...verified,
        verifiedAt: new Date(Date.now() - 49 * 3600000).toISOString(),
      });
      expect(
        readStorageEncryptionEligibility({
          machineDir,
          backupKeyPath: keyPath,
          after: encryptionBackupCutoff(Date.now()),
          hasVoiceRecordings: () => false,
        }).hasOldBackup
      ).toBe(true);
      writeJson(prevBackup, verified);
      writeJson(voiceFile, verified);
      expect(read(true, swap).eligible).toBe(true);
      for (const path of [prevBackup, voiceFile]) {
        for (const issue of [
          { verifiedAt: new Date(swap).toISOString() },
          { verifiedAt: new Date(Date.now() + 60_000).toISOString() },
          { verifiedHostId: "other" },
          { error: "backup failed" },
          { verifyError: "check failed" },
        ]) {
          writeJson(path, { ...verified, ...issue });
          expect(read(true, swap).eligible).toBe(false);
        }
        writeJson(path, verified);
      }
    } finally {
      setSettings({ backup: prevSettings.backup ?? null });
      rmSync(prevBackup, { force: true });
      rmSync(machineDir, { force: true, recursive: true });
    }
  });

  test("hasLocalVoiceRecordings fails closed on unreadable store or audio files, and returns false when neither exists", () => {
    const dir = makeTempDir("voice-detect");
    const audioDir = join(dir, "voice", "audio");
    const watchDir = join(dir, "watch");
    try {
      // Neither voice/audio nor watch/voice.sqlite exists -> false (never holds back installs without recordings).
      expect(hasLocalVoiceRecordings({ audioDir, watchDir })).toBe(false);

      // A file in voice/audio with no store -> true.
      mkdirSync(join(audioDir, "blocks"), { recursive: true });
      writeFileSync(join(audioDir, "blocks", "1-a.ogg"), "audio");
      expect(hasLocalVoiceRecordings({ audioDir, watchDir })).toBe(true);

      // Empty voice/audio + corrupt/unreadable voice.sqlite -> true (fail closed).
      rmSync(audioDir, { force: true, recursive: true });
      mkdirSync(watchDir, { recursive: true });
      writeFileSync(join(watchDir, "voice.sqlite"), "not-a-valid-sqlite-file");
      expect(hasLocalVoiceRecordings({ audioDir, watchDir })).toBe(true);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

test("the verified backup must be less than 48 hours old", () => {
  const now = Date.now();
  for (const hours of [47, 48]) {
    expect(
      isBackupVerifiedHere(
        {
          verifiedAt: new Date(now - hours * 3600000).toISOString(),
          verifiedHostId: "here",
        },
        "here",
        encryptionBackupCutoff(now)
      )
    ).toBe(hours === 47);
  }
});
