// The designs app: a viewer over docs/design, themed by assets/brand/tokens.css. The Mac serves it from the live
// checkout, so what it shows is always what the checkout holds: nothing is built, copied or deployed. On the owner's
// Mac (not in the repo): the LaunchAgent `com.ericedouard.life-designs` runs `bun run design` in ~/Work/life, and the
// cloudflared route `https://designs.ericedouard.com` in ~/.cloudflared/config.yml points at its port. Both folders are served at their repo paths, so every design's
// own relative links keep working.
import { execFile, execFileSync } from "node:child_process";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join } from "node:path";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vite";

import {
  BRIEF_FILE,
  CHECK_URL,
  newestCommitsOf,
  ROOT,
  STAMPS_URL,
} from "./src/catalog";
import {
  APP,
  LIFE_UI,
  readComponentOverview,
} from "./src/component-overview-data";

const REPO = join(import.meta.dirname, "../..");
const SERVED = ["docs/design", "assets/brand", BRIEF_FILE];
const LIST = "virtual:design-files";
/** Each shown kind as the In code pages show it, read once at the server's start (nothing generated is committed). */
const OVERVIEW = "virtual:component-overview";
const KINDS = "virtual:shown-kinds";
const TYPES: Record<string, string> = {
  ".css": "text/css",
  ".gif": "image/gif",
  ".html": "text/html",
  ".jpg": "image/jpeg",
  ".js": "text/javascript",
  ".json": "application/json",
  ".md": "text/markdown",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webm": "video/webm",
};

/** The files the app may serve: docs/design's and the brand's in the working tree, committed or not (a new design shows
 *  before it is committed), never one git ignores. */
const servedFiles = () =>
  execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", ...SERVED],
    { cwd: REPO, encoding: "utf8" }
  )
    .split("\n")
    .filter((f) => f !== "" && existsSync(join(REPO, f)));

const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

const BUN = process.versions.bun ? process.execPath : "bun";
const SHOWN_KINDS_CLI = join(REPO, "scripts/gen/shown-kinds.ts");

const readShownKindsCli = (command: "check" | "pages", input?: string) =>
  execFileSync(BUN, [SHOWN_KINDS_CLI, command], {
    cwd: REPO,
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30_000,
  });

const checkShownKindsCli = (
  input: string,
  done: (err: Error | null, stdout: string) => void
) => {
  const child = execFile(
    BUN,
    [SHOWN_KINDS_CLI, "check"],
    {
      cwd: REPO,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 30_000,
    },
    (err, stdout) => {
      done(err, stdout);
    }
  );
  child.stdin?.end(input);
};

/** Each docs/design file's newest commit, in one git log: [path under docs/design, unix seconds]. Read again only
 *  when HEAD moved. */
let commits = { head: "", stamps: [] as [string, number][] };
const commitStamps = () => {
  const head = git("rev-parse", "HEAD").trim();
  if (head !== commits.head) {
    commits = { head, stamps: readCommitStamps() };
  }
  return commits.stamps;
};
const readCommitStamps = () =>
  newestCommitsOf(
    git("log", "--format=%x00%ct", "--name-only", "--", ROOT)
  ).map(([f, t]): [string, number] => [f.slice(ROOT.length), t]);
/** When each docs/design file last changed: its newest commit, and for a file edited or added since, its mtime (read at
 *  each ask, so touching a design shows at once). [path under docs/design, unix seconds]. */
const readChangeStamps = () =>
  commitStamps().concat(
    git(
      "ls-files",
      "--modified",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      ROOT
    )
      .split("\0")
      .filter((f) => f !== "" && existsSync(join(REPO, f)))
      .map((f): [string, number] => [
        f.slice(ROOT.length),
        Math.floor(statSync(join(REPO, f)).mtimeMs / 1000),
      ])
  );

function servedFolders(): Plugin {
  let served = new Set(servedFiles());
  return {
    configureServer: (server) => {
      // A file added or removed changes what is served and listed: read the list again and reload.
      server.watcher.add([...SERVED, APP, LIFE_UI].map((s) => join(REPO, s)));
      server.watcher.on("all", (event, path) => {
        if (
          path.startsWith(`${join(REPO, APP)}/`) ||
          path.startsWith(`${join(REPO, LIFE_UI)}/`) ||
          path.startsWith(`${join(REPO, "docs/design")}/`)
        ) {
          const overview = server.moduleGraph.getModuleById(`\0${OVERVIEW}`);
          if (overview) {
            server.moduleGraph.invalidateModule(overview);
            server.ws.send({ type: "full-reload" });
          }
        }
        if (event !== "add" && event !== "unlink") {
          return;
        }
        served = new Set(servedFiles());
        const list = server.moduleGraph.getModuleById(`\0${LIST}`);
        if (list) {
          server.moduleGraph.invalidateModule(list);
          server.ws.send({ type: "full-reload" });
        }
      });
      // Cloudflare rewrites "no-cache" on .css and .js to its 4-hour browser cache; "no-store" it leaves alone.
      server.middlewares.use((_req, res, next) => {
        const set = res.setHeader.bind(res);
        res.setHeader = (name, value) =>
          set(
            name,
            name.toLowerCase() === "cache-control" ? "no-store" : value
          );
        set("Cache-Control", "no-store");
        next();
      });
      server.middlewares.use((req, res, next) => {
        if (req.url === CHECK_URL && req.method === "POST") {
          // A form's value checked against its kind's real zod schema.
          let body = "";
          req.on("data", (chunk) => {
            body += chunk;
          });
          req.on("end", () => {
            res.setHeader("Content-Type", "application/json");
            const payload = body === "" ? "{}" : body;
            try {
              JSON.parse(payload);
            } catch {
              res.statusCode = 400;
              res.end(JSON.stringify({ issues: [], ok: false }));
              return;
            }
            checkShownKindsCli(payload, (err, stdout) => {
              if (err) {
                res.statusCode = 500;
                res.end(JSON.stringify({ issues: [], ok: false }));
                return;
              }
              res.end(stdout);
            });
          });
          return;
        }
        if ((req.url ?? "").split("?")[0] === STAMPS_URL) {
          // Read at each ask (each page opened), so a fast-forward of the checkout shows with no restart.
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(readChangeStamps()));
          return;
        }
        const path = decodeURIComponent(
          (req.url ?? "").split("?")[0] ?? ""
        ).slice(1);
        if (!served.has(path)) {
          return next();
        }
        res.setHeader(
          "Content-Type",
          TYPES[extname(path)] ?? "application/octet-stream"
        );
        createReadStream(join(REPO, path)).pipe(res);
      });
    },
    load: (id) => {
      if (id === `\0${OVERVIEW}`) {
        return `export default ${JSON.stringify(readComponentOverview())};`;
      }
      if (id === `\0${KINDS}`) {
        return `export default ${readShownKindsCli("pages")};`;
      }
      return id === `\0${LIST}`
        ? `export default ${JSON.stringify([...served].filter((f) => f.startsWith(ROOT) || f === BRIEF_FILE))};`
        : undefined;
    },
    name: "served-folders",
    resolveId: (id) =>
      id === LIST || id === KINDS || id === OVERVIEW ? `\0${id}` : undefined,
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), servedFolders()],
  server: {
    allowedHosts: ["designs.ericedouard.com"],
    // Only what the app and its designs need is reachable through the tunnel, never the rest of the repo.
    fs: {
      allow: [
        import.meta.dirname,
        join(REPO, "docs/design"),
        join(REPO, "assets/brand"),
        join(REPO, "node_modules"),
      ],
    },
    host: "127.0.0.1",
    port: 8766,
    strictPort: true,
  },
});
