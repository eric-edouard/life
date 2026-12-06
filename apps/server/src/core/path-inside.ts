// Paths-free (pi's extension loads it, and jiti cannot load `core/paths.ts`).
import { isAbsolute, relative, sep } from "node:path";

/**
 * `path` relative to `root` when it sits inside it (`""` for `root` itself), else null: above it, or on another Windows
 * drive, where `relative` gives an absolute path. `paths` is this system's; a test passes `win32`.
 */
export function pathInside(
  root: string,
  path: string,
  paths = { isAbsolute, relative, sep }
) {
  const r = paths.relative(root, path);
  // Above it is `..` as a whole part: `..agents` is a child.
  return r === ".." || r.startsWith(`..${paths.sep}`) || paths.isAbsolute(r)
    ? null
    : r;
}
