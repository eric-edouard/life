// Shadow runner CLI for the Unified Attention Observer (Stage 1 filter + Stage 2 observer + sweep).
// Usage:
//   LIFE_OWNER_DATA_DIR=/path/to/copy bun scripts/attention-shadow.ts --sweep
//   LIFE_OWNER_DATA_DIR=/path/to/copy bun scripts/attention-shadow.ts --batch /path/to/items.json
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AttentionBatchItem,
  filterAttentionBatch,
} from "@life/server/src/memory/attention-filter";
import { observeAttention } from "@life/server/src/memory/attention-observer";
import {
  appendAttentionMatter,
  readAttentionMatters,
} from "@life/server/src/memory/attention-store";
import { sweepAttentionMatters } from "@life/server/src/memory/attention-sweep";
import { deletionsNow, MEMORY } from "@life/server/src/memory/memory-files";
import { readPeople } from "@life/server/src/memory/who";

const SHADOW_FILE = join(MEMORY, "attention-shadow.jsonl");

if (import.meta.main) {
  const batchIdx = process.argv.indexOf("--batch");
  const batchFile = batchIdx >= 0 ? process.argv[batchIdx + 1] : undefined;
  if (batchFile) {
    const items = JSON.parse(
      readFileSync(batchFile, "utf8")
    ) as AttentionBatchItem[];
    const { refOf } = await readPeople();
    const matters = readAttentionMatters(deletionsNow(), refOf, SHADOW_FILE);
    const filtered = await filterAttentionBatch(items, matters, { refOf });
    if (filtered.review) {
      const res = await observeAttention({ items, matters });
      for (const m of res.applied) {
        appendAttentionMatter(m, SHADOW_FILE);
      }
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(JSON.stringify(filtered, null, 2));
    }
  } else {
    const res = await sweepAttentionMatters({ file: SHADOW_FILE });
    console.log(JSON.stringify(res, null, 2));
  }
}
