# Reference for mobile journeys and change impact

A file-only lookup for [#3120](https://github.com/eric-edouard/life/pull/3120) suggested five journeys. It found computer setup and missed the adjacent phone-pairing journey. That is useful for directing a reviewer, insufficient for excluding tests.

Recorded 13 December 2026 after reconciling the mobile E2E investigation with the repository at 4b0b145d1. The earlier work stopped after publication. Workflow enforcement was explicitly deferred. The pilot test selection and independent closeout were unfinished.

## Reuse what exists

| Source                                                                                            | Question it answers                                                                               |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [OpenSpec catalog](../../../openspec/README.md)                                                   | What behavior is promised across seven domains, 60 journeys and 167 scenarios?                    |
| [Example paths](../../../openspec/paths.md)                                                       | Which steps and failure outcomes matter?                                                          |
| [Access evidence](../../../openspec/specs/access/evidence.md) and the other domain evidence files | Which implementations, tests and earlier runs relate to a journey?                                |
| [Understand Anything and optional guide](../../../README.md#product-map)                          | Where can someone explore the code structure and product flows?                                   |
| [Product map plan](../../../plan/2026-12-12-product-map.md)                                       | How could changes be detected and evidence maintained without requiring extra model calls per PR? |

The earlier native analysis reported 4,107 files across ten layers and only ten flows in a separate domain scan. Those scans were not rerun here. An inferred flow and a curated user journey have different meanings. Preserve the stable journey IDs. Compare Graphify with the native viewer before adding another index.

## Replay two changes

At the snapshot, split each openspec/specs/*/evidence.md at level-two journey headings. In lines beginning with Evidence or Related tests, strip the three parent-directory segments from each Markdown target. Index each exact path to its journey IDs. This gave 274 distinct paths, all present. Intersect with the paths from each command below. Historical runs and inferred relationships were deliberately excluded.

```sh
git diff --name-only 1bd57a075^ 1bd57a075
git diff --name-only 4b0b145d1^ 4b0b145d1
```

| Change                                                                    | Direct matches                                                            | Interpretation                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #3120, 29 changed paths                                                   | Six paths. MenuBar.swift alone suggested J007, J009, J011, J014 and J054. | [J007](../../../openspec/specs/access/spec.md#requirement-life-j007-set-up-the-computer-and-resume-incomplete-steps) is directly relevant. [J008](../../../openspec/specs/access/evidence.md#life-j008) is worth considering at the handoff to the phone, despite no direct match. This does not prove a mobile regression or a need to run every device test. |
| [#3121](https://github.com/eric-edouard/life/pull/3121), 16 changed paths | Only network-sign-in.test.ts mapped to J011.                              | The link suggests sign-in recovery. It does not establish that malformed bridge errors stay private or that the watcher handles file replacement. Keep focused server checks.                                                                                                                                                                                  |

The path counts include docs and gates. They are not coverage percentages.

## Smallest useful experiment

For each representative change, show a short advisory list of affected journeys beside the existing affected tests. Explain each suggestion with the exact path, symbol, contract, or inferred connection. Let a reviewer mark a missed journey or noisy suggestion. A missing link never removes a mandatory check.

For pairing, first verify unknown, stopped and started host states in the local tests. Then test the cross-device handoff when the contract changes. Include a rejected replacement that preserves the old connection. Use synthetic credentials. Store platform, revision, scenario, test identifier, outcome and evidence date separately. A linked test, a historical pass, a simulated click and a device pass are four different claims.

Measure missed journeys, unnecessary device runs, selection time and time spent maintaining links. Use existing OpenSpec IDs and existing viewers. Keep automation advisory and defer new hooks or merge requirements until the owner accepts the evidence.
