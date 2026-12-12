# What can someone do with Life?

Start with a goal. Each requirement has a permanent journey ID. Its scenarios describe what Life should do under different conditions. Follow **Implementation and checks** for source files, related tests and any recorded run.

| Goal                                                    | Journeys | Example                                                      |
| ------------------------------------------------------- | -------: | ------------------------------------------------------------ |
| [Set up and control access](specs/access/spec.md)       |        8 | Recover a failed pairing                                     |
| [Record and bring in history](specs/capture/spec.md)    |       12 | Catch up after losing a connection                           |
| [Remember and verify](specs/memory/spec.md)             |        9 | Check a citation against the original words                  |
| [Ask Life and make decisions](specs/decisions/spec.md)  |        9 | Reject an outdated request                                   |
| [Conversations and sending](specs/messaging/spec.md)    |        9 | Find out what happened after a send lost its acknowledgement |
| [Commitments and agent work](specs/commitments/spec.md) |        8 | Turn a promise into a task                                   |
| [Protect and recover](specs/recovery/spec.md)           |        5 | Check operating costs                                        |

Capture, Memory and Action connect these goals. A recording catches up after a disconnection (J018), the owner checks the exact words (J025) and adds a task (J046).

## Explore locally

Open the guide with `./tools/product-map.command --guide` on a Mac. Try **A reply** and follow it to **Review and send**. Look for the difference between losing an acknowledgement and knowing a message failed. Select **Domains × code** to find the implementation links behind the journey. [Read all example paths](paths.md) without installing anything.

Open the native viewer with `./tools/product-map.command`. Choose **Domain** to explore goals. Choose **Structural → Learn → Start Tour** to follow the code. Search for `LIFE-J001` in the structural graph to find files tied to that journey. Use `--full` for all parsed source files. The overview can be dense. Zoom into one layer or use the guide to start with a question.

### How the views fit together

| Question | Where to look | What it establishes |
| --- | --- | --- |
| What should happen? | [OpenSpec](https://github.com/Fission-AI/OpenSpec) requirements and scenarios | The agreement for each condition, including exceptions |
| What does the person do next? | [Example paths](paths.md) and the domain graph | One possible sequence per goal. Numbered steps indicate order even when the viewer draws them side by side |
| Where does it happen? | [Understand Anything](https://github.com/Egonex-AI/Understand-Anything) structural graph | Declarations, imports, local call candidates and selected service boundaries |
| What has been checked? | Each domain’s evidence notes | Related checks and any dated runs, with their limits |

A stable journey ID joins these views. One requirement can have several scenarios. A step is an action in a path, and a scenario states the expected result under a condition. A single source file may support several journeys. The code graph cannot change the agreement.

### Setup and limits

OpenSpec is already initialized here. The installed core skills cover exploration, proposals, implementation, updates, synchronization and archival. The [project configuration](config.yaml) supplies context when preparing a change. No commit hook or background model is needed.

The guide and graphs use Bun, Node and the local [Understand Anything installation](https://github.com/Egonex-AI/Understand-Anything#-multi-platform-installation). For a fresh plugin checkout, build its parser once with pnpm from the checkout root.

```sh
cd "$(realpath ~/.understand-anything-plugin)/.."
pnpm --filter @understand-anything/core... install --frozen-lockfile --ignore-scripts
pnpm --filter @understand-anything/core build
```

The generator runs the plugin scanner and extractors in this worktree. It caches results under the ignored `.ua/` directory and validates both graphs with the plugin schema. This is a Life-specific projection. It uses manually curated journeys, boundaries and tours in place of the plugin’s multi-agent analysis. Use another checkout for a separate native analysis. The launcher refuses to replace an unrelated graph.

The scan covers tracked TypeScript, JavaScript, Swift, Kotlin and Python under apps, packages and scripts, excluding minified JavaScript. The default view focuses on journey evidence, tour stops, shared dependencies and mobile type references. Type references are name matches within an app, local calls are inferred, and complexity is a size estimate. The matrix counts journeys with explicit implementation links. Switch to related checks to see tests. Select a number for the exact files. The local guide opens files in this checkout. Empty cells indicate missing links, not missing functionality.

## Read the evidence

A related test may check just one condition. A dated run applies only to the files and revision named. The [discovery record](../docs/research/2026-12-12-product-discovery/index.md) explains what was examined and [what still needs verification](../docs/research/2026-12-12-product-discovery/guides.md).

Keep the same ID when a file moves. Update the affected evidence link. When behavior changes, update the relevant scenario. Run `openspec validate --specs --strict` and rebuild the map. Refresh is manual.
