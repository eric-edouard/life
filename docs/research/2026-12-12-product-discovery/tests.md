# Test evidence

[Discovery](index.md) · Bun ran the following first seven files together with `bun test --isolate` on the pinned revision. 50 passed, 0 failed, 238 assertions. Two further isolated runs passed 130 tests in 12 files and 20 in three Windows files. Total 200 passed, 0 failed, 2,151 assertions. Each link identifies a file in the run. Counts describe tests, not user outcomes. Synthetic inputs only.

## [connector-tools.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/http/tools/connector-tools.test.ts)

- the send guard's list (`CONNECTOR_WRITES`) is exactly the connector's tools that are not reads, those switched off included
- tools/list gives the connector's tools in their families' order, then the shared writes
- every argument key his phone's app sends is in its tool's input (strict inputs refuse only strangers)

## [chat-acts.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/messaging/chat-acts.test.ts)

- chat-signals-off-by-default: a read moves read in Life through at once and sends no receipt; typing sends nothing; only his phone acts
- with receipts on, a read sends his receipt; one the network may not have taken answers unsure
- unsend-only-his-own: his own message, confirmed, within the chat's window; Undo of a reaction or edit card is refused and deletes nothing
- typing goes out only while he allows it, and his action log keeps its on and off, never a renewal; unreact removes his reaction

## [chat-marks.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/messaging/chat-marks.test.ts)

- exactly one scope; hide and unhide take one chat; a person or a network takes only notify
- notify-settings-scoped: notify null puts a chat, a person or a network back on the default, one log line each
- several chats are one write: one seq, one changed entry each; pinned 1 over three pins 1, 2, 3 and moves the old first to 4
- pinned is an order: a third pinned at 1 moves the others down, unpinning closes the gap
- mutedUntil: a past instant reads as unmuted, always never lapses, null unmutes
- hide past 500 in one chat is refused with words; unhide removes, with no owner change
- a 4,001st marked chat is refused and nothing is written; read on open there still works
- read-through: at or behind the network's own drops the entry, past it keeps it; it never touches chat-marks.json
- an unreadable network keeps its read-through entries and blocks no read elsewhere; both files land together
- each mark is one owner change naming the app's OAuth client; a read clearing marked unread is none
- chat-marks-his-words: a change on his words records them and its door; his tap records the app
- each write raises seq and keeps at most 200 changed entries
- stored keys fold through readChatKeyOf at read: marks under a @lid apply to its phone-JID chat
- whatsapp-lid-key-drift: marks stored under a @lid are undone through the phone-JID ref
- two concurrent changes both land
- stored keys that fold to one chat keep its hidden messages within HIDDEN_MAX, so the file stays readable and unhide works
- a read or a change reads each source's chat key rule once, however many chats are marked

## [quick-suggestions.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/messaging/quick-suggestions.test.ts)

- suggestions-only-when-needed: the pre-check holds before any model call
- only a card whose send is running holds the chat; one he answered without sending never does
- suggestions-only-when-needed: a chat state is paid for once, its translations only when his languages miss the chat's
- suggestions-only-when-needed: suggestions-question-any-language: the model judges group messages without a punctuation or name gate
- suggestions-only-when-needed: none when the model says no reply is needed, being made without a style
- suggestions-only-when-needed: an arrival waits past any agent's wake, once per burst, never for a watched or woken chat
- fresh-draft-after-block: his typed card's block suggests at once, an agent's after its redraft time
- suggestions-only-when-needed: an arrival's suggestion pushes once, passive for a quiet chat; none when no reply is needed
- suggestions-only-when-needed: made in a bad moment it pushes nothing, then once when the moment ends; one whose chat moved never
- stale-suggestion-push-removed: a newer message, or his own reply, takes the shown push back once; no newer message, nothing
- stale-suggestion-push-removed: a message landing while the model call runs, his or theirs, leaves no push of the stale one
- suggestions-only-when-needed: the sweep drops what is past 14 days; two pushes written at once both land
- suggestions-only-when-needed: the sweep of a folder not made yet (a fresh install) does nothing and still sweeps the pushes
- chat-row-draft-shows-stored-suggestion: each stored suggestion is its chat's draft, the newest per chat by instant, read again only when the folder moves
- chat-read-applies-deletions (suggestions, translate): a deleted newest message makes no call; a cut word reaches no prompt
- drafts-always-styled: suggestions and translate_text read the chat's stored style, and wait while it is made
- suggestions-question-any-language: Thai, Japanese and French questions reach the model, which can decline unrelated group talk
- suggestions-question-any-language: arrivals pre-check group questions cheaply before the model

## [deletion-door.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/acts/deletion-door.test.ts)

- a voice turn's words cut, then a message gone: gone from every read, the source's copy still there
- a chapter unit is never read again: a deletion names its turn, never its hash
- addons-delete-while-off: deleting while personas and histories are off still hides their stored files when turned back on

## [source-registry.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/memory/units/source-registry.test.ts)

- capture-registry-rejects-unregistered-or-duplicate: a name missing, listed twice, or traded for another is a problem
- capture-registry-rejects-unregistered-or-duplicate: a settings choice missing, extra or swapped is a problem
- capture-registry-rejects-unregistered-or-duplicate: the live registry and the settings sources choices match SOURCE_NAMES

## [e2e-key-flows.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/scripts/e2e/e2e-key-flows.test.ts)

- e2e-capture-memory-page: source words become cited observations and a real page
- e2e-ask-card-answer-send: the actual shown draft reaches only the fake sink, once

## iPhone scenarios found in source only

These use a test environment. No simulator or real service was exercised here. Names below identify test intentions, including gallery fixtures.

- [Pair By Link](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L8)
- [Bad Pairing Keeps The Old](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L22)
- [No Tab Bar Until Paired](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L40)
- [Cold Launch Lands On Life](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L51)
- [A Message Link Opens Evidence](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L63)
- [The List Shows Its Rows And The Badge](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L93)
- [A Chat Link In An Answer Opens The Chat](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L109)
- [A Chat Link In A Card Opens The Chat](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L118)
- [A Chat Deep Link Opens The Chat](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L130)
- [A Swipe On A Photo Replies And Never Opens It](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L138)
- [Each Field Keeps Its Words](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L153)
- [Settings Change One Setting](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L179)
- [Settings Mac Step And Paired App](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L201)
- [Send A Draft](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L215)
- [The Draft Cards Rhythm](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L225)
- [Not Sent](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L243)
- [Dropped Mid Send](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L259)
- [No Undo On An I Message](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L273)
- [Undo Then Delete](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L289)
- [Rate The Answer](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L306)
- [Steer While Answering](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L324)
- [Person As The Answer](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L355)
- [Several Picks In One Answer](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L373)
- [Skip A Who Card](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L392)
- [A Quote Says Where It Came From](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L407)
- [Outdated While Open](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L428)
- [Answer Offline](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L444)
- [Flush Once](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L462)
- [Flush After Outdated](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L480)
- [Queue Tied To Its Life](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L499)
- [The Fact Leads And Its Web Source Opens](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L522)
- [A Place Opens In The Maps App The Phone Has](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L536)
- [Person And Matter Pages](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L551)
- [Under Way Row Opens Its Matter](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L576)
- [Draft File Opens Full Page](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L591)
- [Phrase Fills Its Turn](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L610)
- [Out Of Reach Is A Turn](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L632)
- [Open And Close From Paintbrush](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L653)
- [Keyboard And Long Answer](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L669)
- [The Tabs Never Cover The Field](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L710)
- [Naming A Voice](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L736)
- [A Filter Pill Pressed By Its Label](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L750)
- [The Heads Open Link Takes A Tap](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/ios/LifeE2E/Flows.swift#L767)

## Background work and recovery

- [hear-wake-words.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/hear-wake-words.test.ts)
- [appointments-calendar.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/outputs/appointments-calendar.test.ts)
- [report.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/outputs/report.test.ts)
- [restore.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/backups/restore.test.ts)
- [owner-holds.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/desk/wakes/owner-holds.test.ts)
- [hand-out.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/desk/wakes/hand-out.test.ts)
- [worker-steer.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/desk/wakes/worker-steer.test.ts)
- [content-is-data.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/desk/wakes/content-is-data.test.ts)
- [wait-on-places.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/desk/wakes/wait-on-places.test.ts)
- [wait-on-words.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/desk/wakes/wait-on-words.test.ts)
- [wait-on-payments.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/desk/wakes/wait-on-payments.test.ts)
- [arrival-route.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/desk/wakes/arrival-route.test.ts)

## Windows host contracts

- [tray.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/windows/tray.test.ts)
- [update.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/windows/update.test.ts)
- [setup-server.test.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/windows/setup-server.test.ts)
