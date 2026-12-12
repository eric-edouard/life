# What can someone do with Life?

Discovery snapshot of [main at 2672d3eda](https://github.com/eric-edouard/life/tree/2672d3eda1ff2d31fba29c585d0760f7570e1153), 12 December 2026. [Mapping plan](../../../plan/2026-12-12-product-map.md)

[First reconciliation and audit links](reconciliation.md) · Follow-up evidence for sends, outdated cards, speaker identification and dismissal.

## Start with a real situation

**“I’ll handle this myself.”** Open a matter on the [phone](phone.md#iphone-conversation) and take it over. [Life stops automatically waking the assigned agent for that matter](background.md#agent-work-and-approvals). Hand it back and the matter can wake again. A test that only checked the button label would miss the promise.

**“Can I safely reply from here?”** A [suggestion](phone.md#iphone-messaging) can go stale when another message arrives. An [Android card](phone.md#android) can still offer other choices when it cannot show everything a send would include. A lost connection after approval leaves a different question, whether the message went out. Keep those cases separate when choosing release tests.

**“Can I get my data back?”** A [phone export](devices.md#iphone-and-recorder) recovers a recording library. [Computer recovery](devices.md#mac-setup-and-maintenance) covers the memory and archive, requires the saved key and leaves credentials to reconnect. Voice has a separate snapshot. A successful phone restore tells us little about recovering the computer.

**“Please forget that.”** Hiding a message in Life, unsending it on a network and [removing words from memory](background.md#recall-and-control) have different effects. The memory preview shows what the deletion would affect. Raw source copies can remain.

## Evidence collected

| Follow the evidence                      | Scope at this revision                                                                           | Still unknown                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| [Phone interactions](phone.md)           | 51 observations across iPhone and Android                                                        | Every gesture, permission state, offline path and deep link on shipped builds |
| [Devices and recovery](devices.md)       | 32 observations across the recorder, iPhone, Android, Watch, widgets, Shortcuts, Mac and Windows | Firmware, background policies, operating system prompts and real restores     |
| [Background work](background.md)         | 28 observations across sources, memory, tasks, calendar and agents                               | Provider differences and which combinations run on a given installation       |
| [Connector](connector.md)                | All 52 runtime declarations, including 23 on the reads surface. 35 read, 11 reversible, 6 write  | Effective grants and which clients actually invoke each operation             |
| [Settings](settings.md)                  | All 63 rows in the shared catalog                                                                | Local controls outside the catalog, platform availability and propagation     |
| [Source and job registers](registers.md) | 21 registered source names, 16 periodic job names, 5 watcher names and 28 processing step names  | Dynamic jobs, activation rules and work with no user-visible effect           |
| [Tests](tests.md)                        | 200 passing tests across 22 files. 43 iPhone test methods located separately                     | No device, simulator, production account, external send or live model run     |

The first three lists contain 111 observations. A single goal can appear in several places. The remaining lists are separate ways to look for omissions. Adding them together would double count the product. There is no measured percentage of product coverage.

## How to continue

1. Compare entry points against these notes, starting with [iPhone routes](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/Life/Root/OutsideThread.swift), notification extensions, Android sheets and desktop menus. Record the route to each outcome, an explicit exclusion or an open gap. Check release reachability before counting test gallery controls.
2. Check the distinction between Skip on an identity card and permanent dismissal through the connector. Trace a lost reply after send approval, an old notification after re-pairing and a matter held while an agent is already working. Use synthetic fixtures. Keep unresolved behavior visible.
3. Compare the source and job registers with user guides and runtime enablement. In particular, check imported versus continuous sources, network-specific messaging, device permissions, backup contents and disabled integrations. Count reachable entries separately for each platform.
4. Compare the result with the provisional inventory. Group by the outcome someone wants, keeping entry points as alternative paths. For discussion, try “Manage a commitment → Control who handles it → Take over a matter → A matching event arrives while held”. Keep Capture, Memory and Action as an optional explanation above that detail.

Source and test links are pinned to the revision inspected. Rows summarize implementation or test intent and identify open questions. Test execution is recorded separately. No capabilities were inferred from the earlier generated graph. This checkpoint does not change the agreed behavior, build checks or release policy.
