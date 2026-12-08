# Messaging tab: open questions (8 Dec 2026, read-only investigation + cross-check)

I checked the reports' claims against the code, live config, the homeserver and GitHub, all read-only. The four that would most change the plan all hold.

## 1. The four claims that would most change the plan: all confirmed

1. **iMessage can react, edit, unsend, mark read and type with SIP left on.** True.
   - `beeper/platform-imessage` is MIT and not archived. v0.26.6 was published on 2026-12-08.
   - Its README says it is designed for SIP left on ("does not hook into low-level private APIs"), with "~95% feature parity on macOS Tahoe".
   - The README lists react/unreact, edit, typing, activity-status and mark-read as CLI commands (README lines 23-27, 73-87).
   - Not proven yet: no one has run it on this Mac's macOS 27.2.1. A live test is still required.
2. **Double puppeting is off and network-side state is dropped.** True.
   - All 6 bridge configs have `double_puppet.secrets: example.com: as_token:foobar`.
   - All 6 have `tag_only_on_create: true`, `mute_only_on_create: true` and `unread_hours_threshold: 720`.
   - Until this is fixed, the bridged read state and unread counts can't be trusted.
3. **Mute, pin, archive and mark-unread set in Life can't reach any network on a standard homeserver.** True.
   - mautrix v0.33.0 `appservice/http.go:133-145` only handles ephemeral and to-device events in a transaction.
   - No file in `appservice/` handles account data.
   - So these features can only live in Life ("Only in Life").
4. **Tapbacks are read as ordinary iMessage messages.** True.
   - `apps/server/src/sources/imessage.ts:121` filters only `m.item_type = 0`, with no `associated_message_type` check.
   - The WhatsApp O(n²) version subquery is also confirmed at `whatsapp.ts:62-64` (`select x.rowid … order by … limit 1` per row).

One more verified fact that matters: on the homeserver his own Matrix account is joined to **18** rooms, invited to **255**, and has left 3. Every send-side Matrix action (read receipts, typing, `/sync` ephemeral events) needs a join per portal first.

## 2. Contradictions between reports

- **iMessage mark-read and typing.** The unread and group-pictures reports say "impossible without SIP; BlueBubbles only". The imessage report says platform-imessage does both with SIP on. The README backs the imessage report, so the other two are out of date on this point.
- **Meta read receipts.**
  - The unread report lists "read_receipts true" for WhatsApp, LinkedIn and LINE only.
  - The group-pictures report says Instagram and Messenger have "no" read receipts.
  - The bridge-grid report says the flag is absent but a handler exists (`HandleMatrixReadReceipt`), so it is unknown, not no.
  - The bridge grid is the more careful reading. It should be tested live on one Messenger room.
- **Sending read receipts and typing as his Matrix user.** The unread report assumes his account can post `m.read`. Only the group-pictures report notes that he is only invited to 255 of the rooms, so each portal needs a join first. Whether that join causes anything visible on the network is untested.
- **Double puppeting.**
  - The unread report says it is required, and it is: without it, reads done in the real apps never show up as his.
  - The group-pictures report says "no double puppet needed". That is only true for sending.
  - The two reports agree once you split the directions.
- **Small count differences, which don't matter.**
  - iMessage tapbacks: 3,494 in the imessage report, 3,503 in the history-media report (different moments).
  - iMessage rows: 120,744 against 120,683.
- **Telegram.** The history-media report sees a copy "stalled since 2026-10-28". The bridge-grid report finds the bridge logged out, with no `telegram.db`. These agree: the stall is the logout, not a bug in Life.
- **Bridge versions.** The bridge-grid report says the running LinkedIn and WhatsApp versions don't match the pins in `networks.ts`. Two other reports cite bridge source line numbers at v0.33 and v0.2611.0, so some of those line references may not match the binaries actually running.

## 3. Decisions only the owner can make (with a recommended default)

1. **Should Life drive Messages.app through Accessibility (platform-imessage) so iMessage gets reactions, replies, edit, unsend, mark-read and typing?** Default: yes, after a live test on this Mac. Never turn SIP off.
2. **Should "mark read" send real read receipts to the other person, which is new data leaving the Mac?** Default: off for every network, with "read only in Life" as the normal behaviour, and an explicit tap per network for real receipts.
3. **Should Life send his typing indicator to the networks?** Default: off.
4. **Should double puppeting be turned on (one homeserver registration plus bridge restarts) so his real-app reads, mutes and pins flow into Life?** Default: yes.
5. **Should Life join his account to all 255 invited portals, needed for typing, `/sync` and receipts?** Default: yes, but test on one room first to check nothing visible reaches the network.
6. **Is it fine that mute, pin, archive and mark-unread exist only inside Life and never sync to the real apps?** Default: yes, labelled "Only in Life".
7. **May Life add a `(chat, at)` index to each archive database? It changes the archive's schema but adds no table.** Default: yes, together with the next archive change.
8. **May Life delete the 13,058 duplicate copies of the one churned WhatsApp row? That is a migration.** Default: no deletion for now. Fixing the query alone already brings the scan from 51 s to 0.25 s.
9. **Should the bridge copy start keeping stickers, reactions, reply links, GIF and voice flags, and link previews in the new tables he already approved?** Default: yes.
10. **Should his languages become structured, as `languages: [en, fr, th]` on his `truth/` entry, with `Person.language` widened into a list for everyone (a backfill of 18 entries)?** Default: yes.
11. **Which languages should Life translate?** Default: anything that isn't one of his languages, into his memory language (`memoryLanguage`), on the phone. Thai is added only if he says he wants it.
12. **May outgoing translation use his model provider when tone matters (new data leaving the Mac), or should it stay on-device only?** Default: on-device only, with the provider as an opt-in per send.
13. **Should Telegram be logged back in?** Default: yes. Its copy has been empty since 28 Oct because the bridge is logged out.
# Reports
## imessage
**iMessage: verdict per action (live check on this Mac, 8 Dec 2026)**

## Bottom line
It is not impossible. AppleScript can't do these actions, but the "impossible" note in `acts-and-sends.md:61` and `messages-app.ts:33-39` is only true for osascript. **beeper/platform-imessage** does all of them except mentions, and it works with SIP left on. It is MIT, written in Swift, and was released today (v0.26.6, 2026-12-08). Beeper ships it in production. It works through the Accessibility and Automation APIs plus `chat.db`, with "no private API hooks, no network calls" and "~95% parity on Tahoe" ([repo](https://github.com/beeper/platform-imessage)). The private-API routes all require turning SIP off, which isn't worth it on his main Mac.

## This Mac
- macOS **27.2.1** (26B131), arm64.
- SIP and Authenticated Root are both **enabled**. No boot-args are set.
- No BlueBubbles or Beeper app is installed.

## Why Messages.app scripting can't do it
`sdef /System/Applications/Messages.app` has only three commands: `send`, `login` and `logout`. Its classes are participant, account, chat and file transfer. **There is no message class**, so a script has nothing to react to, reply to, edit, unsend or mark read. Shortcuts' built-in Messages action also only sends a message; I'm stating that from memory, I didn't check it on this Mac.

## Per action

| Action | AppleScript (today) | platform-imessage, SIP on | BlueBubbles / imsg Private API, SIP off |
|---|---|---|---|
| Threaded reply | no | **yes** (`reply <guid> "text"`) | yes |
| Classic tapbacks, add or remove | no | **yes** (`react` / `unreact`: heart, like, dislike, laugh, emphasize, question) | yes |
| Emoji tapbacks (iOS 18 / macOS 15+) | no | **yes** (`Reaction.custom(emoji:)`; the todos mark "fix sending emoji reactions (🎉)" as done) | the docs don't say |
| Edit | no | **yes** (`edit`) | yes, but reported broken on Tahoe ([openclaw docs](https://docs.openclaw.ai/channels/bluebubbles/index.html)) |
| Unsend | no | **yes** ("Undo send") | yes |
| Mark read / unread | no | **yes** (`mark-read`, `mark-unread`) | yes |
| Send typing indicator / read theirs | no | **yes** (`typing on`, `activity-status`; "fix receiving typing indicators on tahoe" is marked done) | yes |
| Mute | no | **yes** (`mute`) | — |
| Mentions (send) | no | not listed; it receives them only | not documented |
| Group rename, members, photo | no | planned | yes |

## What each route costs
- **platform-imessage (cheapest safe route).**
  - **Permissions:** Life.app would need Accessibility, Automation and Contacts, plus Full Disk Access to read `chat.db` on macOS 27, which Life already relies on.
  - **No SIP change and nothing injected into Messages.** It drives Messages.app's own UI through Accessibility. It can start its own hidden Messages instance ("discrete instance", `MessagesInstanceTarget.swift:87-89`, `EclipsingWindowCoordinator.swift`) and borrows the clipboard (`Pasteboard+Backup.swift`, restored afterwards).
  - **Risks:**
    - It is UI automation, so it can break after a macOS update. Beeper patches it often: three releases in the last 5 days.
    - It can clash with another process driving Messages at the same time. Their todos say cross-process coordination is still open.
    - It may briefly touch his visible Messages window.
    - It runs only while his Mac is awake and logged in.
  - **Integration options:** use the SwiftPM library inside the Swift helper, or call `imessage-cli` (`brew install beeper/tap/imessage-cli`) from the server.
- **BlueBubbles Private API or `imsg launch`.**
  - **Requirements:** turn SIP off in Recovery, plus `DisableLibraryValidation` and a reboot. Verified on 26.0 to 26.5.x; **macOS 27 isn't covered** ([openclaw private-api](https://docs.openclaw.ai/channels/imessage/private-api), [BlueBubbles install](https://docs.bluebubbles.app/private-api/installation)).
  - **Risks:**
    - It weakens his whole Mac's security.
    - It turns off iOS apps on the Mac.
    - The helper falls out after every macOS upgrade or Messages restart.
    - Even its own authors recommend a dedicated Mac.
  - **Not recommended.**
- **mautrix-imessage.** It has two Mac connectors:
  - "Normal Mac" uses AppleScript, so it has the same limits as Life today.
  - "Barcelona" needs **both SIP and AMFI off** ([mau.fi docs](https://docs.mau.fi/bridges/go/imessage/index.html)).
  - Its last push was 2026-05.
- **beeper/imessage (the pypush approach of registering as a fake Apple device)** has been **archived since Apr 2024** (`gh api repos/beeper/imessage`). It also puts his Apple ID at risk. Dead end.

## Reading side: real counts from `chat.db` (read-only, 120,744 rows)
- **Tapbacks.** `associated_message_type` 2000–2006 means added, 3000–3006 means removed. There are 3,476 adds and 18 removals.
  - Emoji tapbacks are type **2006** (189 rows) with the emoji in `associated_message_emoji`.
  - Type 1000 (1 row) is a sticker placed on a message.
  - **All 3,494 tapback rows are `item_type 0` with a text or attributedBody**, so `imessage.ts:121` reads them today as ordinary messages ("Loved …"). This confirms the suspicion at research.md:22.
- **Replies.** `thread_originator_guid` is set on 4,633 rows, with `thread_originator_part` giving which part of the message was replied to. Note that `reply_to_guid` (33,303 rows) is **not** the reply link: it just points at the previous message.
- **Edits.** `date_edited > 0` on 545 rows, the latest on 2026-12-07. The edit history lives in the `message_summary_info` plist, which is filled on 71,515 rows.
- **Unsend.** `date_retracted` is **0 on every row**, so that column is not where unsends show up here. They appear instead as rows with `date_edited` set, no body, and the retracted parts recorded in `message_summary_info`: 66 rows look like full unsends.
- **Read state.**
  - His side: `is_read` covers 64,906 of 64,955 incoming messages, and `date_read` is set on 58,193.
  - Their side: read receipts exist on 12,485 of 49,541 outgoing iMessages.
  - Per chat: `chat.last_read_message_timestamp` is set on 1,298 of 1,579 chats.
- **Mentions.** They sit in `attributedBody` (`__kIMMentionConfirmedMention`), found in about 37 rows. `has_unseen_mention` is set on 11 rows.
- **Typing.** It is not stored in `chat.db` (no unfinished rows). The only way to read it is live, through Accessibility (platform-imessage `activity-status`).
- **Text storage.** `text` is NULL on 116,802 rows that have an `attributedBody`. `imessage.ts:148` already decodes that, which is fine.

## What Life would need
1. **Reading:** handle `associated_message_*` (stop storing tapbacks as messages and save them as reactions), `thread_originator_guid`, edits and unsends from `date_edited` plus `message_summary_info`, and read state. This fits the new archive tables he already approved, but it changes the reader `imessage.ts`.
2. **Sending:** add platform-imessage as a second Messages.app path (the library inside the Swift helper, or the CLI) and set `TAKES.reply` and reactions to true.
   - This touches strict paths: the send path, `messages-app.ts`, and `scripts/imports.test.ts:187-200`, which allows exactly one Messages.app send.
   - Update `acts-and-sends.md:61`.
   - Add a line in `SECURITY.md` for the new Accessibility permission. Nothing new leaves the Mac.
   - Prove it with a live run on 26B131 before relying on it; I haven't tested it on macOS 27.
3. **Mentions:** keep them read-only for now. No known route sends them without SIP.

Sources:
- [beeper/platform-imessage](https://github.com/beeper/platform-imessage)
- [openclaw imsg private API](https://docs.openclaw.ai/channels/imessage/private-api)
- [openclaw BlueBubbles](https://docs.openclaw.ai/channels/bluebubbles/index.html)
- [BlueBubbles Private API install](https://docs.bluebubbles.app/private-api/installation)
- [mautrix-imessage docs](https://docs.mau.fi/bridges/go/imessage/index.html)
- [beeper/imessage (archived)](https://github.com/beeper/imessage)
- [chat.db reference](https://jachimo.github.io/research/imessage-chatdb-reference)
- [Forensic Focus on edits and unsends](https://www.forensicfocus.com/forums/general/changes-to-sms-db-in-ios-16-for-unsent-and-edited-messages/)

## unread
Short answer: Life can read unread state accurately on every platform it covers. Marking a chat read can reach the real network for the bridged platforms and WhatsApp, but not for iMessage. Mute, pin, archive and mark-unread set in Life cannot reach any network, because of how the homeserver talks to the bridges, so those stay Life-only.

## 1. Reading unread state

| Platform | Where unread lives | Live numbers (read-only) | How reliable |
|---|---|---|---|
| WhatsApp | `ChatStorage.sqlite` table `ZWACHATSESSION`: `ZUNREADCOUNT` (a value of -1 means he marked the chat unread), `ZARCHIVED`, `ZHIDDEN`, `ZREMOVED`. Mute is `ZWACHATPUSHCONFIG.ZMUTEDUNTIL`. | 471 chats. 23 have unread messages, 6 are at -1 (marked unread), 69 archived. 5 mutes set (an earlier query, which failed, also counted them all as still active). | Good. The Mac app mirrors his phone through WhatsApp's own sync. I found no column for pinned chats, so pin probably lives in `AppState/` (not verified). |
| iMessage | `chat.db`: `message.is_read`, plus `chat.last_read_message_timestamp` and `chat.is_archived` | 120,683 messages, only 2 unread from others. 0 chats archived. Pins live in the `com.apple.messages.pinning` preferences. | Good. Read state syncs through iCloud, so reading on his phone clears it on the Mac. |
| LINE, Instagram, Messenger, LinkedIn, Telegram | Matrix receipts on his homeserver (`receipts_linearized`) and his per-room counts (`event_push_summary.notif_count`) | All 244 receipts were posted by bridge-side ghost accounts, none by his own Matrix account. All 276 rooms show unread for him (2,636 in total, up to 441 in one room), because nothing ever reads on the Matrix side. There are no tags, no room settings and no push rules. Telegram has no bridged rooms yet. | **Not usable today.** |

The bridged rooms are wrong for one reason: **double puppeting is off.** Every bridge config's `double_puppet.secrets` still holds only the example entry `example.com`. Without it, when he reads a chat on his phone, mautrix posts that receipt as a ghost account instead of as him (`mautrix@v0.33.0/bridgev2/portal.go:2882-2911`, `:4048`). Mark-unread coming from the network is dropped completely (`portal.go:4088-4103`), and so are mute and tag changes (`portal.go:5146-5153`).

The fix:
- Add one shared "doublepuppet" registration on his homeserver (URL left empty, user namespace not exclusive).
- Put its `as_token` under each bridge's `double_puppet.secrets` (https://docs.mau.fi/bridges/general/double-puppeting.html).
- Set `tag_only_on_create` and `mute_only_on_create` to false.

The right place is `withKeys` / `withCatchUp` in `apps/server/src/host/bridges.ts:64-95,158-160`, the code that already rewrites bridge configs. After that, his reads, mark-unreads (`m.marked_unread`), mutes (push rules) and pins (`m.favourite`) from the real apps land as his own Matrix state. Unread count then becomes the standard Matrix per-room count. It is one config change plus bridge restarts, small effort.

One more catch: the bridges' catch-up rule marks chats older than 720 hours as read (`unread_hours_threshold: 720`), so very old unread chats will look read.

## 2. Marking read, and whether it reaches the real network

- **Bridged platforms: yes.**
  - When his Matrix account posts a read marker (`m.read`), the homeserver forwards it to the bridge; every registration has `receive_ephemeral: true`. The bridge then calls the network (`portal.go:956-1010`).
  - Each network has its own handler: Instagram `MarkRead` (`instagram/src/pkg/igconnector/handlematrix.go:303`), Messenger (`messenger/src/pkg/connector/handlematrix.go:505`), LinkedIn `MarkConversationRead` (`linkedin/src/pkg/connector/handlematrix.go:266`), LINE (`line/src/pkg/connector/userinfo.go:23`), Telegram (`telegram/src/pkg/connector/handlematrix.go:1099`).
  - WhatsApp calls `Client.MarkRead` (https://github.com/mautrix/whatsapp/blob/main/pkg/connector/handlematrix.go, line 321). The other person sees blue ticks, unless his WhatsApp privacy setting has read receipts off, in which case whatsmeow sends a "read-self" receipt that only clears his own devices (whatsmeow `receipt.go:221-224`).
- **Reading privately is Life-only.** The bridge only acts on `m.read` (`portal.go:960`). The private receipt (`m.read.private`) and the "fully read" marker (`m.fully_read`) never reach the network (spec: https://spec.matrix.org/latest/client-server-api/#private-read-receipts). The networks don't offer a hidden read anyway, apart from WhatsApp's global setting.
- **WhatsApp reach is partial.** Only chats the bridge has already seen can be marked read: 43 rooms against 471 chats.
- **iMessage: no.** AppleScript has no "mark read". The only route is BlueBubbles' Private API helper, which needs SIP off (https://docs.bluebubbles.app/private-api/). So in iMessage, "read" is Life-only, and it clears once he opens the chat on any Apple device.
- **This is a new thing leaving the Mac.** Marking read sends read receipts to the other person. It needs its own line in `SECURITY.md` "What leaves the Mac" and an off switch. It also needs the owner's ruling to widen "Life acts in one place" (`AGENTS.md` invariants, `acts-and-sends.md`).

## 3. Mark unread, mute, pin and archive

Sent from Matrix, none of these reach any network on his homeserver:
- The bridges do have handlers: WhatsApp has `HandleMute`, `HandleRoomTag` (pin) and `HandleMarkedUnread` (mautrix/whatsapp `handlematrix.go:640-703`); Instagram and Messenger have mute and pin (`igconnector/handlematrix.go:492-523`); Telegram has mute and pin (`telegram/.../handlematrix.go:1294-1331`). LINE and LinkedIn have none.
- But those handlers are triggered by per-user room settings ("account data"), and a standard homeserver never sends account data to bridges. Its deliveries carry only messages and ephemeral events like receipts and typing (`mautrix@v0.33.0/appservice/http.go:136-140`, https://github.com/matrix-org/matrix-spec-proposals/pull/2409). Only Beeper's own homeserver forwards them.
- Archive has no Matrix-to-network handler at all in bridgev2 v0.33. The `archive` room feature is only a flag (`event/capabilities.go:69`), and no room advertises it.
- Live room features: no room advertises `archive` or `mark_as_unread`.
  - `read_receipts: true`: WhatsApp, LinkedIn, LINE.
  - Typing and edit: WhatsApp, LinkedIn, Messenger and Instagram (the LINE rooms advertise neither).
- Mark-unread itself is standard Matrix (`m.marked_unread`, spec v1.12, https://spec.matrix.org/v1.12/client-server-api/#unread-markers). It is honoured on the network only when a bridge receives it, and none does here.

The other direction does work once double puppeting is on: pins and mutes made on the network flow in (Instagram, Messenger, Telegram and WhatsApp have the code for it), and so do mark-unreads (Instagram/Messenger `handlemeta.go:635`, LinkedIn `chatsync.go:149`).

## 4. Recommended design

1. **Read state comes from each network.** WhatsApp from `ZUNREADCOUNT` (treat -1 as unread) plus `ZARCHIVED` and `ZMUTEDUNTIL`. iMessage from `is_read` and `is_archived`. Bridged chats from his own Matrix unread counts, read through `withHomeserver` the same way `roomFeaturesOf` does (`apps/server/src/sources/matrix.ts:175-187`). Effort: small, but turn on double puppeting first.
2. **"Mark read" has two levels:**
   - Default "read in Life": a Life-only overlay that hides the badge and sends nothing.
   - "Read on <network>": public `m.read` through his Matrix account, which is a real read receipt. Shown only where the room's `read_receipts` feature is true, so WhatsApp, LinkedIn and LINE today. It is behind a per-platform setting, off until he says yes.
   - It is never offered for iMessage.
3. **Mark unread, mute, pin and archive are one Life-only overlay per chat**, kept in Life's state (not the archive), with what's on the network shown beside it: WhatsApp and iMessage from their databases, the rest from Matrix tags and push rules after double puppeting.
   - Label it honestly: "Only in Life."
   - Life's notifications obey Life's mute; the real apps keep their own.
   - Don't write Matrix tags or `m.marked_unread` expecting them to sync: they won't.
4. **Rejected:** faking homeserver deliveries to push those settings into the bridges, and forking the 5 bridges. Both are fragile and too much upkeep for a pin.

Effort:
- Double puppeting: about a day, including a homeserver config change and restarts.
- The unread reader per source: about a day.
- The Life-only overlay and its endpoint: about a day.
- Read receipts to networks: half a day of code, plus `SECURITY.md`, the invariant change and his ruling, on strict paths.

Risks:
- Accidental blue ticks: keep network read off by default, and send it only on an explicit tap.
- With double puppeting, his account's receipts get tagged with the bridge's marker; mautrix handles that, but test it once.
- WhatsApp chats the bridge has never seen can't be marked read on the network.

## languages


## Languages: what Life holds, and the smallest design that would work

### Short answer
He has told Life which languages he speaks, but only in prose, and nothing reads it as a language setting. Life has no record anywhere of which languages he wants translated.

### Where his languages are today
1. **`~/Life/truth/me.md:3-4`** says he works in "English, French and Thai". The line has been there since the data repo's first commit, e6048c6c7. No code parses it:
   - `readMe` pulls out only the first paragraph, `## Goals` and `## What Life may keep` (`apps/server/src/memory/read-truth.ts:28-33`).
   - The whole file reaches agents only as quoted prose on his own page (`apps/server/src/memory/pages.ts:116`).
2. **Mac setup's language pills** (`apps/mac/Sources/LifeApp/SetupSteps.swift:116`) ask "Which languages are spoken around you?". The pick is thrown away:
   - `langs` lives only in memory (`apps/mac/Sources/LifeApp/SetupWindow.swift:139`).
   - It is reduced to the voice transcriber mode (`SetupWindow.swift:549-552`) and sent as `voice language-mode` (`:594`).
   - Live, voice's `processing_switches.transcriber` reads `speech`, which fits Thai plus a local language being ticked. The actual list is gone.
   - `docs/use/voice.md:21` describes this step as "which languages you speak".
3. **`settings.json` in LIFE_STATE_DIR** has a single language key, `memoryLanguage = "English"`. It comes from `apps/server/src/core/settings.ts:277`, is set by `init --language` from the Mac's locale (`SetupWindow.swift:120-123,431`), and is substituted as `{{language}}` in prompts (`apps/server/src/models/prompt-parts.ts:75`).
4. **`truth/people.yaml`:**
   - 18 of the 50 entries have `language:` (13 fr, 3 en, 2 th).
   - His own entry, the one with `called`, has no `language`.
   - The field is a single value limited to en, fr or th (`apps/server/src/records/truth.ts:35`).
   - It is read only as "speaks X" lines: `apps/server/src/memory/pages.ts:108`, `apps/server/src/memory/naming-context.ts:567,585` and `apps/server/src/memory/voice-naming.ts:132`.
5. **The iPhone app** has no language setting. `LineTranslation` uses the phone's `Locale.preferredLanguages`, always translates into English, and ignores `memoryLanguage` (`apps/voice/apps/ios/Life/DesignSystem/DraftBlock.swift:434-472`).
6. **Nothing says "translate"** in `memory/corrections.jsonl`, `labels.jsonl` or `people-inferred.jsonl` (0 hits each), in `truth/` git history, or in the desk's thread entries (0 hits for tradu, translat, langu or speak). The 21 `"translation"` hits in `memory/decisions.jsonl` are agent-written draft translations (`apps/server/src/memory/draft.ts:56`), not a preference he gave.
7. **Per contact or per chat:** each person's `memory/communication-styles/<id>.json` (67 files) covers "language (which, and when they switch or mix)" as prose only (`prompts/memory-communication-style.v3.md:27`). Nothing records a language per chat.

### Proposed design (minimal)
1. **His languages (a fact about him):** put `languages: [en, fr, th]` on his own `truth/people.yaml` entry.
   - The better end state is to widen `Person.language` (an en/fr/th enum) into `languages: BCP-47[]` for everyone.
   - That needs a backfill of the 18 existing entries, which needs his OK.
   - The three readers above would change to read the list.
   - It is written only through `changeDirectoryEntry` on his yes.
   - Setup's pills could prefill it, but they ask about languages spoken around him, not his own. So the setup question would need rewording first.
2. **Which languages to translate (a preference):** add `translation: { into: <memoryLanguage>, from: string[] | "not-mine" }` to `settings.json`, changed through the existing `change_setting`.
   - The default is `"not-mine"`: translate anything that isn't one of his languages.
   - Listing Thai explicitly covers a language he speaks but reads slowly.
   - Pair it with the phone app over the connector so `LineTranslation` stops hardcoding English.
3. **A chat's language (worked out when shown, never stored):**
   - First, the language he set for that chat, if any, as a new optional `language` on its `truth/` chat entry.
   - Otherwise, the most common language of the other side's last ~30 messages, detected on the phone with `NLLanguageRecognizer` at ≥0.8 confidence (the same check it already uses).
   - Otherwise, the person's `languages[0]`.
   - Groups keep each message's own detected language.
   - Tone (tu/vous, Thai polite particles) comes from the communication-style prose, and only the model step uses it.
4. **Incoming messages:** `LineTranslation` shows the translation under the message when the message's language is in `translation.from` (or not one of his), into `translation.into`. It stays on-device with Apple Translation, which lists Thai. Check each language pair with `LanguageAvailability` before translating. The packs download once and are shared across apps. Translations are never saved back into memory.
5. **Outgoing messages:**
   - He types in any of his languages. If that differs from the chat's language, the composer makes a draft in the chat's language.
   - On-device Translation runs first. His provider is the optional choice when tone matters, which `decisions.md:31` already allows, but it needs new `SECURITY.md` "What leaves the Mac" lines and must pass `scripts/what-leaves.test.ts`.
   - The bubble shows the translated text, which is exactly what gets sent, so the "exactly as shown" rule holds.
   - His own words go underneath as `translation`. That flips the field's current meaning (`apps/server/src/memory/draft.ts:56`), so the glossary needs updating.
   - An edit translates again; nothing is sent until it is redone. Agent-written card drafts keep today's shape: `text` in their language, `translation` in his.

### Effort and risks
- **Effort:** about one small PR for the setting, the phone reading it and the chat-language logic. A second PR for the truth schema change and its backfill, which needs his OK on the list of 18 entries.
- **Risk:** Apple Translation is reported to fail with "Offline models not available" even when it says a pack is installed, so test on a real phone (it doesn't translate in the simulator).
- **Risk:** on-device translation ignores tone (politeness levels, particles). That is the reason for the optional model step.

Sources:
- [Apple: TranslationSession](https://developer.apple.com/documentation/translation/translationsession.md)
- [Apple: LanguageAvailability](https://developer.apple.com/documentation/translation/languageavailability.md)
- [Apple: Translating text within your app](https://developer.apple.com/documentation/translation/translating-text-within-your-app.md)
- [WWDC24 10117 notes (languages include Thai)](https://wwdcnotes.com/documentation/wwdc24-10117-meet-the-translation-api/)
- [Apple Developer Forums: "Offline models not available"](https://developer.apple.com/forums/thread/813109)

## history-media
**History and media for the Messaging tab: measured read-only on copies of the live data (8 Dec 2026)**

Two things need fixing before any work on paging:
- **WhatsApp:** one WhatsApp message (a type 12 system row with no chat) was stored as 13,059 separate versions between 28 Oct 07:20 and 29 Oct 02:00 UTC. As a result, any WhatsApp read across all chats whose window reaches back before 28 Oct takes about 51 s. The same scan from 1 Dec takes 13 ms.
- **iMessage:** 3,503 tapbacks currently show up as ordinary messages. `imessage.ts:118` filters `item_type = 0` but not `associated_message_type`.

## 1. How far back each source goes

Scratch copies were made with `.backup` from `?mode=ro`. Synapse was queried read-only. Times are on the copies.

| Source | Rows (messages) | Chats | Earliest to latest | Indexes today |
|---|---|---|---|---|
| WhatsApp archive | 127,701 (114,017 distinct) | 539 | 2011-04-28 to 2026-12-08 | only `(chat, id)` (`whatsapp.ts:562`) |
| WhatsApp ChatStorage (live) | 38,372 | | 2011-06-14 to now | about 20, including by date |
| Instagram | 23,557 (21,488 from an export, 2,069 live since 2025-08-20) | 272 | 2024-11-11 to now | only `(chat, eventId)` (`archived.ts:296`) |
| LINE | 2,373, live only | 102 | 2026-09-21 to now | same |
| Messenger | 933 | 41 | 2014-08-08 to 2026-11-15 | same |
| Telegram | 1,605 | 54 | 2021-05-12 to **2026-10-28**: nothing since, file last written 2 Dec. Probably a stalled copy, worth checking | same |
| LinkedIn | 72 | 20 | 2021-04-10 to 2026-10-09 | same |
| beeper.sqlite | 3,862 | 108 | 2021 to 2026-10-29, untouched since 30 Oct (looks retired) | unique key only |
| iMessage chat.db (read live) | 120,744, plus 7,179 attachments | 1,579 | 2015-06-26 to now | Apple's own, including `chat_message_join(chat_id, message_date)` |

- `~/Life/imports/` holds only `chatgpt` and `claude`. Messaging exports are already inside the archives above.
- Media on disk:
  - `archive/media`: WhatsApp 6.4 GB, Instagram 242 MB, LINE 192 MB, Telegram 2.3 MB.
  - Synapse `media_store`: 966 MB. `homeserver.yaml` sets no `media_retention`, so it is kept forever.
- iMessage files are mostly missing from this Mac: 4,058 of 4,213 attachment paths do not exist. Even 2026 is 12 present and 325 missing, so they are probably offloaded to iCloud. Check this again from Life.app's own process (Full Disk Access) before designing around it.

**Query times: latest 50 messages for one chat (busiest chat)**

| Source | Today | With a new `(chat, at)` index |
|---|---|---|
| WhatsApp, real latest-version SQL | 24 ms; plan: `SEARCH messages_by_id (chat=?)` then `TEMP B-TREE FOR ORDER BY` | 0.2 ms; plan: `SEARCH m USING INDEX m_chat_at (chat=? AND at>?)`, no sort. The file size did not visibly change. |
| Instagram, `LATEST_VERSIONS` | 4.1 ms | 0.11 ms |
| iMessage | 2.3 ms on its covering index | already fine |

**Query times: latest message for every chat**

| Source | Time |
|---|---|
| WhatsApp, `group by chat max(at)` | 88 ms (the index does not help) |
| WhatsApp, with preview row | 121 ms (54 ms with the index) |
| Instagram | 4 ms |
| iMessage | 9 ms (1,553 chats) |

**The WhatsApp churn bug**
- The version subquery in `sqlOf` (`whatsapp.ts:62-64`) is O(n²) on that message's 13,059 copies: 51.3 s for all history.
- The same result from `row_number() over (partition by chat, id order by (text<>'' or media<>'') desc, rowid desc)` takes **0.25 s**, with the same 111,645 rows.
- It hits `readChats` (`chat-events.ts:38-60`), because that calls every source's `read(start, end)` over all chats and filters in memory. Per-chat queries are not affected, since the row has no chat.

**Recommendations**
- **Thread read:** a new per-source query by chat, never `readChats`. Use keyset paging on `(at, id)`: `where chat=? and at < :cursor order by at desc limit 50`, then prefetch the next page when he scrolls near the top. That reaches back to 2011 with flat cost.
- **Index:** add `create index … on messages(chat, at)` to each archive. It is not a table, but it changes the archive's schema, so ask him with the next archive change (decisions.md already approves the new tables).
- **Chat list:** `group by chat, max(at)` per source is under about 120 ms in total today. Cache it and update it from `message.received`. A stored chat-list table is not needed yet.
- **WhatsApp fix:** rewrite the version selection (`whatsapp.ts:62`) as the window function. That needs no data change. Then find why that row was re-copied: `chat` is NULL, `text` and `media` are empty, and it stopped on 29 Oct. Deleting the 13k copies would be a migration and needs his yes.
- **iMessage fix:** add `and m.associated_message_type = 0` to the reader, and store tapbacks as reactions in the new tables.

## 2. Stickers, GIFs, voice notes and link previews

**What the data holds** (counts are distinct messages in the archive unless noted)

| | WhatsApp (ChatStorage, then archive) | Matrix bridges (Synapse, then archive) | iMessage (chat.db) |
|---|---|---|---|
| Stickers | Type 15: archive has 52 `.webp` (static or animated WebP) and 18 `.was` (WhatsApp's animated-sticker format, likely zipped Lottie: unverified, no file opened) | 6 `m.sticker` events (5 `image/webp` from Instagram, 1 `video/lottie+json` from WhatsApp). Messenger sends about 70 webp as `m.image`. Archive: **not copied**, since only `m.room.message` and `m.room.redaction` are (`bridged.ts:293`) | 99 `is_sticker=1` (93 PNG, 5 HEIC, 1 GIF); 5 Genmoji (`emoji_image_content_identifier`). Read today as plain files |
| GIFs | Type 11, `.mp4` (34 of 221 downloaded) | 6 `m.video` flagged `fi.mau.gif`/`loop`. The archive keeps only `m.video` plus mime, so the GIF flag is lost | 46 `image/gif` |
| Voice notes | Type 3: 237 of 494 have files (opus 152, aac 63, mp3 21) | 6 `m.audio` with the MSC3245 voice flag (ogg/opus). The archive keeps `m.audio`, not the voice flag | 3 `is_audio_message` (CAF) |
| Link previews | Type 7: 673 in ChatStorage with `ZTITLE`, `ZMEDIAURL`, `ZMETADATA`, 68 with a thumbnail. The archive keeps only text and a `.mmsthumb` (27), and the reader drops that (`whatsapp.ts:51`) | 288 `com.beeper.linkpreviews` with `og:title`, `og:description`, `og:image`, `matched_url`; 154 have an image. Archive: **not copied** (`bridged.ts:180-190` keeps only `body` and `url`) | 1,544 URL balloons, 1,501 with `payload_data` (an archived `LPLinkMetadata`), plus 2,859 `.pluginPayloadAttachment` files |
| Thumbnails | | 19 `info.thumbnail_url`, dropped | |

**Bridge settings**
- Telegram sets `animated_sticker.target: gif` and `convert_from_webm: false`. WebM video stickers would arrive as `video/webm`, which AVPlayer cannot play ([Apple forums](https://developer.apple.com/forums/thread/775937)). None are in the data so far.
- WhatsApp's bridge sets `target: webp`, yet one sticker arrived as raw Lottie JSON. Only `ffmpeg` is on PATH, and `lottieconverter` is missing, which probably explains it.

**How iOS can render each**
- **Static and animated WebP, GIF, APNG:** ImageIO `CGAnimateImageAtURLWithBlock` ([Apple](https://developer.apple.com/documentation/imageio/cganimateimageaturlwithblock(_:_:_:).md)). WebP decodes on iOS 14 and later; Apple doesn't state this, it comes from a [WebKit bug report](https://bugs.webkit.org/show_bug.cgi?id=217897). No dependency needed; SDWebImage is not required.
- **HEIC and PNG stickers, Genmoji:** `UIImage`. Genmoji have a static HEIC fallback.
- **GIFs sent as mp4:** `AVQueuePlayer` with `AVPlayerLooper`, muted and autoplaying.
- **Lottie** (`.tgs` is gzipped Lottie, `.was`, `video/lottie+json`): `lottie-ios` would be a new dependency. Instead, render it once on the Mac to animated WebP with rlottie/`lottieconverter` (the bridges' own converter) and keep the phone on ImageIO.
- **WebM:** ffmpeg on the Mac to mp4 or animated WebP.
- **Voice:** AVPlayer has no Ogg. Opus plays only in MP4 and only from about iOS 17 ([Apple forums](https://developer.apple.com/forums/thread/759210)). Transcode to AAC m4a on the Mac with ffmpeg, which `chat-voice-notes.ts:29` already uses.
- **Word coloring for voice notes:** the transcript comes back as `{text}` only (`chat-voice-notes.ts:9`). Live word coloring needs word timings from the voice server.

**What to store and serve**
1. **Bridge copy** (`bridged.ts`): also copy `m.sticker` (as type `m.sticker`, keeping `body` as its emoji alt text) and `m.reaction`. Store the flags that are dropped today (`fi.mau.gif`/loop, MSC3245 voice, `m.in_reply_to`, `thumbnail_url`) and `com.beeper.linkpreviews`, all in the approved new tables or a JSON column.
2. **WhatsApp copy:** keep type 7's `ZTITLE`, `ZMEDIAURL` and its thumbnail. Map type 15 to sticker and type 11 to GIF.
3. **iMessage:** decode `payload_data` into title, URL and image, and mark `is_sticker`. Nothing new to store, since chat.db is read live.
4. **A `hisOnly` media route:** serves the bytes, a thumbnail of about 512 px made with `sips`, and a playable form converted once and cached under derived/:
   - Lottie and WebM to animated WebP
   - ogg, opus and caf to m4a
   - GIF-mp4 unchanged
5. **Link previews:** show only what the network already sent (WhatsApp, Beeper, Apple metadata). Do not fetch URLs from the Mac, because that sends traffic out and would need a new SECURITY.md line.
6. **Fallback:** when a sticker cannot be converted, show its emoji alt text or the first frame.

Effort estimates:
- Paging, the index and both read fixes: about 1 PR.
- Copying the dropped fields: 1 PR per source on strict paths, plus the migration ask.
- Media route and conversion cache: 1 PR.

Sources:
- [CGAnimateImageAtURLWithBlock](https://developer.apple.com/documentation/imageio/cganimateimageaturlwithblock(_:_:_:).md)
- [WebKit 217897](https://bugs.webkit.org/show_bug.cgi?id=217897)
- [Apple forums 775937 (WebM, Opus in MP4)](https://developer.apple.com/forums/thread/775937)
- [Apple forums 759210 (Opus from iOS 17, MP4 only)](https://developer.apple.com/forums/thread/759210)
- [MSC4095 bundled URL previews](https://github.meowingcats01.workers.dev/matrix-org/matrix-spec-proposals/pull/4095/files)
- [mautrix-imessage urlpreview.go](https://www.github.com/mautrix/imessage/blob/master/urlpreview.go)

The scratch copies are in `/private/tmp/claude-501/-Users-ericedouard--t3-worktrees-life-t3-77bf0194-eeca78f8bbfb6357/13521d38-c70c-4945-9202-d8170e121b7d/scratchpad/db/`.

## bridge-grid
Capability grid for the six bridged networks (read-only; nothing personal is included)

**Data read.** I read the homeserver at `~/Library/Application Support/Life/bridges/synapse/homeserver.db` read-only (`?mode=ro`), using the same query as `roomFeaturesOf` (`apps/server/src/sources/matrix.ts:175-187`). I grouped rooms by the bridge bot that sent the `com.beeper.room_features` event. 262 of the 276 rooms have one:

| Network | Rooms with the event | Distinct shapes |
|---|---|---|
| Messenger | 109 | 3: e2e / plain / group |
| LINE | 60 | 1 |
| WhatsApp | 43 | 3: dm / group / self |
| Instagram | 28 | 2: dm / group |
| LinkedIn | 22 | 1 |
| Telegram | 0 | Logged out: the bridge has no `telegram.db` |

Support levels come from mautrix-go `event/capabilities.go:227-231`: -2 rejected, -1 dropped, 0 unsupported, 1 partial, 2 full. Telegram's column comes from its source at v0.2611.0 (`pkg/connector/capabilities.go:230-345`).

**Cell source:** **F** = live feature event · **L** = other live homeserver data · **S** = bridge source at the running ref (`--version`; WhatsApp and LinkedIn read at tag v0.2611.0, see Gaps) · "absent" = the key is missing from every live event.

| Capability | WhatsApp | Messenger | Instagram | LINE | LinkedIn | Telegram (S) |
|---|---|---|---|---|---|---|
| reply | 2 F | 2 F | 2 F | 2 F | 2 F | 2 |
| reaction (send) | 2, 1 per msg F | 2, 1 per msg F | 2, 1 per msg F | **-2, rejected** F; receive only (S `sync.go:953`, `client.go:413` returns ErrReactionsNotSupported) | 2 F | 2; 1 per msg, 3 with Premium |
| allowed_reactions | absent (any) F | absent F | absent F | n/a | absent F | per-chat list, or none (rejected) |
| custom emoji reactions | absent F | absent F | absent F | absent F | absent F | yes, from available list |
| edit / edit_max_age | 2 / 900 s F | 2 / 900 s, max 5 edits F | 2 / 900 s, max 5 F | **none** F | 2 / 3600 s F | 2 / no limit (TODO: 48 h for non-admins) |
| delete / delete_max_age | 2 / 48 h F | 2 / no limit F | 2 / no limit F | 2 / 24 h F | 2 / 1 h F | 2 / no limit, hides placeholder |
| delete_for_me | false F+S | false F+S | false F+S | absent F | false F+S | not declared |
| files: max size | 2 GB, all kinds F | 100 MB (e2e), 25 MB (plain) F | 25 MB, **no m.file** (no generic docs) F | no max declared F | 20 MB F | 2 GB |
| files: captions | 2 (not audio/voice/sticker) F | -1 e2e; 2 on image/video/file in plain F | -1 F | **-2 rejected** F | 2 F | (not read) |
| files: other limits | voice ogg/opus only; GIF goes as mp4; stickers F | GIF max 2048 px F | stickers F | voice: many audio types F | voice mp4 only, max 60 s F | (not read) |
| typing: flag (sends his) | true F | true F | true F | **absent** F | true F | true |
| typing: shows theirs | yes S | yes S | yes S | **no** S | yes S | yes |
| read_receipts: flag (sends his) | true F | **absent** F, though a handler exists S | **absent** F, though a handler exists S | true F | true F | true |
| read_receipts: theirs seen live | 85 L | 119 L | 23 L | 17 L | **0** L | — |
| mark_as_unread | absent F; handler exists S | absent F | absent F | absent F | absent F; handler exists S | not declared |
| archive | absent F; room-tag handler S | absent F; room-tag handler S | absent F; room-tag handler S | absent F | absent F | not declared; room-tag handler |
| delete_chat | true F | true F | true F | for everyone only F | true F | per chat type |
| thread | absent F | absent F | absent F | absent F | absent F | absent; forum topics are separate rooms |
| location | 2 F | absent F | absent F | 1 (partial) F | -1 (dropped) F | 2 |
| poll | 2; 12 options, 100 chars F | groups only: 1, multiple choice only, 140 chars F | absent F | absent F | absent F | 2; 12 options, results API |
| max_text_length | 65536 F | 20000 F | **1000** F | 5000 F | 8000 F | 4096 |
| formatting | bold, italic, strike, code, blockquote, lists, mentions 2; headers and links 1 F | bold, italic, strike, code, blockquote, mentions 2 F | as Messenger; groups also @room F | **no formatting key: plain text** F | everything -1 except mentions 2 F | full set (not read field by field) |
| room avatar shown (all rooms, not just groups) | 35 rooms, 30 with an image L | 104 rooms, all with an image L | 30 rooms (29 by the bridge bot, 1 by a contact) L | 63 rooms, 59 with an image L | 23 rooms, all with an image L | — |
| room avatar settable from Matrix | groups (level 2) F; handler S | groups (level 2) F | groups (level 2) F | no F | no F | yes |
| link previews received (messages with one) | 135 L | 2 L | 23 L | 129 L | 0 L, though the bridge has converter code S | yes |
| link previews sent | bridge makes them S `urlpreview.go:93` | none found | none found | none found | none found | server makes them; the bridge passes a NoWebpage flag S `handlematrix.go:538` |
| call notices | incoming call start only, and only within 15 min S `handlewhatsapp.go:631-664`; on in `whatsapp/config.yaml:26`; no end or duration | Meta's own "started / ended / missed" text, parsed by `metaCallOf` (`networks.ts:20-32`) | same as Messenger | "Missed X call" or call with duration S `handlers/call.go:38`; parsed by `lineCallOf` | none | phone call actions incl. missed / busy / hangup S `handletelegram.go:530-544` |
| other features | block user, disappearing timer, invite / kick / leave | message requests (accept button), block user | message requests, block user | — | invite / kick | disappearing timer |

**Gaps that matter for the Messaging tab**
1. **Running versions don't match the pins.** LinkedIn runs v26.09 (`78844440`) and WhatsApp runs v26.10, but `networks.ts` pins both at v0.2611.0. The LinkedIn feature id is still `2026_01_18`. The local Meta source is v0.2610.0 (`3c16226`), while its running binary is the pinned `f0109881`.
2. **No bridge advertises some features its code supports.** None sets `mark_as_unread` or `archive`, but WhatsApp and LinkedIn have `HandleMarkedUnread`, and WhatsApp, Meta and Telegram have `HandleRoomTag` / `HandleMute`. A grid read only from feature events would hide unread and archive even where they work.
3. **Meta leaves out `read_receipts` but has a handler.** The flag is missing for Messenger and Instagram even though `HandleMatrixReadReceipt` exists. Treat it as unknown, not as no.
4. **Life's own reader only sees a few fields.** `RoomFeatures` (`apps/server/src/sources/matrix-content.ts:10-30`) reads reply, reaction, allowed_reactions, delete, delete_max_age, file and formatting. `chatTakesOf` then reduces that to file, mentions, reaction and reply. The tab would need that type widened to edit, edit_max_age / edit_max_count, typing_notifications, read_receipts, max_text_length, location, poll, delete_chat and caption.
5. **Telegram can't be checked live.** It has no logged-in rooms, so its column is from source only.
6. **Typing can't be seen in the database.** It isn't stored there, so the "shows theirs" row comes only from the presence of `simplevent.Typing` in each connector (WhatsApp, LinkedIn, Meta, Telegram; none in LINE).

Telegram's and LINE's local sources are in `/Users/ericedouard/Library/Application Support/Life/bridges/<network>/src`. WhatsApp and LinkedIn were read from v0.2611.0 clones in `/private/tmp/claude-501/-Users-ericedouard--t3-worktrees-life-t3-77bf0194-eeca78f8bbfb6357/13521d38-c70c-4945-9202-d8170e121b7d/scratchpad/wa` and `/private/tmp/claude-501/-Users-ericedouard--t3-worktrees-life-t3-77bf0194-eeca78f8bbfb6357/13521d38-c70c-4945-9202-d8170e121b7d/scratchpad/li` (the WhatsApp tree has no local source). The script that grouped the feature events is `/private/tmp/claude-501/-Users-ericedouard--t3-worktrees-life-t3-77bf0194-eeca78f8bbfb6357/13521d38-c70c-4945-9202-d8170e121b7d/scratchpad/rf.py`.

## group-pictures-typing


# Group pictures and typing indicators: what each source supports and the cheapest way to make the phone near-live

Everything below was checked read-only against live data on 8 Dec 2026. Only counts and schema are reported.

## 1. Group pictures

### How person pictures work today
- Each source has an optional `Descriptor.pictures?: () => Picture[]`, where a `Picture` is `{bytes, handles}` (`apps/server/src/sources/contract.ts:127-130`, `:188-189`).
- `writePersonPictures` runs every hour (`apps/server/src/memory/person-pictures.ts:137`). It resolves handles to people, turns each picture into a 216 px JPEG (`PICTURE_PX`) named by the digest of its bytes, and writes them to `PERSON_PICTURES` with the index `person-pictures.json` (`apps/server/src/memory/party.ts:10-25`).
- The phone fetches them by id through `read_person_pictures`.
- Today's readers:
  - Bridges: `ghostPicturesOf` reads the bridge DB's `ghost.avatar_mxc` and opens the file directly with `mediaOf` (`media_store/local_content/<2>/<2>/<rest>`, `apps/server/src/sources/matrix.ts:68-120`).
  - WhatsApp: `readWhatsappPictures` reads the bridge's ghosts, not the Mac app (`apps/server/src/sources/whatsapp.ts:285`).
  - iMessage: `readSharedPictures` reads the Name and Photo Sharing cache (`apps/server/src/sources/imessage.ts:225`).
  - Wiring is in `apps/server/src/memory/sources.ts:154,174`.

### Where a group image can be read, per source

**Matrix bridges (LINE, Instagram, Messenger, LinkedIn, and WhatsApp through its bridge)**
- Read it from the bridge DB: `portal.avatar_mxc` plus `avatar_set`, using the same `mediaOf` path. No HTTP call is needed.
- The homeserver also has `room_stats_state.avatar`, which is the current `m.room.avatar` (246 of 276 rooms). But a bridge sets an avatar on DM rooms too, so the portal's `room_type` is what tells a group apart.
- Live group portals with an image (every one of these files is present in `media_store`):

| Bridge | Group portals with an image |
|---|---|
| WhatsApp | 6 of 32 |
| LINE | 3 of 3 `group_dm`, 0 of 8 other |
| Instagram | 1 of 1 |
| Messenger | 5 of 78 |
| LinkedIn | no groups |

**WhatsApp Mac app (`ChatStorage.sqlite`)**
- The Mac app has 125 groups, against only 32 bridged group portals, so the Mac app gives better coverage.
- `ZWAPROFILEPICTUREITEM` (`ZJID`, `ZPATH`, `ZPICTUREID`): 59 rows for `@g.us` groups, 10 of them with a path. The files are `Media/Profile/<jid-user>-<ts>.thumb`, JPEGs of 96 to 168 px.
- `ZWAGROUPINFO` has `ZPICTUREID` and `ZPICTUREPATH` columns, but `ZPICTUREPATH` is filled for only 1 of 126 rows, so `ZWAPROFILEPICTUREITEM` is the one to read.
- A few full 640 px `.jpg` files exist beside the thumbs.
- The fallback members are in `ZWAGROUPMEMBER`.

**iMessage (`chat.db`)**
- A group is a chat with `style = 43`. Its `chat.properties` binary plist holds `groupPhotoGuid`, which matches `attachment.guid`, whose `filename` (`~/Library/Messages/Attachments/…GroupPhotoImage…`) gives the file.
- Live: 1 of 29 groups has a photo, the file is present, 570 px.
- The fallback members are in `chat_handle_join`.
- `imessage.ts` does not read `properties` today.

### What Life needs (small)
- One new optional descriptor field next to `pictures`, for example `chatPictures?: () => {chat: string; bytes: Uint8Array}[]`. It gets three readers: bridge `portal` (non-DM), WhatsApp `ZWAPROFILEPICTUREITEM`, and iMessage `groupPhotoGuid`.
- `writePersonPictures` would keep these in the same folder, with the same 216 px JPEG, the same digest id and the same `read_person_pictures` delivery. The index gains `chats: {<source>:<chat>: id}`.
- The stacked-avatars fallback (cap, then "+N") needs no new pictures: it maps the group's members to their existing person pictures.
- Glossary: "person picture" would have to widen, or a "chat picture" line gets added.
- No new outward data: pictures already go only to paired apps.
- Effort: about one PR, roughly 150 lines plus tests.

## 2. Typing indicators

### Receiving: does Life see them? No.
- Synapse keeps typing in memory only. `homeserver.db` has `receipts_linearized` and `receipts_graph` (244 `m.read` rows, persistent) but no typing table.
- Typing reaches clients only through `/sync` (`ephemeral` → `m.typing`) or through a push to an appservice (MSC2409).
- Life only copies the `events` table (`apps/server/src/sources/bridged.ts:253-290`) and has no `/sync` loop, so it never sees typing.
- The bridges already receive ephemeral events: every `registration.yaml` has `receive_ephemeral: true` and `push_ephemeral: true`, and every `config.yaml` has `ephemeral_events: true`.
- **Catch:** the owner's Matrix account is joined to only 18 rooms. He is invited to 255. `/sync` delivers ephemeral events only for joined rooms. Life already joins a room the moment it sends there (`apps/server/src/sources/matrix.ts:489-494`), so joining every portal once makes `/sync` work. Whether a bridge does anything outward on such a join needs checking on one room first.

### Sending
- His typing: `PUT /_matrix/client/v3/rooms/{roomId}/typing/{ownerUserId}` with `{typing, timeout}`, using his existing token (`owner.json`, `readOwnerAccount`).
- Life sends as his own Matrix user, so no double puppet is needed. Double puppeting is unconfigured anyway: the configs still hold the placeholder `example.com`.
- Marking read: `POST /rooms/{id}/receipt/m.read/{eventId}`.
- What each bridge supports, from the `com.beeper.room_features` state on each portal:

| Bridge | Typing | Read receipts |
|---|---|---|
| WhatsApp | yes, 43 of 43 rooms | yes |
| Instagram | yes | no |
| Messenger | yes | no |
| LinkedIn | yes | yes |
| LINE | no | yes |

- Sending typing and read receipts is new outward data. It needs a `SECURITY.md` line and an off switch, in the same PR.

### WhatsApp caveat
- mautrix-whatsapp forwards WhatsApp chat presence as Matrix typing with a 15 s timeout, and recording a voice note becomes "recording media" (`handleWAChatPresence`, `pkg/connector/handlewhatsapp.go`).
- It sends `PresenceUnavailable` on connect, and `send_presence_on_typing` is false in the WhatsApp config.
- The whatsmeow docs say the servers "seem to require you to be online to receive presence". Whether that also applies to typing is not documented, so we may receive no WhatsApp typing while marked unavailable. Check this live on one chat.
- Typing only covers chats the bridge has a portal for.

### iMessage
- `chat.db` has no typing state, and AppleScript has no API for it.
- The only route is BlueBubbles' Private API, which needs System Integrity Protection (SIP) disabled. Not viable. iMessage gets no typing either way.

## 3. Cheapest architecture for near-live updates

1. **Mac side: one `/sync` loop.** Run it in the existing host process, as the owner, with `timeout=30000`. Use a filter for `room.ephemeral` (types `m.typing` and `m.receipt`) plus `room.timeline` limited to ids only.
   - Keep the latest typing per room in memory. Don't store it: it is ephemeral, and the "typing table" yes isn't needed.
   - Touch a signal file per change, in the same way as `MESSAGES_ARRIVED` (`apps/server/src/host/archive.ts:170`).
   - Join each portal once so that ephemeral events arrive.
   - Rejected alternative: an appservice for Life with a non-exclusive namespace over the ghosts. It gets pushed events without the joins, but costs a `homeserver.yaml` change, a homeserver restart, and an HTTP listener.
2. **Phone side: keep the held poll and add one event kind.**
   - For example `chat.changed {chat, source, typing[], readUpTo?, newMessage?}`, delivered through the existing `pollEventsHeld` (`apps/server/src/host/event-poll.ts:253`).
   - That poll already answers the moment a signal file changes (20 ms debounce, `HOLD_REPOLL_MS = 10_000` fallback at `:220`). The 50 s cap (`MAX_POLL_WAIT_MS`, `apps/server/src/host/events.ts:510`) only matters when nothing happens.
   - The phone re-polls right after each answer, so the held poll already behaves like streaming. A separate streaming endpoint (SSE) adds nothing.
3. **Latency you can expect:**
   - Bridged typing and receipts: under a second.
   - New messages: about one archive pass of roughly 5 s, through `MESSAGES_ARRIVED`. Taking message ids straight off the `/sync` timeline would bring that under a second.
   - WhatsApp read from the Mac app stays at archive-pass latency.
   - iMessage: messages at archive latency, no typing.
4. **Effort:** about 1 PR for the `/sync` loop plus the event kind, and about 1 PR for sending typing and receipts with the SECURITY line and the switch. Both PRs touch strict paths (`host/`, the send paths), so both need plan review.

Sources:
- [Matrix typing notifications](https://spec.matrix.org/latest/client-server-api/#typing-notifications)
- [Matrix receipts](https://spec.matrix.org/latest/client-server-api/#receipts)
- [MSC2409 (ephemeral events to appservices)](https://github.com/matrix-org/matrix-spec-proposals/pull/2409)
- [mautrix-whatsapp `handlewhatsapp.go`](https://github.com/mautrix/whatsapp/blob/main/pkg/connector/handlewhatsapp.go)
- [whatsmeow `presence.go`](https://github.com/tulir/whatsmeow/blob/main/presence.go)
- [BlueBubbles Private API](https://docs.bluebubbles.app/private-api/)
- [BlueBubbles Private API installation (SIP)](https://docs.bluebubbles.app/private-api/installation)