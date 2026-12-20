import { join } from "node:path";

/** Machine dir path of Life's linked Codex login marker (`codex-linked`). */
export const codexLinkedMarker = (root: string) => join(root, "codex-linked");

/** Machine dir path of Life's own Codex home (`codex`). */
export const codexHomeUnder = (root: string) => join(root, "codex");
