import { userInfo } from "node:os";

import { plugin } from "bun";

// Preloaded into the made-up Life by `everyday-asks.ts`: its Messages are the script's own file, which macOS opens, so
// Life asks for Full Disk Access only before this account's real folders, which the sandbox refuses anyway.
plugin({
  name: "made-up-messages",
  setup: (build) => {
    build.onLoad(
      { filter: /apps\/server\/src\/core\/file-access\.ts$/u },
      async ({ path }) => ({
        contents: (await Bun.file(path).text()).replaceAll(
          "join(homedir(),",
          `join(${JSON.stringify(userInfo().homedir)},`
        ),
        loader: "ts",
      })
    );
  },
});
