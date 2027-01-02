// A fake restic for restic.test.ts, compiled there so it runs as a binary on any OS. Logs each call (and whether the
// password came) to `calls` beside it, answers like restic: before `init`, exit 10 (or an older restic's exit 1 and
// words while `old` exists); a JSON summary for `backup`, exit 1 while `fail` exists, exit 3 while `partial` does.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";

const dir = dirname(process.execPath);
const there = (name: string) => existsSync(join(dir, name));
const args = process.argv.slice(2);
const { RESTIC_PASSWORD, RESTIC_REPOSITORY } = process.env;
appendFileSync(
  join(dir, "calls"),
  `${args.join(" ")} pw=${RESTIC_PASSWORD} repo=${RESTIC_REPOSITORY}\n`
);
if (args[0] === "cat" && !there("inited")) {
  if (there("old")) {
    process.stderr.write(
      "Fatal: unable to open config file: stat: no such file\n"
    );
  }
  process.exit(there("old") ? 1 : 10);
}
if (args[0] === "init") {
  writeFileSync(join(dir, "inited"), "");
}
if (args[0] === "cat" && args[1] === "lock") {
  process.stdout.write(
    JSON.stringify({
      exclusive: true,
      hostname: hostname(),
      pid: 2147483647,
      time: "2026-01-01T00:00:00Z",
    })
  );
  process.exit(0);
}
if (
  there(`locked-${args[0]}`) &&
  RESTIC_REPOSITORY !== undefined &&
  existsSync(join(RESTIC_REPOSITORY, "locks", Bun.SHA256.hash("lock", "hex")))
) {
  process.stderr.write(
    JSON.stringify({
      code: 11,
      message: "repository is already locked exclusively",
    })
  );
  process.exit(11);
}
if (args[0] === "backup") {
  if (there("hang-backup")) {
    await Bun.sleep(10_000);
  }
  if (there("fail")) {
    process.stderr.write("Fatal: repository is locked\n");
    process.exit(1);
  }
  process.stdout.write('{"message_type":"status"}\n');
  process.stdout.write(
    '{"message_type":"summary","data_added":1234,"snapshot_id":"5f2d0e1c9a"}\n'
  );
  process.exit(there("partial") ? 3 : 0);
}
if (args[0] === "check" && there("fail-check")) {
  process.stderr.write("Fatal: damaged pack in repository\n");
  process.exit(1);
}
if (args[0] === "tag") {
  if (there("tag-no-change")) {
    process.stdout.write(
      `${JSON.stringify({ changed_snapshots: 0, message_type: "summary" })}\n`
    );
  } else {
    process.stdout.write(
      `${JSON.stringify({
        message_type: "changed",
        new_snapshot_id: "9a8b7c6d5e",
        old_snapshot_id: "5f2d0e1c9a",
      })}\n${JSON.stringify({ changed_snapshots: 1, message_type: "summary" })}\n`
    );
  }
}
if (args[0] === "snapshots") {
  const requested = args[1] ?? "";
  const matchesTagged =
    requested === "9a8b7c6d5e" ||
    "9a8b7c6d5e000000000000000000000000000000000000000000000000000000".startsWith(
      requested
    );
  const output =
    there("missing-snapshot") || !matchesTagged
      ? "[]"
      : JSON.stringify([
          {
            id: "9a8b7c6d5e000000000000000000000000000000000000000000000000000000",
            original: "5f2d0e1c9a",
            tags: ["cold-packs", "voice", "complete"],
          },
        ]);
  process.stdout.write(`${output}\n`);
}
