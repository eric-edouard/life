import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { phoneLifeWorkIn } from "../../apps/voice/scripts/dsyms";

// Regression life-work-told-when-live: a phone build's kept record names the Life work of the tree it was built from,
// never the installer's checkout (which may be newer or older).
const treeWith = (shipped: Record<string, string[]> | null) => {
  const tree = mkdtempSync(join(tmpdir(), "tree-"));
  if (shipped) {
    const dir = join(tree, "apps/server/src/desk/t3");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "life-work-shipped.json"), JSON.stringify(shipped));
  }
  return tree;
};

test("the built tree's phone work, not the installer's", () => {
  const installer = treeWith({
    lw_000000000a: ["phone"],
    lw_000000000b: ["mac", "phone"],
  });
  const built = treeWith({ lw_000000000a: ["phone"], lw_000000000c: ["mac"] });
  expect(phoneLifeWorkIn(built)).toEqual(["lw_000000000a"]);
  expect(phoneLifeWorkIn(installer)).toEqual([
    "lw_000000000a",
    "lw_000000000b",
  ]);
  // A commit from before the file existed carries none.
  expect(phoneLifeWorkIn(treeWith(null))).toEqual([]);
});
