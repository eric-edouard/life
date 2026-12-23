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

The [Product and Technical maps](../floorplan/README.md) show the same goals as a diagram.

## Read the evidence

A related test may check just one condition. A dated run applies only to the files and revision named. The [discovery record](../docs/research/2026-12-12-product-discovery/index.md) explains what was examined and [what still needs verification](../docs/research/2026-12-12-product-discovery/guides.md).

Keep the same ID when a file moves. Update the affected evidence link. When behavior changes, update the relevant scenario. Run `openspec validate --specs --strict`. See [journey maintenance](maintenance.md) for the advisory pilot.
