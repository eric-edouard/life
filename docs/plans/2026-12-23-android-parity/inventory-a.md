# Android parity, inventory A: the Life tab, the Inbox, cards, matters, people and Messaging

What the iPhone app does in this area, what Android does today, and how Android would do it.
Read from the code at `ea31a17629` on 23 December 2026. Nothing was built or run: "present" and "partial" are code readings.
Onboarding, pairing, Settings and the computer's screen are in `inventory-b.md`; the Pendant, "Hey Life", notifications, widgets and the watch in `inventory-c.md`.

**255 features: 2 present, 32 partial, 221 missing. None is impossible on Android.**
One of the 2 present is a note that the iPhone has no search in the thread, so there is nothing to build.

How to read the tables:

- iPhone paths leave out their folder: `L/` is `apps/ios/Life/`, `K/` is `apps/ios/Kit/Sources/`, `KT/` is `apps/ios/Kit/Tests/`, `W/` is `apps/ios/LifeWire/Sources/LifeWire/`, `U/` is `apps/ios/LifeUI/`. `.swift` is left out.
- Fixtures are in *italics*, from `fixtures/wire/life/`, without `.json`.
- "Phone token" is the token with the `phone` claim. Life gives it only to a pairing made from the QR code (`apps/server/src/host/http/oauth.ts`). Android already sends that proof (`apps/android/app/src/main/kotlin/com/ericedouard/life/Pairing.kt`), so an Android phone paired by QR has every power below. One paired by typing the code does not.

## Fix first: Android's answers are refused today

Life refuses an answer that acts without the `cardVersion` he saw (`apps/server/src/memory/needs-owner/answer-owner-request.ts:730`).
Android sends only the card's ref and one option (`apps/android/app/src/main/kotlin/com/ericedouard/life/connector/LifeAPI.kt`), and no Android source names `cardVersion`.
So every tap but Later, Send included, should come back as "the card moved". This is one field on the wire and one regression test.
In the same change, stop reading `pending`, "may have gone" and a stopped run as done (A126, A158, A159).

## 1. App shell: tabs, pages, links, toasts

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A001 | Three tabs: Life, Inbox, Messaging, shown only once paired and past setup | `L/Root/RootView`, `L/Root/CompactTabBar`, `K/LifeNavigation/Navigation/AppTab` | – | missing: one screen | NavigationBar (NavigationRail on wide screens) | – |
| A002 | Count on Inbox (what waits on him, less queued answers) and on Messaging (chats with unread) | `L/Root/RootView`, `K/LifeThreadState/Thread/ThreadRequests`, `K/LifeMessaging/Messaging/ChatListStore` | read_life_conversation, read_chat_list; *read_life_conversation, read_chat_list* | present | BadgedBox | – |
| A003 | Each tab keeps its own stack of pages; tapping the chosen tab again closes its pages | `L/Root/OutsideThread`, `K/LifeNavigation/Navigation/TabbedPages` | – | missing | Navigation Compose with saved state per tab | – |
| A004 | Opens on Life after a cold start or 5 minutes away, else on the tab he left | `K/LifeNavigation/Navigation/LaunchTab` | – | missing | SavedStateHandle and a clock | – |
| A005 | Tabs hide on a chat page and while he types | `L/Root/OutsideThread`, `K/LifeNavigation/Navigation/TabbedPages` | – | missing | WindowInsets.ime | – |
| A006 | Back by gesture or button closes the page on top, never the app's work | `L/Root/OutsideThread`, `L/Messaging/ChatPage` | – | missing: sheets only | Predictive back | – |
| A007 | One Ask Life field stays under the thread, Inbox and every card, matter and profile page; a page still loading blocks Send but keeps his words | `L/Field/AskField`, `K/LifeThreadState/Thread/ComposerOwner` | – | partial: thread only | Scaffold bottom bar with a hoisted field state | – |
| A008 | `life://open?ref=` opens a card, matter, person, chat, message, file, appointment or evidence page; `life://open?screen=` opens thread, voices, messaging, settings, pendant or one entry | `K/LifeNavigation/Navigation/LinkAction`, `L/Root/RootView`, `W/Models/LifeRef`, `W/Models/LifeRefPage` | fetch; *ref_kinds* | partial: only `life://pair` | Intent filter on `life://open` | – |
| A009 | A link stamped for another pairing says it is already handled and opens nothing of the new Life | `L/Root/RootView`, `W/Models/LifeLinkRead` | fetch | missing | Same rule in Kotlin | – |
| A010 | Pendant and Settings are reachable from every tab | `L/Root/PhoneControls` | – | partial: recorder and pairing buttons | Top app bar actions | Pages belong to inventories B and C |
| A011 | Toasts: newest first, three at most, updated in place by subject, swiped away, paused while held, tap for a second line, optional action (Undo, Save, Open) | `L/Toasts/Toasts`, `L/Toasts/ToastHost`, `L/Toasts/ToastView`, `K/LifeNavigation/Navigation/ToastStack`, `K/LifeNavigation/Navigation/ToastSwipe` | – | missing | Snackbar host drawn at the top, or a small custom host for stacking | – |
| A012 | "You're offline" or "Your computer isn't answering", with since when; tap says what waits; then "Back online" with how many answers went or were dropped | `L/Root/ConnectionToast`, `K/LifeReadState/LifeConnection`, `L/DesignSystem/OutOfReachNotice` | every read | partial: one error line | ConnectivityManager plus the last read's outcome | – |
| A013 | Everything last read stays readable offline and after a cold start; nothing shows a blank page over kept data | `K/LifeCache/ReadCache`, `K/LifeReadState/ReadState`, `K/LifeReadState/ReadStore` | versioned reads (`ifNot`) | missing: nothing is kept but keys | Room or files in no-backup storage, encrypted by the device | – |
| A014 | A failed first read retries by itself (1, 2, 4, 8, 16, then every 30 s) and shows Try again | `K/LifeReadState/ReadStore`, `L/DesignSystem/PageLoadNotice` | – | partial: 30 s refresh | Coroutine loop with backoff | – |
| A015 | Pairing with another Life empties every screen, and late answers of the old pairing apply nothing | `K/LifeReadState/PairingGeneration` | – | partial: keys cleared | Generation counter | – |
| A016 | Faces and names: a person's picture, a group's stacked faces, initials, or the network's mark | `U/Face`, `U/FacePictures`, `L/DesignSystem/NetworkMark`, `K/LifeReadState/PictureCache`, `K/LifeReadState/PartyBook` | read_people_and_organization_pictures; *read_people_and_organization_pictures* | missing | Coil with a pairing-scoped cache | – |
| A017 | Haptics on send, answer begun, failure, copy, mark, reaction; one switch turns them off | `U/Haptics`, `W/Models/PhoneHaptics` | read_settings; *read_settings* | missing | HapticFeedback | – |
| A018 | Every label has a screen-reader description; layouts stack at the largest text sizes; motion reduces when asked | `U/AccessibleLineLimit`, `U/Motion` | – | partial: unverified | TalkBack semantics, font scale, animator scale | – |
| A019 | Dev only: a component link draws one component from the live design catalog | `L/Blocks/ComponentLinkView`, `L/DesignSystem/Catalog/Catalog`, `W/ComponentLink` | read_design_catalog; *read_design_catalog* | missing | Debug build intent | – |
| A020 | The look (colours, spacing, text) follows the design catalog Life sends, without an app update | `W/Models/DesignCatalog`, `L/Connector/LifeStore` | read_design_catalog, change_design; *read_design_catalog, change_design* | missing: fixed `Brand.kt` | CompositionLocal theme from the catalog | – |

## 2. Life tab: the thread

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A021 | Reads the newest page and shows his words, files over his words, and Life's answers, oldest first | `L/Thread/ThreadView`, `K/LifeThreadState/Thread/ThreadTimeline`, `K/LifeThreadState/Thread/LifeThread` | read_life_conversation; *read_life_conversation, read_life_conversation_answered* | partial: words only, no files | LazyColumn with reverse layout | – |
| A022 | Scrolling up reads older pages, skipping empty 3-day windows (ten at most), with the text he reads staying still | `K/LifeThreadState/Thread/LifeThread`, `L/Thread/ThreadView` | read_life_conversation (`before`, `beforeId`); *read_life_conversation_later* | missing | Manual paging; prepend with stable keys | – |
| A023 | Day dividers (Today, Yesterday, date) in the zone each entry was written in | `L/Thread/ThreadView`, `K/LifeThreadState/Thread/ThreadTimeline` | – | missing | List items | – |
| A024 | A sent question pins to the top while its answer grows; a reading position never jumps; keyboard and late visuals never move it | `K/LifeThreadState/Thread/ThreadScroll`, `L/Thread/ThreadView` | – | missing | LazyListState driven by the ported state machine | – |
| A025 | A button jumps to the bottom once he is more than a screen above it | `L/Root/RootView` | – | missing | Small FAB | – |
| A026 | Drag or tap outside puts the keyboard away | `L/Thread/ThreadView` | – | partial: unverified | imeNestedScroll | – |
| A027 | Empty thread says "Ask Life anything"; first load shows a spinner, failure or unreachable with Try again | `L/Thread/ThreadView` | – | partial: status line | Standard states | – |
| A028 | First-run setup interview asks its question in the thread | `L/Thread/ThreadView`, `W/Onboarding` | read_settings | missing | Same thread UI | Steps in inventory B |
| A029 | Opening the app may bring Life's first message, once per opening, never while he types, scrolls or waits | `K/LifeThreadState/Thread/LifeThread`, `K/LifeThreadState/Thread/Composer` | ask_life (`opened`); *ask_life* | missing | ProcessLifecycleOwner | Server accepts it from a phone token only; Android's QR pairing has one |
| A030 | Starting to write tells Life he is there, so the answer starts sooner; never holds his Send | `K/LifeThreadState/Thread/LifeThread`, `K/LifeThreadState/Thread/Composer` | ask_life (an ask with no words); *ask_life* | missing | Same rule | – |
| A031 | A predicted follow-up shows in the empty field; a leading space takes it | `K/LifeThreadState/Thread/Composer`, `L/Field/AskComposer` | read_life_conversation; *read_life_conversation* | missing | Placeholder with a tap or Tab to accept | – |
| A032 | An answer that arrives by push shows at once, then is confirmed by a read | `K/LifeThreadState/Thread/PushedExchange`, `W/Models/ThreadNotificationCache` | read_life_conversation (`pushId`); *read_life_conversation* | missing | FCM data message, then a read | Push speaks APNs only |
| A033 | "Reading what Life sent…" while a tapped notification loads, then it scrolls to that exchange | `L/Thread/ThreadView`, `K/LifeThreadState/Thread/LifeThread` | read_life_conversation (`pushId`) | missing | Notification PendingIntent | Same |
| A034 | Late replies of an agent stand on their own row, quoting his question; a tap jumps back to it | `L/Thread/ThreadView`, `K/LifeThreadState/Thread/ThreadTimeline` | read_life_conversation; *read_life_conversation_late_reply* | missing | List row and scrollToItem | – |
| A035 | Entries he deleted leave the thread and never come back from a kept copy | `K/LifeThreadState/Thread/LifeThread` | read_life_conversation | partial: next read replaces all | Tombstones in the cache | – |
| A036 | Something he asked by voice shows "From the pendant"; one refused for its voice offers "It was me" | `L/Thread/ThreadTurnQuestion`, `L/Root/RootView` | read_life_conversation, ask_life | missing | Same rows | – |
| A037 | "Hey Life" waiting: live words in the field, Cancel, Send now, and why it ended | `K/LifeThreadState/Thread/HeyLifeAsks`, `L/Field/AskComposer`, `L/Dictation/ProblemLine` | ask_life, read_hey_life_request_end; *read_hey_life_request_end* | missing | Same rows; wake detection in inventory C | – |
| A038 | Work Life handed over shows as rows with its progress and "About N min left"; a tap opens the matter | `L/Thread/ThreadView`, `L/Items/ItemRow` | read_life_conversation; *read_life_conversation_handed* | missing | Row with progress | – |
| A039 | Cards and matters named in an answer show as link rows: open, later, under way, queued, settled | `L/Items/ChatLinkRow`, `W/Cards/CardStanding`, `K/LifeThreadState/Thread/CardRow` | read_life_conversation; *read_life_conversation_closed_outcomes* | partial: full card inline instead | Row | – |

## 3. Asking, steering, stopping

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A040 | Send words; the bubble shows at once and the answer streams under it | `K/LifeThreadState/Thread/LifeThread`, `L/Field/AskField` | ask_life; *ask_life* | present | Flow from SSE | – |
| A041 | A dropped connection repeats the same ask with the same key, so it runs once | `K/LifeThreadState/Thread/LifeThread` | ask_life; *ask_life* | partial: only on his tap | Coroutine retry with a stored UUID | – |
| A042 | Status in plain words: received, queued, thinking, the step under way, words | `L/Thread/AnswerView`, `W/Thread/MainSessionWire` | ask_life; *ask_life* | partial: no blocks or notes | Text | – |
| A043 | Life's public notes stay above as it goes on working; a new step starts a new run of words | `K/LifeThreadState/Thread/LifeThread`, `L/Thread/AnswerView` | ask_life; *ask_blocks* | missing: last words replace | Ordered list of parts | – |
| A044 | A visual being made shows a loading place that turns into it without moving | `K/LifeThreadState/Thread/LifeThread`, `L/Blocks/RichVisualView` | ask_life (its `block_loading` and `block` lines); *ask_blocks* | missing | Animated placeholder | – |
| A045 | Words sent while Life answers steer it; the follow-up shares the answer | `K/LifeThreadState/Thread/LifeThread`, `K/LifeThreadState/Thread/Composer` | ask_life; *ask_life* | missing: Send is off meanwhile | Same call, second coroutine | – |
| A046 | Stop ends the first unstopped ask; it takes Send's place while the field is empty | `K/LifeThreadState/Thread/LifeThread`, `L/Dictation/DictationKeys` | ask_life (`stop`) | missing | Icon button | – |
| A047 | Offline asks wait in order as "Waiting for a connection", survive a restart, go when Life is back, and can be dropped | `K/LifeThreadState/Thread/LifeThread` | ask_life (`wroteAt`) | missing: failure, words out of the field | Persisted queue; WorkManager only to nudge | – |
| A048 | A failed ask says why; a tap asks again | `L/Thread/ThreadTurnQuestion`, `W/Thread/MainSessionWire` | ask_life; *ask_request_parts* | partial: latest one only | Text button | – |
| A049 | An interrupted ask offers Continue, never its words again; one blocked by the AI provider offers neither | `K/LifeThreadState/Thread/LifeThread`, `L/Thread/AnswerActions` | ask_life (`continues`) | missing | Button | – |
| A050 | A failure can offer its fix: AI usage, AI accounts, or sign in on the computer | `L/Thread/AnswerActions`, `W/Thread/MainSessionWire` | open_mac_setup_step; *open_mac_setup_step* | missing | Button | – |
| A051 | Long-press his bubble: Copy, or Edit and ask again | `L/Thread/ThreadTurnQuestion` | – | missing | DropdownMenu, ClipboardManager | – |
| A052 | What is on screen (page, card, answer replied to) goes with the ask as refs, never words | `K/LifeThreadState/Thread/ThreadRequests`, `W/Thread/MainSessionWire` | ask_life (`screen`); *ask_life* | missing | Data class | – |
| A053 | What changed on the phone since his last ask (a permission, a screen) goes with his next words | `K/LifeThreadState/Thread/LifeThread`, `W/Thread/MainSessionWire` | ask_life (`phoneChanges`); *server_enums* | missing | Permission state on resume | Closed key list is written for iPhone permissions; Android needs its own names |

## 4. The field: writing, attachments, dictation, share

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A054 | Placeholder says what the field speaks to: Ask Life, this card, this matter, who it is | `L/Field/AskField`, `L/Root/RootView` | – | missing | Placeholder | – |
| A055 | Grows from one to eight lines | `L/Field/AskComposer` | – | partial: unverified | BasicTextField maxLines | – |
| A056 | Unsent words stay across tabs, pages and restarts of a page | `K/LifeThreadState/Thread/ComposerOwner`, `L/Field/AskField` | – | partial: lost on failure | rememberSaveable plus store | – |
| A057 | Attach a photo from the camera | `L/Root/OutsideThread`, `L/Field/AskAttachment` | POST /files; *files* | done | Android's camera app through `files/AttachKey`, no camera permission | – |
| A058 | Attach several photos | `L/Field/AttachmentPhotos` | POST /files; *files* | done | Android's photo picker, `files/AttachKey` | – |
| A059 | Attach any files | `L/Field/AskAttachment`, `L/Root/OutsideThread` | POST /files; *files* | done | Android's file picker, `files/AttachKey` | – |
| A060 | Attach the current screen (developer setting) | `L/Field/AskAttachment` | POST /files; *files* | done | PixelCopy of the app’s window, `files/AttachKey` | – |
| A061 | Tray shows thumbnail, upload ring, failure with retry, and remove; three upload at once; Send waits for all | `L/Field/AttachmentTray`, `K/LifeTransport/Uploads` | POST /files; *files* | done | `files/AttachmentTray`, `files/FileTray`; on disk until sent, so the app’s end loses none | – |
| A062 | Photos are shrunk to 3072 px and JPEG before upload | `L/Field/AskAttachment` | – | done | `files/FileIntake` | – |
| A063 | Leaving the app mid-upload does not mark it failed | `K/LifeTransport/Uploads` | POST /files | done | `files/FileTray`: it goes again once Life answers | – |
| A064 | His sent files show as tiles and open full page | `L/Field/SentFiles`, `L/Items/FilePage` | GET /files/<id>; *read_life_conversation* | done | Tiles: `files/AttachmentTray`; full page: `files/FilePage` | – |
| A065 | Share text, links, photos or files from another app: they land in the field unsent; a draft being edited keeps its page and the share waits | `L/Field/AskField`, `K/Sharing` | POST /files | partial | `App.share`, `share/SharedInbox`, `files/FileTray`. No draft is edited on Android yet (P04d); notification wording half typed in Settings is lost to a share, as to a link | – |
| A066 | Reply to an answer: a bar names it, and only the next words carry it | `L/Thread/AnswerActions`, `L/Field/AskComposer` | ask_life (`screen`) | missing | Bar over the field | – |
| A067 | Dictate: tap to start and stop, hold to talk, hold and slide up to send | `K/FieldDictation/DictationPress`, `L/Dictation/DictationMic` | – | missing: no microphone permission | pointerInput; RECORD_AUDIO | – |
| A068 | Live words while he speaks, a level meter, the time, and Cancel | `L/Dictation/ListeningLine`, `L/Dictation/DictationStream`, `L/Field/DictationPreview` | POST /dictation/composer (`X-Preview`) | missing | SpeechRecognizer partial results | – |
| A069 | Words land where the caret was, also when the text changed meanwhile | `K/FieldDictation/DictatedText`, `L/Dictation/DictationField` | – | missing | TextFieldState | – |
| A070 | Speech is heard on the phone first, and by the paired computer only when the phone failed, heard nothing or was doubtful | `K/FieldDictation/AppleThenHost`, `K/FieldDictation/PhoneDictationMode` | POST /dictation/transcript | missing | createOnDeviceSpeechRecognizer, then Ogg Opus by MediaCodec | `phone.dictation` values are `apple`, `host`, `remote`: Android needs a neutral name for the phone's own recognizer |
| A071 | A setting picks the phone, the computer, or the remote service; consent is tied to the pairing | `K/FieldDictation/PhoneDictationMode` | change_setting, POST /dictation/composer/remote; *read_settings* | missing | Same logic | Same `apple` value |
| A072 | A dictation cut by a crash or a failure is offered again in the field it was for | `K/FieldDictation/DictationRecoveryStore` | – | missing | File journal in no-backup storage | – |
| A073 | Problems say what is wrong and give the fix (permission, another app has the microphone) | `K/FieldDictation/Dictation+Problem`, `L/Dictation/ProblemLine` | – | missing | AudioFocus, permission intent | – |
| A074 | What he dictates is left out of the Pendant's transcription | `L/Dictation/DictationCapture` | voice server quiet range | missing | Same outbox | Android's generated voice API is trimmed to page upload |
| A075 | Every other text field in the app also dictates | `L/Dictation/DictationField`, `L/Dictation/Field` | POST /dictation/transcript | missing | Shared composable | – |

## 5. Answers and their blocks

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A076 | Markdown: headings, lists, bold, code, tables, quotes, links | `U/MarkdownView`, `K/ContextMarkdown/ContextMarkdown` | – | present (`ui/Markdown`, `ui/MarkdownWords`), in answers and card contexts, with the four list rules of e912f63461 | commonmark-java, a composable per block | – |
| A077 | Select any part of an answer; Copy the whole answer | `U/SelectableText`, `L/Thread/AnswerActions` | – | present; a selection leaves out the list marks, Copy keeps them | SelectionContainer | – |
| A078 | React to an answer from its menu; the same emoji again takes it back | `L/Thread/AnswerActions`, `L/DesignSystem/ReactionMark` | ask_life (`react`) | missing | Popup row | – |
| A079 | Life's reaction to his words shows on his bubble | `L/Thread/ThreadTurnQuestion` | read_life_conversation, ask_life; *ask_life* | missing | Badge on the bubble | – |
| A080 | What Life wrote on his words shows as receipts, three first, then Show more; a row opens the instruction, saved words or record it changed | `L/Thread/WriteReceiptRow`, `L/Thread/SavedWordsSheet`, `W/Thread/MemoryReceipt` | read_life_conversation; *read_life_conversation* | missing | Expandable rows | – |
| A081 | A `life:` link to a card, matter or person opens its page; any other opens in place under the answer | `L/Thread/AnswerView`, `L/Thread/LinkUnfold`, `L/Thread/FetchedLinkBody` | fetch; *ref_kinds* | present | LinkAnnotation, AnimatedVisibility | – |
| A082 | A `chat:` or `msg:` link opens Messaging at that message | `L/Root/RootView`, `W/Messaging/ChatRef` | read_messaging_chat_page (`around`); *read_messaging_chat_page_around* | partial: a `chat:` link opens its chat; not a `msg:` one | Navigation argument | – |
| A083 | A cited recording plays above its words | `L/Playback/RecordingPlayer`, `L/Playback/ConversationPlayer`, `L/Playback/ClipAudio` | GET /turns/clip, /conversations/{id}, /transcripts/{id}/audio | missing | Media3 ExoPlayer | Needs more of the voice API than Android generates today |
| A084 | A web link shows as a card with its site's name, else opens the browser | `L/Items/LinkCard`, `W/Models/LinkHost` | – | missing | Custom Tabs | – |
| A085 | Block, list of cards and matters | `L/Thread/BlockView`, `L/Items/CardList` | ask_life; *ask_blocks* | present | Column | – |
| A086 | Block, faces; a tap opens the profile. Also a made picture (`life:file:file_…`) as a large photo, tap for full screen | `L/Items/PicturesBlock` | ask_life; *ask_blocks* | faces present: each `ref` read, one Life has no page for left out; a made picture missing: not shown | FlowRow | – |
| A089 | Block, phrase: said aloud in its language, or shown full screen to someone with the controls hidden | `L/Blocks/PhraseBlock` | –; *ask_blocks* | present; only a voice that is on the phone speaks. Left with A074: what it says is still in the pendant's transcription | TextToSpeech; full-screen dialog | – |
| A090 | Block, place: opens in the maps apps on the phone | `L/Blocks/PlaceBlock`, `L/Thread/PlaceAnswer` | –; *ask_blocks* | present | `geo:` intent; the system asks which app | Block names Apple and Google Maps on the phone side only |
| A091 | Block, question: tap an answer; it stays tappable while the chat goes on, until answered or settled | `L/Blocks/QuestionBlock` | ask_life (the question's own key); *ask_blocks* | present | Buttons for one question; several questions or picks stand as words he answers by typing | – |
| A092 | Block, which person: a tap picks one, once | `L/Blocks/WhichPersonBlock`, `L/People/PersonCards` | ask_life (`tap`); *ask_blocks* | present | Cards | – |
| A094 | Block, visual: a small sealed web page with no network, only tapped `life:` links leave it, plain words when it fails | `L/Blocks/RichVisualView`, `K/LifeNavigation/Navigation/RichVisualWebKit` | –; *ask_blocks* | missing | Android System WebView, `blockNetworkLoads`, no JS bridge but a message port | Host shell and CSP were written for WebKit; test on Chromium |
| A095 | Block, settings: change a setting from the answer | `L/Settings/SettingsAnswerBlock` | read_settings, change_setting; *read_settings, change_setting* | missing | Same rows | Rows in inventory B |
| A096 | A setting Life changed on his words applies on the phone once | `K/LifeThreadState/Thread/LifeThread` | read_settings; *change_setting* | missing | Same rule | – |
| A097 | A Face ID check during an answer is confirmed in place, with Try again | `L/Thread/InlineFaceIDRow`, `K/LifeThreadState/Thread/InlineFaceID` | ask_life (its `face_id` line), answer_request_for_owner (`ownerVerified`); *ask_life* | missing | BiometricPrompt with device credential | Server takes `ownerVerified` from any phone token |
| A098 | Unknown blocks and fields are skipped, never shown as code or a failed answer | `W/Thread/AnswerBlocks`, `KT/LifeConnectorTests/LifesEnumsTests` | –; *server_enums* | present | Tolerant decoding | – |
| A099 | Private artifact preview: checked digest, sealed page, scripts only for HTML drafts | `L/Items/ArtifactPreviewPage`, `K/LifeNavigation/Navigation/ArtifactPreviewWebKit`, `W/Models/ArtifactPreview` | GET /artifacts/<id>/revisions/<rev>/… | missing | WebView with intercepted requests | Phone token only |
| A100 | Search inside the thread: there is none on the iPhone (Android needs none for parity) | `L/Thread/ThreadView` | – | present: nothing to build | – | – |

## 6. Inbox

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A101 | Three parts: Waiting on you, Questions, and "Done, or still on?" split into Looks done and Still open | `L/Items/InboxTab`, `K/LifeThreadState/Thread/InboxState`, `W/Models/Inbox` | read_life_conversation; *read_life_conversation, read_pending_owner_requests* | missing: cards sit in the thread | LazyColumn with headers | – |
| A102 | A long part folds at five rows with Show N more; what is urgent never folds | `L/Items/CardList` | – | missing | Expandable list | – |
| A103 | Empty Inbox says "Nothing's waiting on you." | `L/Items/InboxTab` | – | missing | Empty state | – |
| A104 | Pull to refresh; finished rows leave but one with Undo or unrated stays | `K/LifeThreadState/Thread/InboxState` | read_life_conversation | missing | PullToRefreshBox | – |
| A105 | A row he just answered stays, ticked and struck, during this visit | `K/LifeThreadState/Thread/InboxState`, `L/Items/ItemRow` | – | missing | Row state | – |
| A106 | Long-press a row: Later (with when it comes back), Copy title | `L/Items/ItemRow` | answer_request_for_owner | missing | DropdownMenu | – |
| A107 | All voices to name fold into one row; two or more guessed people into one "confirm N people" | `L/Items/VoicesRow`, `L/Items/PeopleRow`, `L/Items/CardList` | – | missing | Row | – |
| A108 | Rows about the computer's update, teaching his voice, and what setup still lacks | `L/Items/InboxTab`, `L/Items/Notices` | read_settings, GET /host-update | missing | Row | Content in inventories B and C |

## 7. One card: page and answers

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A109 | Opens full page from a row, link or notification, and follows the card that replaced it | `L/Items/CardFullScreenView`, `K/LifeThreadState/Thread/CardViewResolution`, `K/LifeThreadState/Thread/OpenedCards` | read_pending_owner_requests, fetch; *read_pending_owner_requests* | missing | Destination with a ref argument | – |
| A110 | Loading, "Already handled", not found, out of reach, failed; retries by itself when Life is back | `K/LifeThreadState/Thread/CardViewResolution`, `W/Models/LifeLinkRead` | fetch | missing | State class | – |
| A111 | Header: question, face or network, matter it is on, deadline ("Due today 18:00") | `L/Items/AskHeader`, `L/Items/MatterBreadcrumbLink`, `W/Models/DeadlineWords` | –; *read_pending_owner_requests* | partial: title and lines | Header composable | – |
| A112 | Context in Markdown, quoted messages with where and when, and a visual when Life made one | `L/Items/AskLook`, `U/RequestCard`, `U/CardBlocks`, `W/Models/CardWords` | –; *ask_request_parts* | partial: plain lines | Column | – |
| A113 | Answers as buttons in Life's order; the recommended one filled, with what each does written under it | `L/Items/AnswerPills`, `L/Items/AskActionsSection`, `W/Models/RequestForOwner` | answer_request_for_owner; *read_pending_owner_requests* | partial: labels only | Buttons | – |
| A114 | An answer names the version of the card he saw (`cardVersion`); a card changed since is shown again | `W/AnswerRequest`, `L/Connector/LifeStore+Actions` | answer_request_for_owner; *answer_request_for_owner_done_seen* | missing: never sent, so Life refuses every answer but Later | Field on the call | `answer-owner-request.ts` refuses a missing version |
| A115 | Same tap, same key after a lost connection (three tries, 2 s apart); a fresh key after any result | `W/AnswerTaps`, `K/LifeActions/LifeActions` | answer_request_for_owner (`life/answerKey`) | partial: key kept, no automatic try | Port both | – |
| A116 | The tapped answer spins with Sending… or Confirming…, then a tick, then back or on to the next | `L/Items/AskActionsSection`, `K/LifeActions/ActionRuns` | answer progress; *answer_request_for_owner_sent* | partial: busy flag | Button states | – |
| A117 | No word from the computer for 20 s ends the wait: "No answer from your computer" | `W/ActionState`, `K/LifeActions/ActionBook` | – | missing | withTimeout on silence, not on the call | – |
| A118 | Yes and No share a row; three or more stack or pair by width | `L/Items/AnswerPills` | – | missing | Custom layout | – |
| A119 | Tick several, then Done | `L/Items/AskActionsSection` | answer_request_for_owner; *ask_request_parts* | missing: sends one | Checkboxes | – |
| A120 | Answer in his own words | `L/Field/AskField`, `W/Models/RequestForOwner` | answer_request_for_owner (`note`) | missing | The field | – |
| A121 | Say who it is: suggestions, everyone he knows, or a new name | `L/People/PersonPickList`, `K/LifeThreadState/Thread/ThreadRequests` | read_people_and_organizations, answer_request_for_owner (`person`, `name`); *read_people_and_organizations* | missing: hidden | Searchable list | – |
| A122 | Later: one tap, says when it comes back; a who-is-this card has Skip instead | `W/Cards/DraftBarState`, `L/Items/AskActionsSection` | answer_request_for_owner; *read_life_conversation_later* | partial: only when listed | Button | – |
| A123 | More menu: Drop, "No reply needed", with what each closes | `L/Items/CardMoreMenu`, `W/Models/RequestForOwner` | answer_request_for_owner | missing | Overflow menu | – |
| A124 | Undo an answer, with a line on what it undoes | `L/Items/AskActionsSection`, `L/Connector/LifeStore+Actions` | answer_request_for_owner (`undo`) | missing | Snackbar action and page button | – |
| A125 | Offline, an answer about himself waits with Cancel and "If anything changed by then…"; anything that sends, signs in or acts is off with why | `W/AnswerRoute`, `W/SendTap`, `L/Items/QueuedAnswerView` | – | missing | Persisted queue bound to the pairing | – |
| A126 | What came of it: sent, not sent and why, may have gone, "In your calendar", "Seen" | `W/Cards/AnswerOutcome`, `K/LifeActions/LifeActions` | answer_request_for_owner; *answer_request_for_owner_not_sent, answer_request_for_owner_added, answer_request_for_owner_stopped* | partial: only `not_sent`; "may have gone", "pending" and a stopped run read as done | Port the outcome rules | – |
| A127 | Rate how Life did on a finished card | `L/DesignSystem/RatingRow` | answer_request_for_owner (`rate`); *answer_request_for_owner_rated* | missing | Three buttons | – |
| A128 | People cards go one after another, with a counter and Skip | `L/Items/PeopleRow`, `K/LifeReadState/Items/CardWalk` | – | missing | Pager without swipe | – |
| A129 | Need: account, amount, IBAN and other facts as rows with Copy and a tick | `U/NeedRows`, `U/AmountBox`, `U/CopyButton`, `W/Models/Need` | –; *ask_needs* | missing | Rows, ClipboardManager | – |
| A130 | Need: QR to pay, drawn on white, with amount, payee, and a warning when its amount differs | `U/PayCodeBox`, `U/QRImage`, `W/Models/Payment` | –; *ask_needs* | missing | ZXing core (ML Kit only reads codes) | – |
| A131 | Need: open the bank app that fits the account | `L/Items/AskLook`, `W/Models/Payment` | –; *ask_needs* | missing | Launch intent by package, Play Store fallback | Links are the phone's own: Apple schemes and App Store pages |
| A132 | "I've paid" and Life looks for the payment | `W/Cards/AnswerOutcome` | answer_request_for_owner (the option marked `looks`); *answer_request_for_owner_done_seen* | missing | State line | – |
| A133 | Need: call someone with one tap | `U/CallBox`, `W/Models/Need` | –; *ask_needs* | missing | ACTION_DIAL | – |
| A134 | Need: a calendar event with its reminders; Add to calendar is Life's act | `U/EventBox`, `L/Connector/LifeStore+Actions` | answer_request_for_owner (the option marked `adds`); *answer_request_for_owner_added* | missing | Row | – |
| A135 | Need: a code to copy, or a link, place or app to open | `U/RequestCard`, `L/Items/LinkCard` | –; *read_pending_owner_requests_fix* | missing | Rows, intents | – |
| A136 | Plan card: Life's steps as sentences, his part named | `U/PlanSentence` | –; *ask_request_parts* | missing | Text | – |
| A137 | New matter card: Start hands over its goal | `L/Items/AskLook`, `W/Models/RequestForOwner` | answer_request_for_owner; *answer_request_for_owner_new_matter_started* | partial: button only | Button | – |
| A138 | Fix card: steps on the computer, Check again, Show on my computer | `L/Items/ComputerHandoffStatusView`, `L/Items/ComputerSurfacePreview` | answer_request_for_owner; *answer_request_for_owner_fix_checking, answer_request_for_owner_fix_shown_on_computer* | partial: buttons only | Rows | – |
| A139 | See my computer: opens its screen live, answers nothing | `L/ComputerScreen/ComputerScreenPage`, `L/Items/AskActionsSection` | GET /computer-screen, POST /computer-screen/input | missing | Surface and pointer input | Phone token and Mac link; page in inventory B |
| A140 | Confirm it's you: the phone checks him before the answer goes | `L/Connector/LifeStore+Actions` | answer_request_for_owner (`ownerVerified`) | built (P04a), in `cards/OwnerPrompt` | BiometricPrompt: fingerprint, face or screen lock | – |
| A141 | Unlock my computer from a card | `L/Connector/LifeStore+Settings`, `L/Settings/UnlockKey`, `K/LifeTransport/HostUnlock` | POST /unlock/key, /unlock/challenge, /unlock/grant | missing | Android Keystore P-256 key with per-use biometrics; same DER signature | Named "Unlock from iPhone" across routes, settings and refusals |
| A142 | Sign in to a site: account, password, then a code; the site's own words when refused | `L/Items/SignInForm`, `K/LifeTransport/SiteSignIn`, `L/Connector/LifeStore+SignIn` | POST /sign-in, /sign-in/code | missing | Text fields with Autofill hints; never logged or saved | – |
| A143 | Sign in with a matching 1Password login | `L/Items/SignInForm` | POST /sign-in/matches, /sign-in/1password | missing | Buttons | – |
| A144 | Save the login on this phone, then use it behind a face or finger check | `L/Connector/LifeStore+SignIn`, `K/MacLink/SavedLogins` | – | missing | Keystore-encrypted store with BiometricPrompt | Phone only |
| A145 | Messaging network sign-in card: show the PIN or sign in on this phone | `L/Items/CardFullScreenView`, `L/Settings/NetworkReconnectPage`, `L/Settings/PhoneSignInWebView` | reconnect_messaging_network; *network_sign_in_step, network_sign_in_step_cookies, network_sign_in_step_display* | missing | WebView and CookieManager | – |
| A146 | Appointment Life added: open it, remove it, put it back | `L/Root/OutsideThread+Notified`, `W/Models/Appointment`, `L/Connector/LifeStore+Actions` | read_life_calendar_appointment, remove_or_restore_life_appointment; *read_life_calendar_appointment, remove_or_restore_life_appointment_removed* | missing | CalendarContract view intent | Opens Apple Calendar on iPhone |

## 8. Voices to name

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A147 | List of voices to name, each with Play, Life's guess or the conversation, and when it was heard | `L/Items/VoicesList`, `W/Models/RequestForOwner` | read_life_conversation, GET /transcripts/{id}/audio; *read_pending_owner_requests* | missing | LazyColumn, ExoPlayer | Clip audio comes from the voice server |
| A148 | One voice: words readable without sound, Play lights each word, a tap on a word plays from it, another moment | `L/Items/VoicesFullScreenContent`, `L/Playback/ReadAlong`, `L/Playback/ReadAlongWords` | – | missing | AnnotatedString spans from the player's clock | – |
| A149 | Speed 1, 1.5 or 2, remembered | `L/Playback/SpeedPill` | – | missing | PlaybackParameters | – |
| A150 | Answers: the guess, It's me, someone there, someone else, A stranger, TV or video, Don't ask again | `L/Items/VoicesFullScreenContent` | answer_request_for_owner | missing | Buttons | – |
| A151 | One by one walks every waiting voice, with a counter and Skip; ones that arrive join the end | `K/LifeReadState/Items/CardWalk`, `L/Items/VoicesFullScreenContent` | – | missing | State class | – |
| A152 | A named voice says so with Undo, and stays under "Named just now" | `L/Items/VoicesFullScreenContent`, `L/Items/VoicesList` | answer_request_for_owner (`undo`) | missing | Toast | – |
| A153 | Sound played aloud is kept out of the Pendant's transcription | `L/Playback/PlaybackStore` | voice server quiet range | missing | AudioDeviceCallback for the route; outbox | – |

## 9. Drafts

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A154 | A draft shows exactly what would go: chat, recipient, last messages, each bubble in the network's look, or a mail's fields | `U/DraftView`, `U/DraftBubble`, `L/Items/DraftCard`, `W/Models/DraftDestination` | read_life_conversation; *read_life_conversation_draft* | partial: all but files, which block Send (A167); in Life's own look, not each network's | Composables by network | – |
| A155 | The same draft, with the same buttons, on its card, its matter and its chat | `L/Items/DraftCard`, `L/Items/DraftAnswerBar`, `L/Messaging/ChatPageSends` | read_messaging_chat_page; *read_messaging_chat_page_draft* | missing: one place | One composable | – |
| A156 | Send, once: only what he saw, checked against the card's version and the chat's newest message | `K/LifeMessaging/Messaging/MessagingStore`, `K/LifeActions/LifeActions` | answer_request_for_owner; *answer_request_for_owner_sent* | partial: sends the version he saw, once; the chat's newest message is Life's own check | Port | – |
| A157 | Each bubble turns solid as its network confirms it | `U/DraftView`, `K/LifeMessaging/Messaging/ChatSends` | answer progress; *read_messaging_chat_page_draft_sending_1, read_messaging_chat_page_draft_sending_2* | present: solid once handed over, spoken "Sending" until proved; not animated | Animated state | – |
| A158 | Not sent: why, and Try again; a stopped run sends only the rest | `W/Cards/DraftBarState`, `K/LifeActions/LifeActions` | answer_request_for_owner; *answer_request_for_owner_not_sent, answer_request_for_owner_stopped* | present: why, and Try again; a stopped run says how far it went, and its rest goes from its own card | Port | – |
| A159 | May have gone: never a second Send, only "Check in WhatsApp" | `W/Cards/DraftBarState`, `L/Messaging/NotSentBubble` | answer_request_for_owner | present: no second Send; Check reads Life again, and beside it the chat opens where Life has its web address | Port first | – |
| A160 | Someone wrote since: nothing goes, Life redrafts, Send waits | `K/LifeMessaging/Messaging/ChatSends`, `W/Cards/DraftBarState` | answer_request_for_owner; *read_messaging_chat_page_draft_revising* | partial: a refused send says who wrote and offers Try again, as the iPhone's card does; Send waits where Life marks `wroteSince`, which only a chat's page does (it comes with Messaging) | State line | – |
| A161 | Edit by hand: tap a bubble, the others dim, move between bubbles, Done saves without sending, ✕ restores | `L/Field/AskField`, `W/DraftEdit`, `K/LifeThreadState/Thread/ThreadRequests` | answer_request_for_owner (`edit`); *answer_request_for_owner_edited, read_messaging_chat_page_draft_edited* | missing | The field with an edit bar | – |
| A162 | Editing holds the matter so Life does not redraft under him, and hands it back after | `K/LifeThreadState/Thread/MatterHoldLease` | correct_memory (`matter-holder`); *correct_memory* | missing | Port with its tests | – |
| A163 | Ask for a change in words or by a quick chip (Shorter, Warmer); Stop keeps the old words | `L/DesignSystem/EditChips`, `L/Items/DraftAnswerBar` | answer_request_for_owner (`revise`, `stopRevise`); *answer_request_for_owner_revising, read_messaging_chat_page_draft_quick_edits* | partial: quick changes on the card, Stop and "Not changed"; in his own words through the card's Ask Life field, not a field of the draft's own (A161) | Chips | – |
| A164 | Discard leaves at once with Undo for 5 s; Life hears it after, or when he leaves the app | `K/LifeMessaging/Messaging/DraftTaps`, `L/Connector/LifeStore+Actions` | answer_request_for_owner | present: its page closes and its row says "Draft discarded" at once, Undo in a toast, Life hears it after or as he leaves; refused, it is back with why | Snackbar; flush on stop | – |
| A165 | Later and "No reply needed" on the card and matter | `L/Items/DraftAnswerBar`, `W/Cards/DraftAnswers` | answer_request_for_owner | partial: on the card, Later only with Life's return time; the matter's page is not built | Text buttons | – |
| A166 | A guessed recipient is marked "~" and asked beside the draft | `U/DraftView`, `W/Models/RequestForOwner` | – | partial: marked, and why Send is off; the question itself comes with the name checks (A147-A153) | Text | – |
| A167 | Attached photos, videos and files show and open | `U/DraftView`, `L/Items/FilePage` | GET /files/<card>/<index>?form=thumb; *read_messaging_chat_page_draft* | missing: blocks Send | Coil | – |
| A168 | A draft in another language shows its translation, never sent | `U/DraftView`, `U/MessageTranslation` | – | present | Text | – |
| A169 | A draft Life cannot send is his to copy, bubble by bubble | `U/DraftView`, `U/CopyButton` | – | present | Copy buttons | – |
| A170 | Send off always says why; never queued offline | `L/Items/DraftAnswerBar`, `W/SendTap`, `K/LifeMessaging/Messaging/MessagingStore` | –; *read_chat_list_draft_send* | present: the reason in the row; never queued | Text | – |
| A171 | "You wrote this yourself", or what it replaces | `W/Cards/DraftProvenance`, `U/DraftView` | – | present | Text | – |
| A172 | Words of a new draft sweep in once | `K/LifeMessaging/Messaging/ChatSends`, `U/DraftView` | – | missing | Optional animation | – |

## 10. Matters

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A173 | A matter's page: status, project, due date, goal, overview | `L/Items/MatterFullScreenView`, `W/Models/Matter` | read_matter; *read_matter, read_matter_found* | present | Destination | – |
| A174 | Its cards and its draft are answered there | `L/Items/MatterFullScreenView`, `L/Items/DraftCard` | read_matter, answer_request_for_owner; *read_matter* | present; a card without a draft opens on its own page | Same components | – |
| A175 | Who moves next: "I'm handling it" or "Let Life handle it" | `L/Items/MatterControlBar`, `L/Connector/LifeStore+Actions` | correct_memory (`matter-holder`); *correct_memory* | present | Button | – |
| A176 | Mark matter done, or Drop it, each confirmed first | `L/Items/MatterControlBar`, `L/Root/OutsideThread` | correct_memory; *correct_memory* | present | AlertDialog | – |
| A177 | Briefing as a visual, with Sources and Details | `L/Items/MatterFullScreenView`, `L/Blocks/RichVisualView` | read_matter; *read_matter* | missing | WebView | – |
| A178 | What it waits for and since when | `L/Items/MatterWaitStrip` | read_matter; *read_matter* | present | Row | – |
| A179 | The agent's work: step, branch, result, link | `L/Items/MatterCodingStrip` | read_matter; *read_matter* | present; its program is not named | Row | – |
| A180 | Talk to the matter: his words go to Life about it and show in its conversation | `L/Items/MatterConversationList`, `K/LifeThreadState/Thread/LifeThread` | ask_life (`matter`); *fetch_matter_thread* | present | The field | – |
| A181 | Steps with who does each, ticks and quotes | `L/Items/MatterStepRow` | read_matter; *read_matter* | present | Row | – |
| A182 | Evidence rows open or play their source | `L/Items/MatterEvidenceRow` | fetch; *read_matter* | opens the source in Life’s words; playing waits for A083 | Row | – |
| A183 | Closed matter: what proves it ended | `L/Items/MatterProof` | read_matter; *read_matters_closed* | present | Column | – |
| A184 | How Life handles this matter: his instructions, added or changed here | `L/Settings/HowLifeHandles` | read_instructions, apply_owner_instruction; *read_instructions, apply_owner_instruction* | missing | Editor | – |

## 11. People and agent work

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A185 | A person's page: face, line, their cards, open matters, Life's reading, details | `L/Profile/ProfileView`, `L/Profile/ProfileFullScreenView`, `W/Models/People` | read_people_and_organizations; *read_people_and_organizations_now, read_people_and_organizations_organization* | present | Destination | – |
| A186 | Reach them in each app they use | `L/Profile/ProfileView` | –; *read_people_and_organizations_now* | present; a chat Life’s Messaging holds opens in Life’s words until chats open | View intents, no visibility query: a link nothing opens says so | – |
| A187 | How Life handles this person: his instructions | `L/Settings/HowLifeHandles` | apply_owner_instruction; *apply_owner_instruction* | missing | Editor | – |
| A188 | Someone Life does not know yet shows as the network names them, with Open chat | `L/People/NetworkIdentityRow` | –; *read_pending_owner_requests* | present; the chat opens in its app | Row | – |
| A189 | A pill shows how many agents work now, with their provider's mark and step | `L/AgentWork/AgentWorkPill`, `L/DesignSystem/WorkRing`, `W/Models/AgentWork` | read_agent_work; *read_agent_work* | missing | Chip above the field | – |
| A190 | "Working on": each agent's task, step, time and model; then Just finished for ten minutes; a row opens its matter | `L/AgentWork/AgentWorkPage` | read_agent_work; *read_agent_work* | missing | LazyColumn with item animations | – |

## 12. Messaging: the chat list

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A191 | Chats of every network in Life's order, pinned first, with face, network, name, two lines of preview, time and unread count | `L/Messaging/ChatListScreen`, `L/Messaging/ChatListRow`, `W/Messaging/ChatRowLines` | read_chat_list; *read_chat_list* | present | LazyColumn | – |
| A192 | More chats load as he scrolls | `K/LifeMessaging/Messaging/ChatListStore` | read_chat_list (`before`); *read_chat_list* | present | Manual paging | – |
| A193 | The list is there at launch from the last read | `K/LifeMessaging/Messaging/ChatListStore`, `K/LifeCache/ReadCache` | – | missing | Cache file | – |
| A194 | One row per person or one per app's chat | `L/Messaging/ChatRowsToggle`, `W/Messaging/MessagingRows` | read_chat_list (`merged`), change_setting; *read_chat_list_merged* | present: kept for him by Life | On/off chip, first in the filter row | – |
| A195 | Filter by one or more networks; long-press for only that one | `L/Messaging/PlatformFilterBar` | read_chat_list (`sources`); *read_chat_list* | present | Chip row, long press for only that one | – |
| A196 | Archived chats on their own page, with the count | `L/Messaging/ArchivedChats` | read_chat_list (`archived`); *read_chat_list_archived* | present | Destination | – |
| A197 | Swipe right for Read or Unread; left for Archive, Mute, Pin | `W/Messaging/ChatRowActs`, `L/Messaging/ChatRowCell` | change_local_chat_state; *change_local_chat_state_list* | present: right for Read or Unread, left for Archive; Mute and Pin in the long press | SwipeToDismissBox for the main act, the rest in the long-press menu | – |
| A198 | Long-press: Read, Pin, Mute, Archive, notifications, open in its app | `L/Messaging/ChatRowCell` | change_local_chat_state; *change_local_chat_state_list* | partial: all but "Open in its app" | DropdownMenu | – |
| A199 | Mute for 1 hour, 8 hours, a week, or until he unmutes | `W/ChatMarkTap` | change_local_chat_state; *change_local_chat_state* | present | The menu’s next choices | – |
| A200 | Marks are Life's own, show at once and go back with why if Life refuses | `K/LifeMessaging/Messaging/ChatMarking`, `W/Messaging/ChatMarksWire` | change_local_chat_state; *change_local_chat_state* | present | Optimistic state | – |
| A201 | Read also sends the network's receipt, only where he allowed it; the menu says so | `K/LifeMessaging/Messaging/ChatMarking`, `W/Messaging/ChatRow+Receipts` | act_in_chat; *act_in_chat_done, act_in_chat_skipped* | present | Same rule | – |
| A202 | The row shows who is typing, or his draft | `L/Messaging/ChatListRow`, `K/LifeMessaging/Messaging/ChatListStore` | events poll `chat.changed`; *events_poll_chat_changed* | present | Row state, 15 s expiry | – |
| A203 | Live: a held poll brings new messages, receipts and typing while Messaging is in front; the badge refreshes each minute elsewhere | `K/LifeMessaging/Messaging/MessagingStore` | events/poll; *events_poll_chat_changed, events_poll_chat_changed_reread* | partial: the list, typing and the count; receipts come with a chat's page | Coroutine bound to STARTED, 50 s hold | – |
| A204 | Search chats by name and messages by words, matches in bold, older ones as he scrolls | `L/Messaging/ChatSearchResults`, `L/Messaging/ChatSearchRow`, `K/LifeMessaging/Messaging/ChatSearchStore` | search_chat_messages; *search_chat_messages, search_chat_messages_names* | missing | SearchBar, 150 ms pause | – |
| A205 | A network that cannot send says so with Reconnect or its PIN | `L/Messaging/ChatListScreen`, `L/Messaging/ChatInfoSheet`, `K/LifeMessaging/Messaging/NetworkReconnectStore` | read_integrations, reconnect_messaging_network; *reconnect_messaging_network_step, reconnect_messaging_network_waiting, reconnect_messaging_network_done* | partial: says so, no Reconnect yet | Banner | – |
| A206 | Empty states: connect your chats, nothing archived, none on this network | `L/Messaging/ChatListEmpty` | –; *read_chat_list_no_source* | present | Empty state | – |
| A207 | Out of reach, chats still open and read; marks are off with why | `L/Messaging/ChatListScreen`, `W/Messaging/ChatRowActs` | – | partial: the list and the chats read stay, marks are off with why; no draft changes yet | Disabled menu | – |

## 13. Messaging: a chat

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A208 | Opens at the newest, or around a message from a search or link, which flashes | `L/Messaging/ChatPage`, `K/LifeMessaging/Messaging/ChatPageStore` | read_messaging_chat_page (`around`); *read_messaging_chat_page, read_messaging_chat_page_around* | present | LazyColumn, scrollToItem | – |
| A209 | Older and newer pages load at the edges with nothing moving | `K/LifeMessaging/Messaging/ChatPageStore`, `L/Messaging/ScrollPlace` | read_messaging_chat_page (`before`, `after`); *read_messaging_chat_page_remainder* | present | Stable keys; no pixel stepping needed in Compose | – |
| A210 | A person's chats on several networks read as one, with a mark where it changes network | `L/Messaging/MessageRow`, `K/LifeMessaging/Messaging/ChatPageStore` | read_messaging_chat_page (person); *read_messaging_chat_page_person* | present | List items | – |
| A211 | Bubbles in each network's colours, grouped by sender and 2 minutes; names and faces in groups | `U/MessageBubble`, `W/Messaging/ChatRuns`, `W/Models/ChatColours` | –; *read_messaging_chat_page_kinds* | present | Shapes | – |
| A212 | Day names, "New messages" line, start of the chat, calls and system lines | `L/Messaging/ChatDayHeader`, `L/Messaging/UnreadDivider`, `L/Messaging/CallLine` | –; *read_messaging_chat_page_kinds* | present | stickyHeader | – |
| A213 | Read when its newest message is on screen and the app is in front, at most every 2 s | `K/LifeMessaging/Messaging/ChatPageStore`, `K/LifeMessaging/Messaging/ChatMarking` | change_local_chat_state, act_in_chat; *change_local_chat_state, act_in_chat_done* | present | Visible-items observer | – |
| A214 | Sent, delivered and read ticks | `L/DesignSystem/DeliveryTicks`, `K/LifeMessaging/Messaging/ChatPageStore` | –; *read_messaging_chat_page* | present | Icon | – |
| A215 | "3 new" or "Draft ready" while he reads above | `L/Messaging/NewMessagesPill` | – | partial: "3 new"; no "Draft ready" | FAB | – |
| A216 | Someone typing shows as dots at the foot and in the head | `L/Messaging/TypingDots`, `L/Messaging/ChatPageHead` | events poll `chat.changed`; *events_poll_chat_changed* | present | Animated dots | – |
| A217 | Links in messages open; mentions stand out | `L/Messaging/TextBubble` | – | partial: web links open; no mentions | Linkify to LinkAnnotation | – |
| A218 | A quoted reply jumps to its message | `L/Messaging/ChatMessageParts`, `L/Messaging/ChatPage` | read_messaging_chat_page (`around`); *read_messaging_chat_page_around* | present | scrollToItem | – |
| A219 | Edited opens every version with when it was seen | `L/Messaging/MessageVersions` | read_message_versions; *read_message_versions* | present | ModalBottomSheet | – |
| A220 | A message its sender deleted keeps its words, marked Deleted | `L/Messaging/DeletedLine` | –; *read_messaging_chat_page_kinds* | present | Text style | – |
| A221 | Photos and videos show at their size before loading, open full page, or say why not | `L/Messaging/FileBubble`, `L/Messaging/ChatMedia`, `L/Messaging/MediaFailed`, `K/LifeMessaging/Messaging/ChatTile` | GET /chat-files/<token>?form=thumb; *read_messaging_chat_page_kinds* | missing | Coil; Media3 | – |
| A222 | GIFs loop; stickers in every format (WebP, video, Lottie), else their emoji | `L/Messaging/AnimatedImage`, `L/Messaging/LoopingVideo`, `L/Messaging/StickerView` | GET /chat-files/<token>?form=playable, `lottie`; *read_messaging_chat_page_kinds* | missing | AnimatedImageDrawable, Media3, lottie-compose | The computer converts for what iOS plays; check each form plays on Android |
| A223 | Voice notes: play, waveform, speed, words that light as heard, tap a word | `L/Messaging/VoiceNoteBubble`, `L/Playback/PlaybackStore` | read_voice_note_transcript, GET /chat-files/<token>?form=playable; *read_voice_note_transcript* | missing | ExoPlayer from memory | – |
| A224 | Documents open; one not on the computer says so, with its app | `L/Messaging/FileBubble`, `L/Messaging/CouldntShow` | GET /chat-files/<token>?form=full; *read_messaging_chat_page_kinds* | missing | FileProvider and view intent; PdfRenderer for PDFs | – |
| A225 | Long-press a message: reactions above it, its acts under it | `L/Messaging/MessageFocus`, `L/Messaging/MessageRow`, `W/Messaging/MessageActs` | – | missing | Popup or bottom sheet | – |
| A226 | React with a quick emoji or any emoji; take it back; tap a reaction to see who | `L/Messaging/ReactionBar`, `L/Messaging/ReactionPills`, `W/Messaging/QuickReactions` | submit_request_for_owner (`typed`), act_in_chat (unreact); *submit_request_for_owner_typed, act_in_chat_done* | missing | androidx emoji2 EmojiPicker | Phone token only |
| A227 | Reply from the menu or by swiping the message | `L/Messaging/SwipeToReply`, `L/Messaging/ChatMessageParts` | submit_request_for_owner (`typed`); *submit_request_for_owner_typed* | missing | AnchoredDraggable | – |
| A228 | Edit his own message inside the network's window | `W/Messaging/MessageActs`, `K/LifeMessaging/Messaging/ChatSends` | submit_request_for_owner (`replacesMessage`); *submit_request_for_owner_typed* | missing | The field with an edit bar | – |
| A229 | Unsend for everyone, after a confirmation that names the time limit | `L/Messaging/MessageRow`, `K/LifeMessaging/Messaging/ChatPageStore` | act_in_chat (`confirmed`); *act_in_chat_done, act_in_chat_refused, act_in_chat_unsure* | missing | AlertDialog | – |
| A230 | Forward: pick a chat, see its last message and exactly what goes, then Send | `L/Messaging/ForwardSheet`, `L/Messaging/ForwardPreview`, `W/Messaging/ChatSendWire` | submit_request_for_owner (`forwards`); *submit_request_for_owner_typed* | missing | ModalBottomSheet; digest byte for byte as JavaScript writes it | – |
| A231 | Copy words, copy photos | `L/Messaging/MessageRow` | GET /chat-files/<token>?form=full | missing | ClipData with a content URI | – |
| A232 | Hide in Life and Show again; hidden messages can be shown on the page | `L/Messaging/MessageRow`, `L/Messaging/ChatInfoSheet` | change_local_chat_state; *change_local_chat_state* | present | Menu, switch | – |
| A233 | Translate a message or a voice note on the phone | `U/MessageTranslation`, `W/Messaging/ChatLanguage` | –; *language-rule* | missing | ML Kit Translation and Language ID, on the device | Google downloads the language models: a new line in SECURITY.md |
| A234 | Open the same chat in its own app | `L/Messaging/ChatOpenLink`, `L/Messaging/ChatPageBar`, `W/Messaging/ChatOpen` | –; *read_messaging_chat_page_https_open* | missing | View intent with setPackage, `queries` in the manifest | Server builds the links for iPhone schemes; iMessage has no Android app |
| A235 | Chat info: people, how drafts notify for the chat and the person, Pin, Mute, Archive, Unread | `L/Messaging/ChatInfoSheet`, `L/Messaging/ChatInfoContent` | change_local_chat_state; *change_local_chat_state* | partial: no "How Life handles" yet | ModalBottomSheet | – |
| A236 | Out of reach with nothing read: the last message known and "This chat opens when your computer answers" | `L/Messaging/ChatPage` | – | present | State | – |
| A237 | Six newest chats are read ahead, without marking them read | `K/LifeMessaging/Messaging/MessagingStore` | read_messaging_chat_page | missing | Low-priority coroutine | – |

## 14. Messaging: writing and sending

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A238 | Each chat keeps its own words, files, reply and edit | `K/LifeMessaging/Messaging/ComposerStore`, `L/Messaging/ChatComposer` | – | missing | Map of field states | – |
| A239 | Send goes through a card of his own words, seen up to the newest message shown, answered at once | `K/LifeMessaging/Messaging/MessagingStore`, `W/Messaging/ChatSendWire` | submit_request_for_owner (`typed`), answer_request_for_owner; *submit_request_for_owner_typed, answer_request_for_owner_sent* | missing | Port | Phone token only; a typed pairing code never gives one |
| A240 | A second Send waits behind the first, dimmed; any stop gives the waiting ones back to the field | `K/LifeMessaging/Messaging/ChatSends`, `L/Messaging/GivenBackRows` | – | missing | Port | – |
| A241 | His bubble stands in until the network's message lands, then leaves without a jump | `K/LifeMessaging/Messaging/ChatSends`, `L/Messaging/ChatPageSends` | read_messaging_chat_page; *read_messaging_chat_page_draft_sent* | missing | Match by message ids | – |
| A242 | "X wrote since": nothing went, the words come back, Send asks again | `K/LifeMessaging/Messaging/ChatSends` | answer_request_for_owner; *answer_request_for_owner_not_sent* | missing | Banner | – |
| A243 | Nothing is ever queued offline in Messaging | `K/LifeMessaging/Messaging/ChatSends`, `L/Messaging/MessagingOutOfReach` | – | missing | Port the refusal | – |
| A244 | Attach photos, camera or files to a chat message | `L/Messaging/ChatComposer`, `L/Connector/LifeStore+Asks` | POST /files (`chat`); *files* | missing | Same pickers | – |
| A245 | Dictate into a chat | `L/Messaging/ChatComposer`, `L/Dictation/Dictating` | POST /dictation/composer | missing | Same dictation | – |
| A246 | On a merged chat, pick the network the message goes on | `L/Field/ComposerNetwork`, `K/LifeMessaging/Messaging/ChatComposerChoices` | –; *read_messaging_chat_page_person* | missing | DropdownMenu | – |
| A247 | The sparkle asks Life to draft a reply; its bubble shows the step, Stop ends it | `L/Messaging/DraftReply`, `L/Dictation/SparkleKey`, `K/LifeMessaging/Messaging/DraftReplyAsk` | ask_life; *read_messaging_chat_page_draft* | missing | Icon button | – |
| A248 | Write in his language, send in theirs: each bubble shown, editable, with what it says back; a switch turns it off | `L/Messaging/TranslationRow`, `L/Messaging/ChatComposer`, `W/ComposerBubble` | submit_request_for_owner (`translation`); *language-rule* | missing | ML Kit Translation | Same privacy line as reading |
| A249 | Better wording, from his AI provider | `L/Messaging/ChatComposer`, `K/LifeMessaging/Messaging/MessagingStore` | adapt_message_to_chat_language; *adapt_message_to_chat_language* | missing | Chip | – |
| A250 | His typing shows in the chat only where he allowed it | `W/Messaging/ComposerTyping`, `K/LifeMessaging/Messaging/MessagingStore` | act_in_chat (typing); *act_in_chat_done, act_in_chat_skipped* | missing | Debounced effect | – |
| A251 | Pairing too weak to send says "Pair again to send from Messaging" | `L/Messaging/ChatComposer`, `K/LifeMessaging/Messaging/MessagingStore` | – | missing | Banner | Shown when the token has no phone claim |
| A252 | A draft-ready notification opens its chat with the draft at the foot, or the card | `L/Messaging/DraftLandingPage`, `K/LifeMessaging/Navigation/DraftLanding` | read_pending_owner_requests (`pushId`); *read_messaging_chat_page_draft* | missing | Notification PendingIntent | Push speaks APNs only |

## 15. Files

| Id | Feature | iPhone source | Calls; fixtures | Android today | On Android | Assumes an iPhone |
| --- | --- | --- | --- | --- | --- | --- |
| A253 | Photo, full page: thumbnail at once, pinch and double-tap zoom | `L/Items/FilePage` | GET /files/<id>, /files/<card>/<index>, /chat-files/<token>; *files* | partial | `files/FilePage`, his asks’ photos. A card’s and a chat’s come with their tiles | – |
| A254 | Any other file opens in the system's viewer; "Life couldn't open this file." when it cannot | `L/Items/FilePage` | same; *files* | partial | `files/FilePage`: ACTION_VIEW through FileProvider, his asks’ files. A card’s and a chat’s come with their tiles | – |
| A255 | A chat's or card's file leaves the phone when its page closes; files of a deleted ask leave too | `K/LifeNavigation/Navigation/PageTempFiles`, `L/Connector/LifeStore+Asks` | – | partial | Files of a deleted ask leave (`FileTray.keepSent`); the copy another app read goes with its page, its leave taken back. A card’s and a chat’s come with their tiles | – |

## Only the iPhone can do it

Nothing in this area. What looks Apple-only has an Android form:

| On the iPhone | On Android | What it needs |
| --- | --- | --- |
| Face ID, unlock key in the Secure Enclave | BiometricPrompt, Android Keystore P-256 key | New words on the server; same signature |
| Speech and translation on the device | On-device SpeechRecognizer, ML Kit | ML Kit downloads models from Google: his yes and a line in `SECURITY.md` |
| Push through Apple | Firebase Cloud Messaging | A sender in `apps/push-relay` and the voice server, his yes, a line in `SECURITY.md` |
| Quick Look | PdfRenderer, Media3, or another app through FileProvider | Nothing |
| Open an iMessage chat in its app | No iMessage app exists on Android; Life's own chat page still reads and sends it through the Mac | Leave the button out for iMessage |
| Two panes on iPhone Duo | Window size classes on a foldable | Layout only, not a feature |

## Where the server assumes an iPhone

- **Words he would read.** "Unlock from iPhone" (`apps/server/src/host/owner-requests/unlock-host-ask.ts`, `apps/server/src/host/http/unlock-routes.ts`), "Notified your iPhone" (`apps/server/src/host/status/activity-words.ts`), the spoken-ask answers (`apps/server/src/agent-service/main-session/spoken-and-told-ask-intake.ts`). Say "your phone", or name the phone that paired.
- **Words the model reads.** The tool help in `apps/server/src/host/http/tools/owner-request-tools.ts` speaks of the iPhone for the unlock ask alone. The Siri line in the main session's prompt needs its Assistant or widget twin (area C).
- **`phone.dictation` = `apple`.** The stored value names one maker. Rename it to the phone's own recognizer, with its migration, before Android writes it.
- **`phoneChanges`.** The closed list of permissions is the iPhone's.
- **Chat `open` links** use the schemes iOS apps answer. Android needs https links or a package name.
- **Push and the web-address proof** speak APNs and App Attest (areas B and C).
- **Playable media.** The Mac converts chat audio and video to what iOS plays. Each form needs one check on Android.
- `ownerVerified` needs no change: Life takes it from any phone token.

## Logic to port exactly

Port each with its Swift suite as the spec. Test files are in `apps/ios/Kit/Tests/LifeConnectorTests/` unless named otherwise. Counts are `@Test` functions.

### Answers and sends (port first, with nothing left out)

- **Files:** `K/LifeActions/LifeActions`, `K/LifeActions/ActionRuns`, `K/LifeActions/ActionBook`, `W/AnswerRequest`, `W/AnswerRoute`, `W/AnswerTaps`, `W/SendTap`, `W/ActionState`, `W/Cards/AnswerOutcome`, `W/Cards/DraftBarState`.
- **Suites:** `LifeActionsTests` (23), `AskAnswerTests` (15), `DraftCardTests` (14), `ActionRunsTests` (7), `ActionStateTests` (7), `AnswerRouteTests` (3), `AnswerTapsTests` (3), `DraftReadySendTests` (3), `ActionBookTests` (2), `SendTapTests` (2).
- The key is made at the tap. It is reused only when the same request's last try failed on the connection.
- Three tries, 2 s apart, only when Life was unreachable or the stream dropped. A time-out, "may have gone", "pending" or a state the app does not know is never tried again.
- 20 s of silence from the computer ends the attempt, and what arrives later is dropped.
- One answer runs per card.
- A stopped run with a remainder offers Try again for the rest. With none, it may have gone: he can only check the app.
- What sends, signs in, checks him, adds to the calendar or uses the computer is never queued. Nor are edits, changes and undo. A card this phone has not read queues only Later.
- An answer, edit or change names the card's version.

### Chat sends

- **Files:** `K/LifeMessaging/Messaging/ChatSends`, `K/LifeMessaging/Messaging/ComposerStore`, `K/LifeMessaging/Messaging/DraftTaps`, `K/LifeMessaging/Messaging/MessagingStore`, `W/Messaging/ChatSendWire`, `K/LifeMessaging/Navigation/DraftLanding`.
- **Suites:** `ChatSendsTests` (36), `BubbleCardsTests` (18), `DraftTapsTests` (12), `ChatWireTests` (11), `ComposerStoreTests` (8), `DraftLandingTests` (8), `AgentReplyDraftTests` (6).
- One send goes at a time per chat. Later ones wait, and go back to the field when one stops.
- Submit the typed card, then answer `send` with the version that came back.
- `seenUpTo` and `sameSecond` name the newest messages he saw. Someone writing since stops the send.
- Six bubbles at most. A typed card lapses after an hour. Nothing queues offline.
- The forward digest is SHA-256 over JSON written byte for byte as JavaScript writes it.
- Discard waits 5 s for Undo, and goes at once when the app leaves the screen.

### The thread and the queue

- **Files:** `K/LifeThreadState/Thread/` (`LifeThread`, `ThreadRequests`, `ThreadTimeline`, `ThreadScroll`, `Composer`, `ComposerOwner`, `InboxState`, `CardViewResolution`, `OpenedCards`, `PushedCards`, `PushedExchange`, `InlineFaceID`, `MatterHoldLease`, `HeyLifeAsks`, `MainSessionLine`).
- **Suites:** `LifeThreadTests` (47), `ThreadRequestsTests` (37), `ThreadAdoptTests` (15), `PureChatAndInboxTests` (14), `LifeThreadHandoffTests`, `LifeThreadRoutingTests`, `ComposerAndAskScreenTests`, `InlineFaceIDTests` (4), `MemoryReceiptTests` (4), `ThreadScrollTests` (2), `AskViewResolutionTests` (2), .
- The queue flushes in order and is bound to the pairing and the Life it was written for. Expired or outdated answers leave with a word on why.
- A dropped stream repeats the same ask with the same key, with waits that double to 30 s.
- A steer shares the answer it steers. Stop ends the first ask not yet stopped.
- Live, pushed and read copies of one exchange merge by entry id into one row.

### Chats, reads and the rest

| Logic | Files | Suites |
| --- | --- | --- |
| Chat page: paging, read marks every 2 s at most, 2-minute groups, typing for 15 s, four thumbnails at once | `K/LifeMessaging/Messaging/ChatPageStore` | `ChatPageStoreTests` (45), `ChatRunsTests`, `ChatPageLinesTests`, `ChatTileTests` |
| Chat list, marks, held poll (50 s, then 5 s after a failure), badge each 60 s | `K/LifeMessaging/Messaging/ChatListStore`, `K/LifeMessaging/Messaging/ChatMarking` | `ChatListStoreTests` (32), `ChatMarkingTests` (24), `ChatRowLinesTests` (6), `LatestReadTests` |
| Message acts, reactions, search, translation rule, network sign-in | `W/Messaging/MessageActs`, `K/LifeMessaging/Messaging/ChatSearchStore`, `W/Messaging/ChatLanguage`, `K/LifeMessaging/Messaging/NetworkReconnectStore` | `MessageActsTests` (16), `ChatStripTests` (13), `NetworkReconnectTests` (8), `ChatSearchStoreTests` (6), `TranslationRuleTests`, `ChatLanguageTests`, `QuickReactionsTests`, `ChatOpenTests` |
| Versioned reads, retry waits, cache, faces, pairing fence | `K/LifeReadState`, `K/LifeCache` | `ReadStateTests` (19), `ReadCacheTests` (10), `PictureCacheTests` (6), `PartyBookTests` |
| Connector, event stream, uploads, sign-in, saved logins | `K/LifeTransport`, `K/MacLink` | `MCPClientTests` (27), `SavedLoginsTests` (12), `UploadsTests` (10), `SignInChoicesTests` (6), `SSETests` |
| Tabs, toasts, launch tab, links, page files, sealed web pages | `K/LifeNavigation/Navigation` | `RichVisualWebKitTests` (14), `TabbedPagesTests` (8), `ToastStackTests` (8), `ArtifactPreviewWebKitTests` (4), `LaunchTabTests`, `LinkActionTests`, `PageTempFilesTests` |
| Dictation: press, take, phone then computer, recovery | `K/FieldDictation` | `KT/FieldDictationTests`: `DictationTests` (20), `AppleThenHostTests` (12), `DictationPressTests` (7), `DictationRecoveryAndModesTests` (6) |
| Markdown | `K/ContextMarkdown` | `KT/ContextMarkdownTests` (15) |
| Card needs, payment codes, card words, enums | `W/Models/Need`, `W/Models/Payment`, `W/Models/CardWords` | `NeedTests` (20), `PaymentTests` (11), `FixCardRulesTests` (7), `CardWordsTests` (6), `AgentWorkTests` (4), `LifesEnumsTests`, `RefKindsTests` |
| Wire models against every fixture | `W/` | `apps/ios/LifeWire/Tests/LifeWireTests`: `CanonicalWireTests` (7), `BridgeSignInTests` (7) |

The end-to-end scenarios in `apps/ios/LifeE2E/scenarios/` describe whole flows and can drive the Android app too.

## Build order

1. **Answers that work:** send `cardVersion`, read every outcome honestly.
2. **The base:** reach the computer through the Mac link, versioned reads kept on the phone, connection state, pairing fence. Wire models for every fixture above.
3. **The shell:** three tabs, stacks, links, toasts, the look from the design catalog, Markdown.
4. **The whole thread:** older pages, streaming with notes, steering, Stop, the offline queue, scroll rules, native blocks.
5. **Cards, Inbox and drafts** on the ported answer machine, with BiometricPrompt.
6. **The field:** files, camera, share, dictation.
7. **Messaging, reading:** list, chat page, media, search, marks.
8. **Messaging, writing:** sends, reactions, edit, unsend, forward, draft replies, translation.
9. **Matters, people, agent work, voices, playback.**
10. **Sealed web pages** (visuals, artifacts), site sign-in, saved logins, unlock.

Steps 6, 7 and 9 can run side by side once step 5 has landed.

## Riskiest items

1. **Double sends.** Android already treats "may have gone" as sent. The answer and chat-send machines must come over with all their suites before any Messaging send exists.
2. **The Mac link.** Android reaches Life by HTTPS address only today and refuses a computer that needs the Mac link. The unlock, the computer's screen and people without a web address depend on it. The parent plan names the library that would carry it.
3. **Size of the state machines.** `LifeThread`, `ThreadRequests`, `ChatSends` and `ChatPageStore` carry 165 tests between them. A rewrite from the screens alone would lose rules nobody remembers.
4. **Sealed web pages.** Visuals and artifacts rest on WebKit's isolation. On Chromium, no network, no bridge and trusted-tap links must be proved again.
5. **New third parties.** Push needs Google's service; translation needs Google's models. Each needs his yes and its line in `SECURITY.md` first.
6. **Scroll.** A thread that grows while he reads, and a chat that pages both ways, took the iPhone many fixes. Prove both on a device early.
7. **Pairing by typed code** gives no phone token, so Messaging sends, reactions and sign-in are refused. Android must steer to the QR code and say why.
