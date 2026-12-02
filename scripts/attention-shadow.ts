// Shadow runner CLI for the Unified Attention Observer (Stage 1 filter + Stage 2 observer + sweep).
// Usage: LIFE_OWNER_DATA_DIR=/path/to/copy bun scripts/attention-shadow.ts [--sweep]
import { join } from "node:path";
import { filterAttentionBatch } from "@life/server/src/memory/attention-filter";
import { observeAttention } from "@life/server/src/memory/attention-observer";
import {
  appendAttentionMatter,
  readAttentionMatters,
} from "@life/server/src/memory/attention-store";
import { sweepAttentionMatters } from "@life/server/src/memory/attention-sweep";
import { deletionsNow, MEMORY } from "@life/server/src/memory/memory-files";

const SHADOW_FILE = join(MEMORY, "attention-shadow.jsonl");

if (import.meta.main) {
  const isSweep = process.argv.includes("--sweep");
  if (isSweep) {
    const res = await sweepAttentionMatters({ file: SHADOW_FILE });
    console.log(JSON.stringify(res, null, 2));
  } else {
    const matters = readAttentionMatters(
      deletionsNow(),
      undefined,
      SHADOW_FILE
    );
    const filtered = await filterAttentionBatch([], matters);
    if (filtered.review) {
      const res = await observeAttention({ items: [], matters });
      for (const m of res.applied) {
        appendAttentionMatter(m, SHADOW_FILE);
      }
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(JSON.stringify(filtered, null, 2));
    }
  }
}
