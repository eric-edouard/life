# Home Screen widgets

23 Dec 2026. Design: [2026-12-23-widgets](../docs/design/2026-12-23-widgets/README.md). Branch `thread/life-widgets`, on
`thread/deep-links` (#4962). Reviewed the same day: the architecture stands, with twelve changes, all folded in below.

**Goal:** the owner sees on his Home Screen the one thing that needs him, in small, medium and large, and never reads
something old as if it were current.

## Decisions

### 1. Where the content comes from

**The app writes a snapshot, the widget only draws it.** `HomeGlance`, one Codable value in the app group's caches. The
widget makes no call to Life.

Why the widget doesn't read Life itself, though the notification extension does:

- **Every phone already paired would have to pair again.** Each process dials the Mac with a key of its own
  (`MacLinkRole`: `app`, `notification`), and the Mac admits only the ids named when it was paired. A `widget` role is
  unknown to it.
- It would put iroh and the transport under the widget's memory limit.

How the snapshot stays current while the app is closed:

| What happens | Who wakes the app | Exists? |
|---|---|---|
| A card is answered, withdrawn or lapses | `requestsForOwner.removed`, a background push | Yes, and the app already reads the cards again on it |
| Anything else (an event moves, a step comes due) | The computer's check-in every 15 min (`voice.ready`), a background push | Yes. New: the app also reads the glance on it, at most every 10 min, beside `sync.pushed()` and never after it (iOS gives about 30 s), and publishes as soon as that read ends |
| A new card with a notification | `requestForOwner.new` is an alert, which wakes only the extension | One new line in `apps/push-relay/apns-request.ts`: `content-available: 1` beside the alert. The relay must be deployed |
| He uses the app | Its usual reads | Yes |

- **Background pushes are best effort.** iOS may delay or drop one, sends none to an app he force-quit, and advises two
  or three an hour. The age rule below carries the honesty.
- Each publish logs how old the snapshot it replaces was (`home_glance.published`), so his own phone tells whether 60
  min is the right limit.
- Both new background reads pass `sparingResults: true`: reading the cards again also takes down notifications whose
  card is gone, and a result he hasn't seen must stay. Neither runs while the app is active: its own reads cover it.
- The card's push stays an alert: push type `alert`, priority 10, `mutable-content`, the same collapse id.
- The line in the relay replaces the edit to `NotificationService/` that would otherwise wait for #4952. **This plan
  doesn't touch that folder.**
- **No WidgetKit push.** It only makes WidgetKit ask for the timeline again, which would read the same snapshot. It
  would cost another token, push kind and entitlement for nothing.
- **Reload budget** (Apple: typically 40 to 70 a day): the app calls `reloadTimelines` only when what is shown changes,
  never because a read confirmed it. The timeline asks again about 50 min after the oldest shown part's read, just
  before it would age, and picks up the newer read time from disk. Every 30 min would spend the whole budget on nothing.

**Age.** Each part (cards, event, work) keeps the time of its own last good read; a failed read changes nothing.

| Age of the part shown | What shows |
|---|---|
| Up to 60 min (four missed check-ins) | The content |
| Over 60 min | The content with "As of 14:10". "Nothing's waiting on you." becomes "Nothing was waiting at 14:10." Work rows go. No Later button |
| Over 12 h, or no snapshot, or not readable | Life's L and "Open Life to catch up." |

The provider writes these as future timeline entries, so content ages with no process running. The widget can't tell a
sleeping computer from a phone with no network, so it never names a cause.

### 2. Which thing comes first

- **Cards: Life's order, untouched.** `ThreadRequests.nowAsks` (the opening's `now` part, ordered by the server's
  `inboxOrderOf`), less answers queued on the phone and drafts he just discarded. The first is the one thing; the next
  are the rows. "+N" counts the rest of that list: the app's badge less the one shown (for the few seconds a discard can
  be undone, the badge still counts that draft).
- `questions` and `done` cards don't count, as they don't in the badge.
- **An event leads in its last hour, only when it has a physical place** (not a link): that is when leaving matters. Any
  other event is a row. "Start minus one hour" is one constant in `HomeGlance`, not on the wire, and the widget ranks
  nothing: it compares two dates. While an event leads, small keeps the count of waiting cards.

### 3. What doesn't exist today

| Drawn | Truth | Built |
|---|---|---|
| Next event | The server reads his Google calendar (`readCalendarEvents`), but no app read gives it | New read-only connector tool `read_next_calendar_event`, any app he paired, never a paired agent: `title`, `startsAt`, `location`, or none |
| "Leave for", "By 14:20" | Life has no leave-by or travel time | Counts down to the **start**: the event's title, "At 14:20", its place |
| "by bike" | Unknown | Left out |
| "14 min" | A widget can't redraw each minute reliably (Apple: entries about 5 min apart) | The system's live text, minutes only, `textVariant(.sizeDependent)`. It rounds down, so it counts to 59 s past the start. Number and unit share one size, chosen per family so "14 min" fits and "14 minutes" doesn't |
| "I'm late" | It would be a message; nothing safe does it | Left out |
| "Life is booking the plumber" | `read_agent_work` has it (`doing`, else `title`) | Used as is |

- The event read covers the one calendar Life is given (`appointmentsCalendar`), 24 h ahead. The event must start after
  now: a meeting under way is not the next one. It skips all-day events and those he declined, and keeps the ones Life
  added. No calendar connected: no event line.
- It is its own tool, not a field of `read_life_conversation`: it runs `gog` over the network, and that read is what
  opens the app.
- EventKit on the phone was the other way. It needs a new permission and brings in holidays and birthdays.

### 4. What a tap does

The widget never sends, and no button of it answers a card but Later.

| Tap | Does |
|---|---|
| The card, or "Open draft" ("Open" when it has no draft) | The existing `life://open?ref=…&life=…&client=…` (`OwnerRequestNotification.deepLink`), built by the app and kept in the snapshot |
| "Later" | The app's own act (`LifeStore.later`), run in the app's process |
| The event | `OpenNextEventIntent`, a foreground intent: Apple Calendar on that day (`calshow:`), as the calendar notification does |
| "Directions", only with a physical place | The same intent, asking for the way: the app opens Apple Maps |
| "Ask Life" | `life://open?screen=thread` |
| Its mic | `TalkToLifeIntent`. Never the link: `screen=talk` listens only on his own tap |
| A work row | `life://open?screen=agent-work` |
| Nothing waiting | `life://open?screen=thread` |

- **No link opens the next event**: any web page could send one and leave Life for Maps. The intent carries no address;
  the app takes the place from its own snapshot. On iOS 26 `allowedExecutionTargets` doesn't exist and only the
  foreground mode brings the tap to the app: a phone on 26.5 has to prove it.
- **Later shows only when** the app would show it (`laterEffect` gives a return time, never on an "about who" card), the
  cards are fresh, and iOS is 27 or later. Before 27, `allowedExecutionTargets` doesn't exist and the tap would run in
  the widget's process, where it can do nothing. The intent carries the pairing it was drawn for; another pairing
  refuses it. iOS asks him to unlock first on a locked phone.

### 5. Pictures

- The app already keeps them in the app group (`AppGroup.pictures`, by id, 216 px JPEG at most). The snapshot holds the
  id only; the app has the file on hand before it publishes.
- The widget decodes at most four (one large, three rows), with ImageIO, to the pixels drawn: 192 px, about 150 KB each.
- No picture, or a purged cache: `Face`'s initial in its hue. The face is `networkIdentity.party`, else the draft's
  recipient by name. A card about no one draws the icon its Inbox row has.

### 6. Pairing, lock, appearance, access

- **Pairing:** `LifeStore.startOver()` (pair again, unpair, or Life no longer knows this phone) deletes the snapshot and
  reloads. A read begun under the last pairing is dropped (`PairingGeneration`), and the publisher never adds to another
  pairing's copy.
- **Locked:** everything is readable after the first unlock since a restart. Before it, "Open Life to catch up.", never
  "Nothing's waiting". Names, words and faces are `.privacySensitive()`, so iOS's own switches hide them.
- **What is kept:** the draft's first 200 characters, titles, names, the event and its place, in the app group's caches:
  in no backup, and iOS may clear it, which reads as "Open Life to catch up." No new party gets anything.
- **Tinted and clear:** iOS drops the background and paints everything one colour, which would hide dark words on a
  cream button. In `.accented` every button takes the quiet fill with plain text, and pictures are desaturated.
- **StandBy:** the background is a removable `containerBackground`.
- **Large text:** the type scale up to the first accessibility size. When it doesn't fit, `ViewThatFits` drops the
  quote, then rows, never the title or the main button.
- **VoiceOver:** small reads as one sentence with its age. In the others the title, each button and each row are apart.

### 7. Files, tests, proof

**Server and relay**

- `host/http/tools/appointment-tools.ts` and a new `host/outputs/next-calendar-event.ts`: the read.
- `connector-tool-signatures.ts` and the lists in the connector tests; a wire fixture written by the server's test.
- `apps/push-relay/apns-request.ts`: `content-available`; `apps/voice-server/src/push/apns.test.ts` checks the exact
  payloads.

**Shared Swift**

- `LifeWire/…/Models/HomeGlance.swift`: the snapshot, and what shows at a given time.
- `LifeAPI.swift`: `readNextCalendarEvent`. No change to `LinkAction.swift`.

**App**

- `LifeWire/…/Models/HomeGlanceStore.swift`: the two files, each read when needed, and whether a change is worth a reload.
- `Life/Connector/HomeGlancePublisher.swift`: writes the snapshot, reloads on news. Work under way is never news.
- `LifeStore.swift` (publish after a read, a queued answer, a discard; clear in `startOver`), `LifeApp.swift` (the two
  pushes), `Shared/WidgetIntents.swift` (Later, the next event), `Shared/AppGroup.swift` (the group's caches).

**Widget**

- `Widgets/HomeWidget.swift` (provider, three layouts, previews) and one line in `LifeWidgets`.
- `Typography.swift`, `Metrics.swift` and `tokens.css`: the design's sizes. `Face` and `NetworkMark` keep their pictures
  on a tinted Home Screen.
- `project.yml`: DM Sans, `Life/DesignSystem/NetworkMark.swift` and `Life/Marks.xcassets` join the widget target, as the
  Watch target takes `Spinner.swift`.

**Docs:** `docs/product.md`, `docs/glossary.md` (home glance, next calendar event), `SECURITY.md` (the event read and
what the phone keeps), `docs/voice/architecture.md`.

**Tests**

- `HomeGlanceTests`: Life's order kept, a queued or discarded card gone, "+N" the rest of the list; the event leading
  only with a physical place, exactly from an hour before to its start; every row of the age table at its boundary;
  parts ageing apart; another pairing's snapshot refused; Later absent when stale, without a return time, or about who.
- `HomeGlanceStoreTests`: work alone never reloads; a copy past its last look does; a copy unreadable at the start keeps its
  event; a widget that draws nothing keeps nothing.
- `scripts/gates/home-glance.test.ts`, on the app's source, which has no unit tests: the background reads are sparing,
  run beside the sync and not while the app is active; no link of the widget's listens or leaves Life.
- Server: the next event picked, a meeting under way, all-day and declined skipped, no calendar gives none, his token
  only. Relay: the new key on a card's push and on no other alert.

**Only a real phone can prove**

- How often iOS lets the background pushes through, and that a card's alert with `content-available` wakes the app.
- That Later runs in the app's process with the app closed.
- That the event's tap reaches the app on iOS 26.5.
- Real memory, tinted and clear looks, StandBy, and that the countdown reads "14 min" in DM Sans in each size.
- That `gog`'s event list carries `location` for his events. If it doesn't, no place and no Directions.

## Steps

1. Server read, relay line and their tests.
2. `HomeGlance`, and the API call, with tests.
3. The publisher, the pushes, Later and the next event.
4. The widget. One hosted build of the finished change, which the root thread starts.
5. Light and dark captures against the design; the phone checks after install.

## Not in this plan

Lock Screen sizes, Smart Stack hints, choosing what a widget shows, Android.

## For the owner to see, since the design doesn't draw them

The countdown's number and unit in one size; "At 14:20" in place of "Leave for" and "By 14:20, by bike"; no "I'm late";
the "As of 14:10" and "Open Life to catch up." states; "Open" on a card with no draft.
