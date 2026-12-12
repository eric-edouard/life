# Reconciliation with the provisional OpenSpec inventory

[Findings](index.md) · [Journey index](journeys.md)

Each link on the left opens an earlier requirement. The middle column follows its primary outcome. The right column records a distinction to preserve or a missing case to check during specification review. These are proposed dispositions, with test status in [verification](verification.md). No requirement was rewritten.

## Work with agents

| Earlier requirement                                                                                                                              | Goal                     | Reconciliation                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------- |
| [Register an agent](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/agents/spec.md#L9)         | [J049](journeys.md#j049) | Split starting work, registering access and changing an existing agent. Dispatch is asynchronous. |
| [Ask by voice](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/agents/spec.md#L20)             | [J033](journeys.md#j033) | Trace heard, answered and failed notices. A recognized phrase alone proves no answer.             |
| [Follow ongoing work](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/agents/spec.md#L31)      | [J026](journeys.md#j026) | Separate viewing the evidence from controlling the work in J006.                                  |
| [Answer an agent question](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/agents/spec.md#L42) | [J002](journeys.md#j002) | Check the exact question and current revision before a choice takes effect.                       |
| [Authorize an Apify run](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/agents/spec.md#L53)   | [J037](journeys.md#j037) | Check the exact actor, input, cap and failure without an automatic retry.                         |

## Use the Android client

| Earlier requirement                                                                                                                             | Goal                     | Reconciliation                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------- |
| [Pair Android](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/android/spec.md#L9)            | [J008](journeys.md#j008) | Split QR and paste, confirm or cancel. A Mac Link only address is unavailable here. |
| [Use the Android thread](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/android/spec.md#L20) | [J032](journeys.md#j032) | Also follow J002 and J001. Incomplete outgoing content removes the send option.     |
| [Sync an Omi recording](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/android/spec.md#L31)  | [J018](journeys.md#j018) | Limit to Omi. Include reboot grants and replay after a partial upload.              |

## Decide and send

| Earlier requirement                                                                                                                                    | Goal                     | Reconciliation                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ | ---------------------------------------------------------------------------------- |
| [Review a draft](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/cards/spec.md#L9)                   | [J001](journeys.md#j001) | Include attachments, recipient and all bubbles. Keep Android limitations visible.  |
| [Recover a lost acknowledgement](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/cards/spec.md#L20)  | [J001](journeys.md#j001) | Split a lost response from a server crash. Zero or uncertain delivery is possible. |
| [Hold an offline answer](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/cards/spec.md#L31)          | [J035](journeys.md#j035) | Check a different pairing at the same address as well as a different computer.     |
| [Reconnect with a pending answer](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/cards/spec.md#L42) | [J035](journeys.md#j035) | Separate current, superseded and replaced-pairing cases.                           |
| [Inspect a proposed file](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/cards/spec.md#L53)         | [J001](journeys.md#j001) | Treat file review as part of evaluating the proposed send.                         |

## Act on messages

| Earlier requirement                                                                                                                             | Goal                     | Reconciliation                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------- |
| [Reply to a photo](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/chat-actions/spec.md#L9)   | [J042](journeys.md#j042) | Keep the swipe versus tap distinction.                                                   |
| [Forward a message](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/chat-actions/spec.md#L20) | [J043](journeys.md#j043) | Verify destination and preview together before approval.                                 |
| [Change a reaction](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/chat-actions/spec.md#L31) | [J044](journeys.md#j044) | Separate adding a reaction from withdrawing your own.                                    |
| [Edit a message](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/chat-actions/spec.md#L42)    | [J044](journeys.md#j044) | Cover pending edits, ownership and network time limits.                                  |
| [Unsend a message](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/chat-actions/spec.md#L53)  | [J045](journeys.md#j045) | Split unsend from local hiding and removal from memory.                                  |
| [Suggest a reply](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/chat-actions/spec.md#L64)   | [J042](journeys.md#j042) | A suggestion is inert until chosen. Include direct notification Send after revalidation. |

## Protect and recover data

| Earlier requirement                                                                                                                                       | Goal                     | Reconciliation                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | -------------------------------------------------------------------------- |
| [Back up Life](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/continuity/spec.md#L9)                   | [J055](journeys.md#j055) | Separate the computer snapshot from the phone archive and Voice snapshot.  |
| [Restore Life](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/continuity/spec.md#L20)                  | [J055](journeys.md#j055) | Restore by complete snapshot and reconnect secrets. J056 covers migration. |
| [Control historical processing](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/continuity/spec.md#L31) | [J022](journeys.md#j022) | Record source availability, history selection and quota separately.        |
| [Receive a report](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/continuity/spec.md#L42)              | [J027](journeys.md#j027) | Distinguish generating the report from actual delivery.                    |

## Find and correct memory

| Earlier requirement                                                                                                                                 | Goal                     | Reconciliation                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------- |
| [Process a day](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/memory/spec.md#L9)                | [J027](journeys.md#j027) | Separate processing completion from the quality of reconstructed facts.   |
| [Search memory](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/memory/spec.md#L20)               | [J025](journeys.md#j025) | State source and time bounds. Missing matches are inconclusive.           |
| [Open a person](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/memory/spec.md#L31)               | [J026](journeys.md#j026) | Test the person reached from each reference, including mistaken identity. |
| [Correct a fact](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/memory/spec.md#L42)              | [J029](journeys.md#j029) | Distinguish correcting a fact from editing a directory entry.             |
| [Remove material from memory](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/memory/spec.md#L53) | [J030](journeys.md#j030) | Keep preview, scope and confirmation distinct. Copies can survive.        |

## Find and read chats

| Earlier requirement                                                                                                                              | Goal                     | Reconciliation                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ | ---------------------------------------------------------------------------------- |
| [Filter conversations](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/messaging/spec.md#L9)   | [J038](journeys.md#j038) | Include selecting one network and combined filters.                                |
| [Open a linked chat](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/messaging/spec.md#L20)    | [J038](journeys.md#j038) | An answer, a card and a deep link are paths to one outcome.                        |
| [Find archived chats](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/messaging/spec.md#L31)   | [J038](journeys.md#j038) | Archive is a reversible Life mark.                                                 |
| [Translate a message](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/messaging/spec.md#L42)   | [J042](journeys.md#j042) | Separate incoming translation, outgoing preview and model wording.                 |
| [Play a voice note](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/messaging/spec.md#L53)     | [J040](journeys.md#j040) | Distinguish playback from timed words. Cover missing transcript and route changes. |
| [Open the original app](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/messaging/spec.md#L64) | [J041](journeys.md#j041) | Fallback depends on the supplied link. Some apps only open their home screen.      |

## Manage commitments

| Earlier requirement                                                                                                                                | Goal                     | Reconciliation                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------- |
| [Change a to-do](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/planning/spec.md#L9)            | [J046](journeys.md#j046) | Separate manual tasks from permission to add qualifying spoken promises.            |
| [Track an appointment](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/planning/spec.md#L20)     | [J047](journeys.md#j047) | Distinguish uncertain times, confirmation, removal and undo.                        |
| [Review the past calendar](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/planning/spec.md#L31) | [J028](journeys.md#j028) | Separate historical episodes from upcoming appointments. Preserve unrelated events. |

## Manage access and settings

| Earlier requirement                                                                                                                                   | Goal                     | Reconciliation                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------- |
| [Change a setting](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/settings/spec.md#L9)             | [J012](journeys.md#j012) | Also check confirmation, reset and changes requiring the computer.                  |
| [Review paired apps](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/settings/spec.md#L20)          | [J009](journeys.md#j009) | Split listing clients and revoking a grant.                                         |
| [Review instructions](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/settings/spec.md#L31)         | [J013](journeys.md#j013) | Add scoped rules, restoration and confirmation before closing open matters.         |
| [Open a notification](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/settings/spec.md#L42)         | [J005](journeys.md#j005) | Split by payload. Removal is silent. A stamp mismatch must not authorize an answer. |
| [Inspect connection problems](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/settings/spec.md#L53) | [J010](journeys.md#j010) | Separate no network on the phone from a silent computer.                            |

## Bring data into Life

| Earlier requirement                                                                                                                                  | Goal                     | Reconciliation                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------- |
| [Connect a messaging network](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/sources/spec.md#L9)  | [J011](journeys.md#j011) | Distinguish sign-in from a first successful import.                          |
| [Import assistant chats](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/sources/spec.md#L20)      | [J023](journeys.md#j023) | Keep separate exports and distinguish owner messages from assistant replies. |
| [Read recorded conversations](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/sources/spec.md#L31) | [J022](journeys.md#j022) | Read conversations from Voice through the service contract. Search is J025.  |
| [Read health data](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/sources/spec.md#L42)            | [J020](journeys.md#j020) | Only sleep and workouts are requested here. Authorization can be absent.     |
| [Keep source history](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/sources/spec.md#L53)         | [J024](journeys.md#j024) | Only versions captured before disappearance can be recovered.                |

## Connect a device

| Earlier requirement                                                                                                                         | Goal                     | Reconciliation                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------- |
| [Set up a Mac](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/setup/spec.md#L9)          | [J007](journeys.md#j007) | Check menu status and service recovery separately in J011.                                    |
| [Set up Windows](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/setup/spec.md#L20)       | [J007](journeys.md#j007) | Use the Windows local setup and tray. Do not infer Mac integration parity.                    |
| [Pair an iPhone](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/setup/spec.md#L31)       | [J008](journeys.md#j008) | Also cover first-run questions, phone permissions and alternative pairing paths.              |
| [Reject a bad pairing](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/setup/spec.md#L42) | [J008](journeys.md#j008) | Preserving an old valid pairing differs from invalidating its work after a successful change. |
| [Connect an assistant](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/setup/spec.md#L53) | [J009](journeys.md#j009) | Distinguish pairing, effective grants and revocation.                                         |

## Ask Life

| Earlier requirement                                                                                                                              | Goal                     | Reconciliation                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ | ---------------------------------------------------------- |
| [Ask with attachments](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/thread/spec.md#L9)      | [J032](journeys.md#j032) | Exercise file, camera and photo permissions separately.    |
| [Dictate a question](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/thread/spec.md#L20)       | [J033](journeys.md#j033) | Include tap, hold, slide to send and cancel.               |
| [Steer an answer](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/thread/spec.md#L31)          | [J034](journeys.md#j034) | Separate steering from stopping an answer.                 |
| [Open supporting evidence](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/thread/spec.md#L42) | [J025](journeys.md#j025) | Return to the original context after closing evidence.     |
| [Follow a web source](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/thread/spec.md#L53)      | [J025](journeys.md#j025) | Keep web handoff distinct from evidence held by Life.      |
| [Rate an answer](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/thread/spec.md#L64)           | [J034](journeys.md#j034) | Verify persistence for the intended answer across refresh. |

## Record and identify voices

| Earlier requirement                                                                                                                                     | Goal                     | Reconciliation                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------- |
| [Pair a pendant](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/voice/spec.md#L9)                    | [J015](journeys.md#j015) | Treat status as J016. Device protocols differ.                                        |
| [Replace a pendant](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/voice/spec.md#L20)                | [J015](journeys.md#j015) | Opening the sheet is insufficient. Cover unsynced audio and the lost recorder choice. |
| [Control recording from a watch](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/voice/spec.md#L31)   | [J017](journeys.md#j017) | Verify desired state and uncertain result when the phone cannot respond.              |
| [Control recording with Shortcuts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/voice/spec.md#L42) | [J017](journeys.md#j017) | Add sync automation as a separate entry path to J018.                                 |
| [Exclude computer dictation](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/voice/spec.md#L53)       | [J019](journeys.md#j019) | Check late arrival of quiet ranges and distinguish calls from dictation.              |
| [Name a speaker](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/openspec/specs/voice/spec.md#L64)                   | [J003](journeys.md#j003) | Separate producing a sample, naming the voice and applying the name.                  |

## No primary match in the earlier list

These goals may have appeared as details of a broader requirement. They need an explicit decision before publication.

- [J004](journeys.md#j004) · Identify a person, skip the question or dismiss it permanently
- [J006](journeys.md#j006) · Take over a matter and hand it back
- [J014](journeys.md#j014) · Choose when Life starts, updates or stops
- [J016](journeys.md#j016) · Check recording status and respond to a warning
- [J021](journeys.md#j021) · Review device use and call history
- [J031](journeys.md#j031) · Maintain people, projects and areas in the directory
- [J036](journeys.md#j036) · Put off a card or a matter
- [J039](journeys.md#j039) · Manage interruptions, unread state and network presence
- [J048](journeys.md#j048) · Review payments and check a possible match
- [J050](journeys.md#j050) · Resume work on a reply, a visit or a payment
- [J051](journeys.md#j051) · Inspect actions, changes and processing history
- [J052](journeys.md#j052) · Check operating spend and choose providers or limits
- [J053](journeys.md#j053) · Export a phone recording library and restore a separate copy
- [J054](journeys.md#j054) · Move voice recordings between computers
- [J056](journeys.md#j056) · Move the whole installation to a new Mac
- [J057](journeys.md#j057) · Resolve conflicting recorder copies or acknowledge an unreadable gap
- [J058](journeys.md#j058) · Show a phrase to someone or play it in their language
- [J059](journeys.md#j059) · Continue an agent session on the computer and release it
- [J060](journeys.md#j060) · Review available photos, descriptions and payment evidence
