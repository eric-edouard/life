import { expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { voiceServer } from "../test-data/store-fixtures";
import {
  call,
  readOwnerOnly,
  VOICE_SERVER_WRITES,
  writeVoiceServer,
} from "./voice-server-call";

test("a file others can read is refused on the Mac and read on Windows, whose mode bits are not permissions", () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-secrets-"));
  const file = join(dir, "secrets.json");
  try {
    writeFileSync(file, "{}");
    chmodSync(file, 0o666);
    expect(() => readOwnerOnly(file, false)).toThrow("readable by others");
    expect(readOwnerOnly(file, true)).toBe("{}");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

// Voice 3 (architecture audit, 9 Dec 2026): a write passed as a read skipped the log and the measured copy's refusal.
test("every write to the voice server is one of its contract's routes, and a write outside the list or passed as a read is refused before it is sent (case voice-writes-one-door)", async () => {
  const contract = z
    .object({
      paths: z.record(z.string(), z.record(z.string(), z.unknown())),
    })
    .parse(
      JSON.parse(
        readFileSync(
          join(import.meta.dir, "../../../voice-server/openapi.json"),
          "utf8"
        )
      )
    );
  for (const write of VOICE_SERVER_WRITES) {
    const [method = "", path = ""] = write.split(" ");
    expect(contract.paths[path]?.[method.toLowerCase()], write).toBeDefined();
  }
  const fetched = spyOn(globalThis, "fetch");
  try {
    await expect(call("/notifications", { body: {} })).rejects.toThrow(
      "not a read"
    );
    await expect(call("/not-a-read")).rejects.toThrow("VOICE_SERVER_READS");
    await expect(call("/search/extra", { body: {} })).rejects.toThrow(
      "VOICE_SERVER_READS"
    );
    await expect(
      writeVoiceServer({ method: "DELETE", path: "/people/x" })
    ).rejects.toThrow("not in VOICE_SERVER_WRITES");
    expect(fetched).not.toHaveBeenCalled();
  } finally {
    fetched.mockRestore();
  }
});

test("voice reads bypass local proxies and reject redirects with their status", async () => {
  const server = voiceServer({});
  const sent = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, { status: 307 })
  );
  try {
    await expect(
      call("/search", { body: { text: "synthetic" } })
    ).rejects.toMatchObject({ status: 307 });
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      proxy: false,
      redirect: "manual",
    });
  } finally {
    sent.mockRestore();
    server.close();
  }
});
