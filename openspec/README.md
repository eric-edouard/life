# What can someone do with Life?

Start with a goal. Each requirement has a permanent journey ID. Its scenarios describe what Life should do under different conditions. Follow **Implementation and checks** for source files, related tests and any recorded run.

| Goal                                                    | Journeys | Example                                                      |
| ------------------------------------------------------- | -------: | ------------------------------------------------------------ |
| [Set up and control access](specs/access/spec.md)       |        8 | Recover a failed pairing                                     |
| [Record and bring in history](specs/capture/spec.md)    |       12 | Catch up after losing a connection                           |
| [Remember and verify](specs/memory/spec.md)             |        9 | Check a citation against the original words                  |
| [Ask Life and make decisions](specs/decisions/spec.md)  |        8 | Reject an outdated request                                   |
| [Conversations and sending](specs/messaging/spec.md)    |        9 | Find out what happened after a send lost its acknowledgement |
| [Commitments and agent work](specs/commitments/spec.md) |        7 | Turn a promise into a task                                   |
| [Protect and recover](specs/recovery/spec.md)           |        5 | Check operating costs                                        |

Capture, Memory and Action connect these goals. A recording catches up after a disconnection (J018), the owner checks the exact words (J025) and adds a task (J046).

## Explore locally

On a Mac, double-click [product-map.command](../tools/product-map.command) in Finder.
It opens the saved Floorplan map for this checkout. With no map yet it opens the
journey guide instead. Opening the guide requires Bun. Neither action runs an analysis.

### Life’s product view in Floorplan

Run `bun scripts/gen/product-view/build.mjs` from the repo root with the official Floorplan
0.11.0 plugin installed in Codex or Claude Code. Open `.journeys/life-floorplan.html` locally.

Choose **Follow a repair appointment** to explore five linked flows. Try a status question while a
Friday draft is pending, then compare a deliberate assignment, a conditional reminder, approval and
taking back control. Select any chapter above the diagram or open it from Floorplan’s **Flows** menu.
Each step separates current behavior from a proposed rule and an open question. The
[fictional example](../scripts/gen/product-view/repair.json) draws on the
[agent harness plan](../plan/2026-12-15-agent-harness.md) at `649e78e0d` and separate fixtures.
No live repair or message is involved.

Choose **Follow a Matter** to explore a fictional deposit dispute. Select a numbered step for
the example or a dashed card to see what changes. Try asking “What are we waiting for?” while
a draft is pending. The step links to its cases, code and tests. Return to the example to continue.

You can also **Follow a spoken promise** or search for a source or journey ID. **Architecture** opens
the native graph. The **Product** button (house icon on smaller screens) returns to your place.

Open **Domains** for questions that cross Capture, Memorize and Act. Try “What are we waiting for?”
under Intent & interaction. Open a case for the answer, the routing rules, limits and evidence.
A case can link several behaviors and journeys. The same links work in reverse. Source and test
locations refer to the revision shown in Evidence. Code opens in the current graph. Local text links
open prompts, configuration and documentation from the checkout when the preview is in its usual location.

The [domain index](../scripts/gen/product-view/domains.json) contains the questions and connections.
The [case files](../scripts/gen/product-view/discovery/) preserve individual outcomes, supporting
references, evidence gaps and areas to investigate. Cases describe inspected paths, not additional
OpenSpec requirements or successful E2E runs. Update the evidence revision only when rechecking the case file.

The [catalog](../scripts/gen/product-view/catalog.json) organizes the journeys. Open a group
to explore [individual behaviors](../scripts/gen/product-view/behaviors.json), their limits
and the files behind them. Expand the counts below the groups to see gaps in journey coverage.
The [spoken example](../scripts/gen/product-view/promise.json) records a dated fixture run.
File placement outside that example is provisional. This separate build leaves the saved
map and journey guide alone. Rebuild it after changes to the catalog, OpenSpec or code.

### Journey guide

Run `./tools/product-map.command --guide` or generate `.journeys/product-map.html` with
`bun scripts/gen/product-map.mjs`. Try **A reply** and follow it to **Review and send**.
Compare a lost acknowledgement with a confirmed failure.

With a local Floorplan build, **Domains × code** groups sources and related checks
by their part of the map. Choose **Map** beside a file to open its details.
Check the checkout and map revisions in the footer. A blank cell means no recorded link.

### Build or update the map

Use the [Floorplan skill](https://github.com/haydenschmitty/floorplan#install) in this checkout
with Node.js 18 or later. The first map needs an agent to read the code and can use
substantial model quota. Start from the goals above and [example paths](paths.md).
Ask the agent to trace each journey through the implementation and name missing connections.
Keep the stable journey IDs in the flows. Use **Start here** or **Flows** in the viewer.

Ask the agent to update the floorplan after code changes. Preserve the local
`floorplan/architecture.json`, `descriptions/` and custom flows. Floorplan regenerates
`graph.json` and `index.html`. Rebuild the guide after updating the map.
Both outputs stay out of Git. For optional live questions, use Floorplan’s own
[local server](https://github.com/haydenschmitty/floorplan/blob/main/docs/using-the-map.md#asking-questions).

## Read the evidence

A related test may check just one condition. A dated run applies only to the files and revision named. The [discovery record](../docs/research/2026-12-12-product-discovery/index.md) explains what was examined and [what still needs verification](../docs/research/2026-12-12-product-discovery/guides.md).

Keep the same ID when a file moves. Update the affected evidence link. When behavior changes, update the relevant scenario. Run `openspec validate --specs --strict` and rebuild the map. See [map maintenance](maintenance.md) for the advisory pilot and the separate native refresh.
