import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { clearAudioParts, diskAudioStore, storeAudio } from "./audio-store";

const orderingProblems = (
  calls: string[],
  existing = false,
  directorySync = process.platform !== "win32"
) => {
  const returned = calls.indexOf("return");
  const synced = calls.indexOf("file sync");
  const renamed = calls.indexOf("rename");
  const directories = calls.flatMap((call, i) =>
    call.startsWith("directory sync:") ? [i] : []
  );
  return [
    ...(synced === -1 ? ["file not synced"] : []),
    ...(existing || (calls.indexOf("write") < synced && synced < renamed)
      ? []
      : ["publication before sync"]),
    ...(directorySync &&
    (directories.length === 0 ||
      directories.some(
        (i) => i <= (existing ? synced : renamed) || i >= returned
      ))
      ? ["directory not synced before return"]
      : []),
  ];
};

test("voice-a-polish-durable-custody: file and ancestor sync precede success, including an existing publication", async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), "voice-durability-"));
  const realOpen = fs.open;
  const realRename = fs.rename;
  const calls: string[] = [];
  const open = spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await realOpen(...args);
    const sync = handle.sync.bind(handle);
    const write = handle.writeFile.bind(handle);
    spyOn(handle, "sync").mockImplementation(() => {
      const target = typeof args[0] === "string" ? args[0] : args[0].toString();
      calls.push(args[1] === "r" ? `directory sync:${target}` : "file sync");
      return sync();
    });
    spyOn(handle, "writeFile").mockImplementation((...data) => {
      calls.push("write");
      return write(...data);
    });
    return handle;
  });
  const rename = spyOn(fs, "rename").mockImplementation((...args) => {
    calls.push("rename");
    return realRename(...args);
  });
  try {
    const store = diskAudioStore(dir);
    const key = "pages/new-source/1-a.bin";
    await store.put(key, new Uint8Array([1, 2]));
    calls.push("return");
    expect(orderingProblems(calls)).toEqual([]);
    const expectedFolders =
      process.platform === "win32"
        ? []
        : [
            join(dir, "pages/new-source"),
            join(dir, "pages"),
            dir,
            dirname(dir),
          ];
    expect(
      expectedFolders.filter(
        (folder) => !calls.includes(`directory sync:${folder}`)
      )
    ).toEqual([]);
    // This same validator rejects the regression when either required flush disappears.
    expect(
      orderingProblems(calls.filter((c) => c !== "file sync"))
    ).not.toEqual([]);
    expect(
      orderingProblems(
        calls.filter((c) => !c.startsWith("directory sync:")),
        false,
        true
      )
    ).not.toEqual([]);
    calls.length = 0;
    await store.put(key, new Uint8Array([9]));
    calls.push("return");
    expect(orderingProblems(calls, true)).toEqual([]);
    expect(calls).not.toContain("write");
    expect(calls).not.toContain("rename");
    expect(await store.get(key)).toEqual(new Uint8Array([1, 2]));
  } finally {
    open.mockRestore();
    rename.mockRestore();
    await fs.rm(dir, { force: true, recursive: true });
  }
});

test("voice-a-polish-durable-custody: a failed file flush refuses custody and removes its temporary object", async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), "voice-durability-"));
  const realOpen = fs.open;
  const open = spyOn(fs, "open").mockImplementation(async (...args) => {
    const file = await realOpen(...args);
    if (args[1] === "wx") {
      spyOn(file, "sync").mockRejectedValue(
        new Error("injected flush failure")
      );
    }
    return file;
  });
  try {
    const store = diskAudioStore(dir);
    await expect(store.put("pages/a.bin", new Uint8Array([1]))).rejects.toThrow(
      "injected flush failure"
    );
    expect(await store.get("pages/a.bin")).toBeNull();
    expect(await fs.readdir(join(dir, "pages"))).toEqual([]);
    expect(await storeAudio(store, "pages/a.bin", new Uint8Array([1]))).toBe(
      false
    );
  } finally {
    open.mockRestore();
    await fs.rm(dir, { force: true, recursive: true });
  }
});

test("voice-a-polish-durable-custody: startup sweeps crash leftovers and preserves published audio", async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), "voice-parts-"));
  try {
    await fs.mkdir(join(dir, "pages/source"), { recursive: true });
    await fs.writeFile(
      join(dir, "pages/source/1-a.bin.uuid.part"),
      "unfinished"
    );
    await fs.writeFile(join(dir, "pages/source/1-a.bin"), "kept");
    await clearAudioParts(dir);
    expect(await fs.readdir(join(dir, "pages/source"))).toEqual(["1-a.bin"]);
  } finally {
    await fs.rm(dir, { force: true, recursive: true });
  }
});
