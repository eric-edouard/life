import { expect, test } from "bun:test";

import {
  interpretResticBackup,
  isNoResticRepository,
  listResticSnapshots,
  matchTaggedSnapshotId,
  parseResticSnapshots,
  parseResticSummary,
  parseResticTaggedSnapshotId,
  RESTIC_COMPLETE_TAG,
  RESTIC_INCOMPLETE_ERROR,
  RESTIC_PARTIAL_EXIT,
  resticBackupArgs,
  resticCompleteTagArgs,
  resticForgetArgs,
} from "./restic";

test("no repository there: exit 10, or an older restic's words; any other answer is no answer to this question", () => {
  expect(
    isNoResticRepository(
      1,
      "Fatal: repository does not exist: unable to open config file"
    )
  ).toBe(true);
  expect(isNoResticRepository(10, "")).toBe(true);
  expect(isNoResticRepository(0, "")).toBe(false);
  expect(isNoResticRepository(1, "Fatal: wrong password or no key found")).toBe(
    false
  );
});

test("restic backup exit interpretation treats exit 3 as partial/incomplete, never complete", () => {
  expect(interpretResticBackup(0, "")).toEqual({
    complete: true,
    partial: false,
  });
  expect(interpretResticBackup(RESTIC_PARTIAL_EXIT, "some warning")).toEqual({
    complete: false,
    error: RESTIC_INCOMPLETE_ERROR,
    partial: true,
  });
  expect(interpretResticBackup(1, "Fatal: repository is locked\n")).toEqual({
    complete: false,
    error: "restic backup: Fatal: repository is locked",
    partial: false,
  });
});

test("restic args qualify snapshots by component and host, adding complete only post-exit-0 and scoping forget to complete", () => {
  const lifeBackup = resticBackupArgs("life", "/tmp/staging");
  expect(lifeBackup).toContain("--host");
  expect(lifeBackup).toContain("life");
  expect(lifeBackup).toContain("--tag");
  expect(lifeBackup).not.toContain(RESTIC_COMPLETE_TAG);

  const voiceBackup = resticBackupArgs("voice", "/tmp/voice", { json: false });
  expect(voiceBackup).not.toContain("--json");
  expect(voiceBackup).toContain("voice");
  expect(voiceBackup).not.toContain(RESTIC_COMPLETE_TAG);

  expect(resticCompleteTagArgs("snap1234")).toEqual([
    "tag",
    "--add",
    "complete",
    "snap1234",
  ]);
  expect(resticForgetArgs("life")).toContain("daily,life,complete");
  expect(resticForgetArgs("voice")).toContain("daily,voice,complete");
});

test("parseResticSummary reads trailing JSON summary and ignores trailing non-JSON diagnostics", () => {
  expect(
    parseResticSummary(
      '{"message_type":"status"}\n{"message_type":"summary","snapshot_id":"abc12345","total_bytes_processed":42}\n'
    )
  ).toEqual({
    message_type: "summary",
    snapshot_id: "abc12345",
    total_bytes_processed: 42,
  } as never);
  expect(
    parseResticSummary(
      '{"message_type":"summary","snapshot_id":"trail999","total_bytes_processed":9}\nWarning: trailing diagnostic line\n'
    )?.snapshot_id
  ).toBe("trail999");
  expect(parseResticSummary("not-json")).toBeUndefined();
  expect(parseResticSummary('{"total_bytes_processed":42}')).toBeUndefined();
});

test("restic tag reports the replacement before the summary and keeps an unchanged ID", () => {
  const changed =
    '{"message_type":"changed","old_snapshot_id":"old","new_snapshot_id":"new"}';
  expect(
    parseResticTaggedSnapshotId(
      `${changed}\r\n{"message_type":"summary","changed_snapshots":1}`,
      "old"
    )
  ).toBe("new");
  expect(
    parseResticTaggedSnapshotId(
      '{"message_type":"summary","changed_snapshots":0}',
      "old"
    )
  ).toBe("old");
});

test("parseResticSnapshots and listResticSnapshots sort newest-first and fail closed on bad JSON or non-zero exit", async () => {
  const parsed = parseResticSnapshots(
    JSON.stringify([
      { id: "older", time: "2026-12-01T10:00:00Z" },
      { id: "newer", original: "orig-1", time: "2026-12-02T10:00:00Z" },
    ])
  );
  expect(parsed?.map((s) => s.id)).toEqual(["newer", "older"]);
  expect(parseResticSnapshots("[]")).toEqual([]);
  expect(parseResticSnapshots("not-json")).toBeUndefined();
  expect(parseResticSnapshots('[{"id":""}]')).toBeUndefined();

  const seen: string[][] = [];
  const ok = await listResticSnapshots(
    "/custom/restic",
    {},
    { host: "life", tags: "daily,life,complete" },
    (cmd) => {
      seen.push(cmd);
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify([
          { id: "snap-1", time: "2026-12-03T00:00:00Z" },
        ]),
      });
    }
  );
  expect(seen).toEqual([
    [
      "/custom/restic",
      "snapshots",
      "--json",
      "--host",
      "life",
      "--tag",
      "daily,life,complete",
    ],
  ]);
  expect(ok?.[0]?.id).toBe("snap-1");
  expect(
    await listResticSnapshots(
      "restic",
      {},
      { host: "life", tags: "daily,life,complete" },
      () => Promise.resolve({ code: 1, stdout: "[]" })
    )
  ).toBeUndefined();
});

test("matchTaggedSnapshotId finds rewritten snapshot by original ID and ignores invalid JSON", () => {
  expect(
    matchTaggedSnapshotId(
      JSON.stringify([
        { id: "snap-other", original: "orig-other" },
        { id: "snap-new", original: "orig-1" },
      ]),
      "orig-1"
    )
  ).toBe("snap-new");
  expect(matchTaggedSnapshotId("[]", "orig-1")).toBeUndefined();
  expect(matchTaggedSnapshotId("not-json", "orig-1")).toBeUndefined();
});
