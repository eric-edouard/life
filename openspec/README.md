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

[Follow an example path](paths.md) or open a goal above. The seven OpenSpec domains cover the
product inventory. Understand Anything infers its own groups from code and shows selected flows.
Its categories and counts can change between analyses.

### Native dashboard

Install [Understand Anything](https://github.com/Egonex-AI/Understand-Anything#-multi-platform-installation)
in your coding agent. In a clean checkout without earlier custom graphs, run these skills in order.

1. `/understand --no-auto-update` builds the structural graph. Keep tests and docs in the scan.
2. `/understand-domain` uses the structural graph. Add `--full` for an independent sample of entry points.
3. `/understand-dashboard` opens the viewer. On a Mac, `./tools/product-map.command` also opens
   the saved analysis. It downloads the official viewer on first use. Opening it runs no analysis.

In a linked worktree, set `UNDERSTAND_NO_WORKTREE_REDIRECT=1` in the agent environment before
starting. Otherwise the skills can redirect output to the main checkout. Keep generated graphs local.
Refresh explicitly with the first two skills. The first run can take substantial time and model quota.

Choose **Domain** to follow a flow into source files. In **Structural**, choose **Learn → Start Tour**.
For a complete list of outcomes, exceptions and supporting checks, return to the goals above.

### Optional OpenSpec reader

On a Mac with Bun, run `./tools/product-map.command --guide`. Try **A reply** and follow it
to **Review and send**. Compare a lost acknowledgement with a confirmed failure.

The reader creates only a local HTML file. When a structural graph is available,
**Domains × code** groups linked implementation files and tests by its layers. A blank cell
means no link is recorded. Check the graph and checkout revisions in the footer before relying
on a file assignment.

## Read the evidence

A related test may check just one condition. A dated run applies only to the files and revision named. The [discovery record](../docs/research/2026-12-12-product-discovery/index.md) explains what was examined and [what still needs verification](../docs/research/2026-12-12-product-discovery/guides.md).

Keep the same ID when a file moves. Update the affected evidence link. When behavior changes, update the relevant scenario. Run `openspec validate --specs --strict` and rebuild the map. See [map maintenance](maintenance.md) for the advisory pilot and the separate native refresh.
