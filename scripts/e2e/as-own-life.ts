import { plugin } from "bun";

// Preloaded into the made-up Life's agent service by `everyday-asks.ts`: its agents get the tools and words a person's
// own Life gives, which Life keeps from a second Life. The gateway keeps the second Life's port, never the live one's.
plugin({
  name: "as-own-life",
  setup: (build) => {
    build.onLoad(
      { filter: /apps\/server\/src\/agent-service\/.*\.ts$/u },
      async ({ path }) => ({
        contents: (await Bun.file(path).text()).replaceAll(
          "isOwnLife()",
          "true"
        ),
        loader: "ts",
      })
    );
  },
});
