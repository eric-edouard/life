# What can someone do with Life?

**[Explore the 60 journeys](journeys.md)** · [Review the evidence](verification.md) · [See where the guides differ](guides.md)

Discovery and reconciliation, 12 December 2026. The [mapping plan](../../../plan/2026-12-12-product-map.md) records the approved navigation. The product revision examined was [118a861c3](https://github.com/eric-edouard/life/tree/118a861c3ea659a7d6d77cdaeb43423b39b86498). The intervening changes through b09a98ce5 touched test and documentation material and development checks, with no production behavior changes.

## Product map navigation

| What the person wants                                                  | Examples                                                 | Journeys |
| ---------------------------------------------------------------------- | -------------------------------------------------------- | -------: |
| [Set up and control access](journeys.md#set-up-and-control-access)     | Pair a phone, revoke an app, change a rule               |        8 |
| [Record and bring in history](journeys.md#record-and-bring-in-history) | Recover recordings, identify voices, import old chats    |       12 |
| [Remember and verify](journeys.md#remember-and-verify)                 | Check evidence, correct a claim, recover a day           |        9 |
| [Ask Life and make decisions](journeys.md#ask-life-and-make-decisions) | Ask aloud, steer an answer, respond offline              |        9 |
| [Conversations and sending](journeys.md#conversations-and-sending)     | Find a chat, translate a reply, check uncertain delivery |        9 |
| [Commitments and agent work](journeys.md#commitments-and-agent-work)   | Manage appointments, take over work, resume on an event  |        8 |
| [Protect and recover](journeys.md#protect-and-recover)                 | Control costs, restore data, move computers              |        5 |

Use **Capture → Memory → Action** to explain how these fit together. A person mentions a promise, Life preserves the source and the person asks for a task. The same task can start from a typed request. Both paths belong to one task journey.

Keep **deciding** and **sending** distinct. Put answering a question under decisions. Put the consequences of a send, including uncertain delivery, under conversations. Link across instead of duplicating the outcome. Likewise, keep taking over a matter separate from stopping an agent.

## What changed after checking the evidence

All 111 [original observations](phone.md) across phone, [devices](devices.md) and [background work](background.md) have one primary home in 51 journeys. Nine additional journeys came from the second pass. The [comparison](comparison.md) assigns all 64 earlier requirements to 41 primary journeys. The remaining 19 have no primary match in that list. These figures describe grouping, not a count of newly built features.

The [entry point register](coverage.md) accounts for 52 connector declarations, 63 shared settings, 21 source names and 49 named jobs and steps. Two source names are retired. The [native scan](controls.md) links 155 candidate files to journeys and excludes 32 as independent outcomes. The inventory has no denominator for all possible app states.

[Six worked cases](reconciliation.md) show how the user promise, audit evidence and observed result can differ. [Verification](verification.md) records 527 Bun tests, 734 Swift tests on macOS, 48 Android unit tests and one separate takeover experiment. All passed. No phone UI scenarios, live accounts, hardware, real sends or model evaluations ran. The original [first-pass test log](tests.md) is kept separately.

## Start with a real situation

**“I’ll handle this myself.”** Open a matter on the [phone](phone.md#iphone-conversation) and take it over. [Life stops automatically waking the assigned agent for that matter](background.md#agent-work-and-approvals). Hand it back and the matter can wake again. A test that only checked the button label would miss the promise.

**“Can I safely reply from here?”** A [suggestion](phone.md#iphone-messaging) can go stale when another message arrives. An [Android card](phone.md#android) can still offer other choices when it cannot show everything a send would include. A lost connection after approval leaves a different question, whether the message went out. Keep those cases separate when choosing release tests.

**“Can I get my data back?”** A [phone export](devices.md#iphone-and-recorder) recovers a recording library. [Computer recovery](devices.md#mac-setup-and-maintenance) covers the memory and archive, requires the saved key and leaves credentials to reconnect. Voice has a separate snapshot. A successful phone restore tells us little about recovering the computer.

**“Please forget that.”** Hiding a message in Life, unsending it on a network and [removing words from memory](background.md#recall-and-control) have different effects. The memory preview shows what the deletion would affect. Raw source copies can remain.

## Next step

The seven domains organize the product map. Capture, Memory and Action explain how journeys connect across domains. Next, carry the stable journey IDs into OpenSpec, derive the implementation view and select pilot checks. The earlier specs and graphs remain provisional. No product code, automatic checks or release rules changed.
