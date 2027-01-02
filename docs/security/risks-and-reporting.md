# Security: Known risks and reporting a vulnerability

## Known risks

- An agent running as him on a full turn can write any file of Life's, so it could publish a page without his request by
  editing `published.json`, as it could with any other hosting it can reach. The tools' check keeps out strangers' words
  and honest mistakes, not a hostile agent on his Mac.
- New Macs sleep normally. Plugged-in idle prevention uses a process-bound `caffeinate -i` without privileges.
  Only the optional Mac laptop closed-lid choice requests administrator approval through macOS to install `/etc/sudoers.d/life`, which lets his user run exactly `/usr/bin/pmset -a
  disablesleep 1` and `... 0` without a password, nothing else (`sudoersRuleOf`, `host/platform/power-mac.ts`, checked
  by `visudo` before it is installed root-owned 0440). An agent running as him can therefore hold or lift sleep, no more;
  its `bun life settings never-sleep` and the setting's `typed` rule refuse it Life's own doors. A Mac kept awake with
  its lid closed in a bag can get hot: Life lifts its own never sleep hold (never another tool's) at 10% battery or on a thermal warning, and holds it
  again only on power or above 20%; a battery level it can't read counts as low. The guard (the watcher) runs only while
  Life does: "Quit Life" lifts Life's own hold first, while an update's restart keeps it and matches it again at once.
  After Sleep now no tick holds again until his own keyboard or mouse input, so a dark wake stays asleep. Drag-to-Trash leaves the rule and `SleepDisabled`: `bun life settings never-sleep
  revoke` removes both. Windows needs no rule: Life changes only his active plan's lid and sleep values and puts his
  own back when he turns it off or uninstalls Life; a value it can't read holds nothing, so none is ever made up.
- Unlock from phone (`host.unlockFromPhone`, off by default, Mac host only, works from iPhone and Android; the owner's yes of 23 Dec 2026). His phone keeps
  his Mac's password, typed there once, in one device-only secret behind Touch ID, Face ID, or Android biometrics (iPhone Keychain or Android Keystore, never synced to iCloud or a backup), named for the one computer it is paired with: the same item "Run once" on an admin command uses, so
  either one can use what the other kept, and Turn off forgets it for both (removing the phone at the computer leaves it on the phone until Forget, pairing again, or remote erase). For one unlock it goes to the Mac over the Mac link only,
  sealed (HPKE) to a key that `life-unlock`, a short-lived helper inside Life.app under its Accessibility permission, made
  in memory for that try: Life's server passes on bytes it can't open. On a Touch ID Mac, macOS hides the password field
  behind Secure Event Input; when `host.unlockFromPhone` is on, Life.app registers an embedded root `SMAppService.daemon`
  (`com.ericedouard.life.unlock`, running `Contents/MacOS/Life --unlock-daemon`, grouped under Life in Login
  Items and sharing `app.life.mac`'s own TCC identity) that accepts only two fixed actions (`reveal` and `return`, never text or passwords) over `/var/run/life-unlock/unlock.sock`
  from a validly signed `life-unlock` process owned by the active non-root console user, and only while that user's
  console screen is locked. When macOS calls that daemon enabled but it has not run for 30 seconds, Life.app registers it
  again, only while the switch is on, and not a second time until it has run. The helper types the password into the lock screen's own
  field, submits once and exits, within 30 seconds. Nothing on the Mac stores the password, a key or a hash: only the
  switch, one `owner-changes.jsonl` line per try and a log line in fixed words. Only his paired phone app (the `phone`
  claim) over the link (`isOverMacLink`) reaches its two routes: no agent, main session, connected app, tool, command or
  setting unlocks.
  **What remains:** a program that takes over his Mac account can replace Life, or copy its link key, and
  then catch the password the next time he unlocks from his phone. With it, it can use his keychain, act as an
  administrator and open the disk after a restart, until he changes the password. Life can't prevent this. Not turning
  Unlock on does. Agents run in his account, so this includes a hijacked agent.
- See my computer (his "full on, full disk access, full permission" of 22 Dec 2026) lets his iPhone see this Mac's screen
  and use its mouse and keyboard, whole: no app or window is held back, and no Face ID is asked (his choice). Its three routes
  take his phone's app only (the `phone` claim) and only over the Mac link, checked by the socket the link itself
  opened (`isOverMacLink`): the same phone's token through the web address or the tunnel is refused, and so is every
  agent, connected app and the main session. Whoever holds his unlocked, paired iPhone therefore holds this Mac: revoke
  a lost one (`revokePairedApp`), which ends an open view and all server access within a second, not what is already kept on the phone; erase a lost phone too. `life-screen` does it, a child of Life.app under Life.app's Screen
  Recording and Accessibility grants, and runs only while he watches. It ends on his close, 10 s of the phone's silence,
  Stop, another phone, the token's end, a revoked phone or a locked screen, and lets go of every button first. A
  sign with Stop is in the menu bar for exactly as long. Screen, taps and words are never stored, logged or shown to a model: one
  `owner-changes.jsonl` line says when and how long. The small picture in Settings → Computer (his ask of 23 Dec 2026) has the
  same guards and none of the hands: a second run of the helper takes it, at most 640 pixels wide, and leaves; it wakes no
  display and asks for no permission. Locked, or locked while it was taken, it sends nothing. It is no view, so Life's sign
  isn't in the menu bar and no line is written; what macOS itself shows for a screen capture is macOS' own. The iPhone keeps it in memory, only
  for that visit to the page, and drops it when Life leaves the screen. An agent on a full turn already runs as him on this Mac, so Life.app's
  two grants may reach what it starts: it can do whatever those permissions allow, with or without this.
  On Windows (`life-screen.exe` beside `life.exe`, `apps/windows-screen`) no grant exists to ask for: any program of his may
  read the screen and send input, Life's only to his phone, while he watches. Windows draws its own capture border around
  the display for as long, beside Life's icon with Stop. It drops input for an app running as administrator and for its
  own administrator prompt, and Life asks for no way around that. A locked session, or one Windows does not answer for, is neither shown nor touched.
- An agent's card may offer "See my computer" (an option's `showsComputer`): his tap opens that same view on his phone and
  answers nothing. It gives the agent no view, no input and no answer, and the server refuses it as an answer.
- An agent can browse in Life's own headless browser, signed out and with an empty profile, and hand it one-way to the
  owner at checkout or a 3-D Secure bank check (`life browser hand`; his picks of 31 Dec 2026 & 2 Jan 2027). He finishes
  in full-screen checkout on his phone or Mac app (`POST /browser-turn` and `POST /browser-turn/card`), even while his
  computer is locked, on both macOS and Windows. From the hand-over the gateway refuses every agent's use of that browser
  but closing it, for good, and "Remember the screen" never looks at it. JS dialogs (`alert`/`confirm`/`prompt`) are
  surfaced to the owner instead of answered automatically. Life closes the browser and deletes its profile when he
  answers the card (`I paid` / `Didn't pay`), when he closes its last tab, or 30 minutes after the hand-over at most. If
  Life stops first, or the files can't be deleted then, they go at Life's next start. Known limits: an agent on a full
  turn runs as him on this computer, so only its instructions keep it from looking another way; and nothing in code stops
  it from placing an order that asks for no payment. Visible-window checkout (`showsComputer`, See my computer) stays
  available as a fallback if a strict merchant rejects headless checkout.
  The page's pictures and state also stream to the same apps (`GET /browser-turn/stream`, one at a time, in memory
  alone, over the connection its looks use, closed when he leaves the page or the app).
  A card may carry the page's own https address (`checkoutUrl`), sent only when it opens as well with no cookies of
  Life's. On his tap alone his phone or Mac app opens it in his own browser: from there the site sees his own device and
  its network, as with any link he opens, and Life sees nothing of the page. "Open on computer instead" keeps the site to
  the computer's browser.
  When a guest cart depends on guest cookies alone (`inAppCheckout: true`, never alongside `checkoutUrl`), his paired
  phone over the Mac link alone (`POST /browser-turn/handoff`, `phone` claim + `isOverMacLink`, refused to agents, the
  Mac app, paired apps, and the web relay) may read the handed-over page's public https address and sanitized guest
  cookies (at most 150 cookies / 64 KiB, public domains only, control characters and `;` rejected) into a non-persistent,
  zero-JS in-app WebView that allows only public https navigations and keeps the computer browser held and locked out
  from agents until the card closes. Nothing of the URL, cookies, or pixels is logged.
- Setup's computer-screen flow asks one use at a time and turns on only the uses he chooses
  (`screen.remembersWords`, `host.screenOnPhone`); Not now skips that use alone. Only setup and
  his own hands run `life computer-screen ask`, `life computer-screen install-ocr` (on Windows, asking Windows Update / Microsoft to add his
  missing OCR language pack on his tap, owner ruling of 25 Dec 2026) and `life computer-screen forget` (deleting recent
  screen words through `deleteFromMemory` on his tap in Life's computer window, owner ruling of 25 Dec 2026), never an
  agent.
- The words of this computer's screen, only while his `screen.remembersWords` is on (Settings → Computer → Remember the screen;
  off until he turns it on, and until then no helper runs). `life-screen words`, on a Mac a child of Life.app under its Screen
  Recording, takes a picture of the front window in memory, reads its words when it changed and settled with macOS' or Windows' own
  text recognition on this computer, and drops the picture: never on disk, sent or logged. Without Screen Recording, or on a PC with no text recognition for its language, Life's status says so (and Windows setup may offer to add his missing OCR language pack on his tap). **Kept:** the new lines verbatim, with the time, the app and the window's title, in the table
  `screen_words` of `archive/screen.sqlite`, for good, until he deletes them; also in his encrypted backup if he set one (owner ruling of 25 Dec 2026: keep lines verbatim on his own device so IDs, file names and config lines remain searchable).
  A rebuildable derived FTS5 + CJK/Thai gram + local-embedding index (`screen-words-search.sqlite`, `secure_delete = on`, never exported) speeds up keyword and local loopback semantic search across kept screen words via `EMBEDDER_URL` on loopback (nothing leaves the Mac), updated incrementally on capture and deletion without full-archive rebuilds.
  **Leaves the computer** only inside the answer to a search or a read of his own apps or his main session, to the AI he
  chose: no memory unit, episode, memory embedding or background model call is made of them (`scripts/gates/screen-words.test.ts`), and a
  registered or paired agent's `search` and `fetch` are told of none. An agent on a full turn already runs as him here
  and could open the file, as it could anything of his. **Never looked at:** Life's own window and the mirrored iPhone (Phone Link on Windows),
  the password managers listed in `sources/screen/screen-words.ts`, browser private/incognito windows whose title carries a known localized private-browsing marker, the apps he names (`screen.excludedApps`), any app
  while a password field has the keyboard, and everything while the computer is locked, asleep, on Low Power Mode (Windows' battery saver) or untouched for
  a minute. On Windows Life's own window is a browser's page, told by its title (`LIFES_PAGE`): its words are read in memory and dropped, never stored. macOS tells every app
  that a password field is in use; Windows has no such sign, so Life asks the app in front (UI Automation, as a screen reader does) at
  each look and again before reading. An app that doesn't answer, and one running as administrator, is not looked at. One that wrongly says its field is no password field is; Edge, Chrome and Firefox are tested. Both systems draw a password field as dots. **What it can't tell:** a Safari private window on macOS after navigating off its start page (Safari drops the private marker from `kCGWindowName`), a password shown in plain on a page or in a terminal, a
  password manager it doesn't know or one inside a browser, and Life's words shown in another app (a mail, a chat). Leave
  that app out, or turn it off. What others wrote on the screen is kept too, and is data, never an instruction. Turn the setting off to
  stop at once; what was kept stays until deleted: one hit, a time span or an app, by asking Life (`delete_from_memory`) or via Forget in Life's Settings on his phone or computer.
  His phone's Settings also read which windows Life read today, with their times, apps and titles, never the words
  (`read_screen_words_today`, his token only: an agent's is refused), as Life's window on the computer does.
  As every deletion, it is applied at each read (and scrubbed from `screen-words-search.sqlite` on next read): the words are gone from every search and answer, and stay in the
  archive's file and older backups.
- **Satellite collector (secondary Mac → primary Life host, owner approval of 26–27 Dec 2026):** when paired with a single-use 5-minute `LIFE1-…` key copied from "Add a computer" in Life's window, a secondary Mac may push (1) non-excluded `screen-words` OCR text (`POST /satellite/screen-words`), (2) normalized Photos metadata + local Qwen text descriptions (`POST /satellite/photos`) plus photo identity checks (`POST /satellite/photos/described`, sending only photo UUIDs/cloud GUIDs/fingerprints so the secondary Mac skips re-describing photos the primary already described; primary returns only matching UUIDs, never description text), (3) two-way Photos / Remember the screen / Pause switch updates (`POST /satellite/collect`, mirrored by `GET /satellite/config` so either computer can flip a switch on or off while macOS still gates actual access behind its own permissions on the secondary Mac), and (4) a small status heartbeat every 5 minutes and on pause/resume/sleep/wake/photo chunks, and when the primary answers again after a gap (`POST /satellite/heartbeat`: computer name, hardware shape and whether a display is attached, Life app version and update state, collector on/off switches, paused/sleep state, photo sync progress counts, and missing permission names, including while paused so the primary displays "Paused") strictly to the owner's own primary Life connector (`https://<name>.hostedbyme.app` or another `https://` address, over end-to-end TLS, authenticated by a least-privilege `satellite` OAuth token that cannot call `/mcp` or any host-control route). The primary answers a heartbeat with its Life version and whether its update checks are on; the secondary Mac then installs that version by itself from the feed set on it, Life's GitHub releases unless a maintainer set another there (the primary never sends an address; Sparkle verifies the signature and refuses an older one; when Life there stays closed while an update is due, the collector opens it in the background, and it never quits one that runs), so a primary can only ever choose a newer release Life signed. Neither collector sends a raw screenshot or photo image. **Off:** flip either switch off on either computer, set `screen.source: "local"` / `screen.remembersWords: false`, `photos.source: "local"` / disable Photos in `sources`, run `bun life satellite disable` / `pause` / `unpair`, or click Disconnect on either computer (Disconnect/Unpair stops heartbeats completely).
- **A second Mac's files (the owner's ask of 28 Dec 2026):** while its own **Files** switch is on (off by default), the host's full-power agents can run a read-only shell command there (`run_read_only_on_second_mac`) and get what it prints, any file included, a photo's or a password file's too. The helper asks its host for commands (`GET /satellite/commands`, held 10 seconds) and sends each output back (`POST /satellite/commands/:id`), over the same TLS connection and `satellite` token as above: nothing listens on that Mac. What an agent reads then goes to the AI provider its owner chose, like a file on the host. macOS holds the command read-only (`sandboxOf`, `host/watcher/satellite-files.ts`): it reads files, runs programs, asks Spotlight and writes in a temporary folder of its own; no network, no other app, no Keychain service, no clipboard, no signal to another process, none of the helper's environment. Its process group ends with it, after 30 minutes, or when that Mac has under 5 GB free. The host has no route, setting or answer that turns Files on, and its resume does not undo a Pause made on that Mac (`readFilesAccess`, a file only commands run there write). A `reads` turn, a connected app and the connector have no such tool; the turn's power is read at each call. The gateway's queue (`POST /second-mac`) is on loopback behind the local key and in memory only; outputs lie in private temporary folders on the host. **Off:** the Files switch in Life's window on that Mac, `life satellite disable files`, Pause or Disconnect: what runs ends within about a second and nothing more is sent.
- The connector's `save_owner_words_to_memory` appends his verbatim words to the memory. Only the owner's token may call it (an agent's is
  refused), but a page or message a chat client reads could steer it into calling it. The worst case is a wrong fact in
  the memory, undone by a correction.
- The connector's `change_directory_entry` writes his `truth/` (people, projects, areas, goals, what Life may keep) from his words as `said`; `answer_request_for_owner` adds a person or an organization through the same code when he names one no one holds by that name (`addDirectoryEntryByHisWord`). Owner's token only; it adds or replaces one entry, never deletes one but a goal (his yes on removing it), and refuses, changing nothing, a result that fails the checks of `bun life validate`. A steered call could add a wrong entry: it is committed in his data repo with his words, so it can be undone.
- The connector's `apply_owner_instruction` (his yes of 9 Dec 2026: the screen adds, edits and ends his instructions) appends
  one line to `memory/instructions.jsonl` from his words or his tap (`via: "tap"`). Owner's token only. A steered call
  could add a wrong rule: an `out` or `suppress` closes the open matters it covers at once, each reopened by his Undo,
  and the line is replaced, ended or deleted (`delete_from_memory` on its `ins_…`).
- With update checks on, a paired phone reading update status lets the Mac or PC check
  `raw.githubusercontent.com/eric-edouard/life/pilot-ios/pilot-ios.json` at most hourly. GitHub sees
  the host IP and fixed public path. No account, device version, Life content or token is sent.
  Turn off `updateChecks` to stop it. Only a build number and expiry are accepted. The file
  cannot change compatibility, select a package or supply a link. The phone opens TestFlight only on tap.
  For a paired Android phone the computer instead asks `github.com` where the newest release's `Life.apk` is, at most hourly, under
  the same switch: GitHub sees the host IP, that fixed public address and the address of that release or, when it left the Android app unchanged, of earlier ones, and only a version number reaches the phone
  (`apps/server/src/host/status/android-version.ts`). The app itself never contacts GitHub: on his tap, the phone's browser opens
  that address, and GitHub sees what it sees of any download. Android refuses a file signed with another key.
- Paired computer updates (owner's instructions of 20 Dec 2026 and 22 Dec 2026). Only the owner's still-paired phone or Mac app can read
  `GET /host-update` and post capability-gated decisions: Update, Later or Skip bound to a fresh host-issued `offerId`;
  Retry or Skip bound to a fresh host-issued `recoveryOfferId` on a recoverable failure; or an explicit Check request
  (`{ action: "check" }`). No generic client or agent.
  Only versions, protocol range,
  pilot build, platform, approved plain-text notes, closed status phase plus optional progress/stage/reason/data-safety refinements
  (`attemptId`, `stage`, `startedAt`, `stageAt`, `progress`, `reason`, `requiredBytes`, `dataState`, `capabilities`, `lastCheckedAt`),
  deferral and opaque host-issued IDs reach the phone. Commands carry only the action and opaque host-issued ID — never a
  phone-supplied target version, URL, path or installer command. The local updater rechecks eligibility. What a package must prove: on the Mac, its EdDSA signature and the same signing team;
  on Windows, whose packages are unsigned, the feed's SHA-256 over HTTPS, as for an update accepted at the PC.
  With `updateChecks` off or unreadable/unknown (fail closed via the independent permission mirror), a paired phone
  receives the local `Life-Protocol` header alone; offers, remote lookups and all `POST /host-update` actions are refused (`403`).
  Host health and recovery files remain local.
  With update checks on, a main-session or phone check may reopen or retry an eligible update. A failed update is never
  installed again without the owner's tap: on the phone, bound to a fresh host-issued ID, or at the computer.
  The version already installed does retry its own data conversion, with a backup kept: by then no older version can come back.
  On an owner ask, the chosen main-session provider may receive recent actionable issues (20 Dec 2026). Only
  platform, current and offered versions, where to confirm, signed-out provider families and messaging network
  names with reach and partial read status. Windows includes fixed retry or relinking guidance for WhatsApp.
  The local signal contains only the time and failure state. No QR codes, account IDs, error text, update notes, offer IDs or decision capability.
- Settings' writes outside the gate (his yes of 9 Dec 2026), owner's token only: `open_mac_setup_step` opens a Mac step's pane
  on his Mac and changes nothing; `revoke_paired_app`, after his "Are you sure?", ends one paired app's tokens at once
  (`ownerTokens` refuses a token whose client is gone) and its phone's Mac link; `change_design` sets a thread design
  basic. A steered call could open a pane, end an app's pairing (paired again with a new code from the Mac) or change
  a basic (undone). Nothing leaves the Mac; the notification is the Mac's own.
- **Keys and sign-ins are Mac steps only**: no connector argument, Ask Life's words or phone field ever takes one (a model
  provider reads Ask Life's words). A key is entered on the Mac, in setup, where the helper verbs keep it. Exceptions: a
  sign-in card's form (`POST /sign-in`, `POST /sign-in/code`, D1 of 17 Dec 2026; `POST /browser-turn` takes only his hit-tested press or drag; keeps no password, and retains a browser profile folder under `LIFE_STATE_DIR/browser-profiles/` only on explicit `staySignedIn: true` per owner rulings of 30 Dec 2026, managed via owner-app-only `GET /sign-in/sessions` and `POST /sign-in/sessions/revoke`, while each live browser lease still closes after 30 minutes at most), the one-time code that ends a
  sign-in he made on his phone (`POST /computer-sign-in/finish`, above), his backup's key going the other way,
  to his phone (`POST /backup/start`, above), and `POST /vault/1password/connect`
  (his ruling D4 of 18 Dec 2026: the token is pasted in his phone or Mac app, `host/http/vault-connect-route.ts`;
  keeps `{token, vaultId, vaultName}` in `SECRETS.onePassword`, mode 0600, out of exports and backups, under the same Mac-user boundary
  as Life's other state files). And his word of 19 Dec 2026 (Vault 3b): a login he typed on a sign-in card is kept in
  the phone's memory until he taps Save on the toast (or a failure, Start over, 10 minutes, or the toast's 8 s drop it),
  then in his iPhone's Keychain (`SavedLogins`, `kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly` with `.userPresence`), or on Android in Life's own private storage, its password sealed
  by a Keystore key each use of which asks for his fingerprint, face or screen lock (`KeystoreAesGcmKey.savedLogins()`); the site and account name are not;
  the paired Mac app can keep its own protected login. The plaintext login goes to the host through the owner’s `POST /sign-in` on his tap.
  He can also bring logins from another password app (30 Dec 2026): that app sends them on his tap, through iOS's
  Credential Exchange (`LifeLoginImport` makes iOS list Life and answers no AutoFill request) or Android's Credential
  Transfer (its Google Play services part, on the phone), or he picks a file. They are parsed in memory on the phone,
  shown without their passwords, and only the ones he saves are written, to the same store. Payment cards that app sends
  are kept the same way. Passkeys, codes and notes are dropped. Import alone uploads nothing.
- A session in his own app (his token) asks a draft card (`submit_request_for_owner`, as `owner`) and answers it with
  `answer_request_for_owner` once he approved the exact text in its chat, which sends it (his word of 19 Nov 2026). A page or
  message the client reads could steer it into both: the gate is the client's honesty about his yes, policy not
  enforcement, as for any answer his token records; the card stamps the chat and text, and the send is logged.
- Typed cards (his own messages, silent: never pushed, never among his open requests), asked **and answered** (Send, edit), and his
  chat acts (removing a reaction, unsending his message for everyone, read receipts, typing) are taken only from his paired phone or Mac app (`isOwnersApp`),
  never from another app holding his token (claude.ai, ChatGPT), never from the main
  session and never from `bun life memory answer-request-for-owner`. The six-character code shown beside the QR on the computer approves an ordinary app only. New phone OAuth bindings and Mac-link proofs require the separate QR secret; browser and agent pairings grant no phone claim. Existing Mac-link phones retain theirs without re-pairing. Another client on his token can still ask and answer an ordinary card, as today: that card pushes to
  his phone and stays open.
- The phone's notification extension uses the app's Life tokens from the shared Keychain group to read a card
  for its notification (`NotificationService`). A draft sent from a notification, on the phone or the Watch, rests on
  that device being unlocked (`NotificationContent`). Life asks no Face ID before a send (his ruling of 9 Dec 2026).
- Face ID checks (`request_owner_face_id`, `host/owner-requests/face-id-check.ts`): off by default; agents use it only
  when he asked (for example a standing instruction). Its card carries the internal `verifiesOwner` option mark (refused
  on `submit_request_for_owner`, `revises` and hand edits, never `outgoing` so "Life asks no Face ID before a send"
  stays true, and never a notification one-tap). `pickProblemOf` refuses any pick of `verifiesOwner` unless it arrives
  through `answer_request_for_owner` from his paired phone or Mac app (`isOwnersApp`) with `ownerVerified: true` and no words.
  **Trust model:** the server trusts the paired app’s self-report. The Mac app must use the system prompt
  (Touch ID or Mac password) for that card. On the iPhone the app reports that `LAContext.evaluatePolicy(.deviceOwnerAuthentication)` passed; unlike Saved logins, the Keychain does
  not cryptographically enforce this check. On Android it is the same, the app's own word and not a signed proof: that Android's
  `BiometricPrompt` passed with a strong fingerprint or face, or the phone's screen lock, for the very card he tapped
  (`apps/android/app/src/main/kotlin/com/ericedouard/life/cards/OwnerPrompt.kt`). Only `status: "verified"` is proof; words, plain no, Later, expiry,
  withdrawal and Undo never count. Confirmed in place on his phone's typed Ask Life (`face_id` line), it is the same
  answer through the same guard; the line only names the card to the turn's own live stream (code, no model), and
  his phone starts the check only while its entry is on screen and the app active, and answers only that card.
- Asks to unlock his computer (`ask_owner_to_unlock_host`, `host/owner-requests/unlock-host-ask.ts`; his "go ahead,
  build it" and "remote unlock, yes" of 21 Dec 2026): a card whose Unlock runs his phone's own unlock behind Touch ID or Face ID,
  then answers. Refused as `unavailable` off macOS or with Unlock off. It is an ask, never an act.
- A worker's use of a site he signed into (`read_signed_in_site`, `act_on_signed_in_site`, `agent-service/registered-agent-tools/signed-in-site-read.ts`):
  only inside a Life turn on the card's own assignment, open and at full power, while his answer to that card is its
  sign-in. The agent tool server then calls `POST /sign-in/use` on `LOCAL_PORT` (the local key, like the status reads),
  where the gateway, which holds the browser, checks the card again (still his sign-in, not deleted) and closes the
  browser when it isn't. By default (read-only), the worker gets the page's visible words, title, URL and its own site's links (never
  a field's value), opens a page of the card's exact https origin by a GET, or saves one file of it (10 MiB at most,
  one on another address as below) into `LIFE_STATE_DIR/sign-in-files/<card>/` (his user only; never exported;
  deleted when the browser closes and at the gateway's start). Only when the stored card's `signin` need explicitly
  granted `interactive: true` (his ruling of 25 Dec 2026, surfaced on his phone's sign-in card), `act_on_signed_in_site`
  (`access: "write"`) may click, type into visible non-password fields (with a pre-insert focus/origin/non-password check),
  select options, or press Enter/Escape/Tab on that exact https origin; read-only cards refuse `act` at both the tool
  server and the gateway. On every path, the worker never reads a field's value, touches a password input, or gets a
  cookie, the profile or the browser. A same-user process holding the local key could call the route itself, the same
  boundary as the Mac's other local routes; full workers keep their own Mac access (above). A site whose GET changes
  something is the site's, and its pages' own scripts run as they would for him.
- A kept sign-in (`host/site-sign-in/kept-sign-ins.ts`, `host/platform/browser-profiles.ts`; his rulings of 30 Dec 2026):
  when he turned on "Stay signed in on your computer" on a sign-in card, **any worker at full power may read that site
  again, as him, with no card and no notice**, for any of its work, including work a message from someone he knows
  started. It reads with `read_signed_in_site`: one page by a GET or one file a call, on that exact https origin, under the
  guard above. It can't click or type there: that still needs his yes on an `interactive` card. Each call opens Life's
  browser on the kept profile and closes it after. Before it opens and again before anything is returned, the gateway
  checks that the assignment is open at full power, that he declined no sign-in to that site for that task, that his phone
  or Mac app is still paired, and that he has not signed out. A worker that finds no kept sign-in is told which sites and
  accounts are kept. A site's session cookies are dated (400 days) so they outlive the browser; a date the site set is
  never changed. The profile lies in `LIFE_STATE_DIR/browser-profiles/`, a folder only his user opens (0700), left out of
  Life's backups and exports and of Time Machine. Its cookies are not encrypted with the login Keychain, so any program
  running as him could copy them and use the site as him: the same boundary as Life's other keys. Files read go to
  `LIFE_STATE_DIR/sign-in-files/<profile>/`, deleted after 30 minutes, at a sign-out and at the gateway's start. Off: leave
  the switch off; sign out in Settings → Security → Your Vault, or undo the card, which wipes the profile. It doesn't
  end the session at the website. Disconnecting 1Password doesn't sign out a kept sign-in.
- Local messaging sign-in (`POST /network/sign-in`) is served only on `LOCAL_PORT` (`127.0.0.1`), gated by `Host`
  validation, no-`Origin` rejection, and `LIFE_STATE_DIR/local.key`, and only signs in a network that is signed out or
  never linked. App keys stay on `LOCAL_PORT` alone; the other sign-ins (`reconnect_messaging_network`, above)
  are exposed on `/mcp`, gated to his paired phone or Mac app (`isOwnersApp`, never agents or other apps).
- A one-off project's backup carries its working files, not its git history (life#1607), and leaves out any file starting `.env`. A secret kept in another file is in the backup; no scan runs. A vault for project secrets is life#1601.
- The Mac link's public n0 relay forwards paired phone and Mac app traffic when a direct path fails. End-to-end
  encryption keeps content private. The relay sees device IP addresses, connection times and traffic volumes.
  Only proved endpoints reach the connector over that link. Revocation invalidates tokens and closes open links
  and event streams immediately in the issuing process. Other processes recheck links every second and before
  each new stream, and check the stream's pairing before every event and heartbeat.
- Full Disk Access makes Life a high-value target on the Mac.
- A grant he gives through an access card (Photos, Contacts, Calendars, Accessibility, Full Disk Access) is Life.app's, so
  every agent's: macOS can't tell Life's scripts apart (his decision of 28 Nov 2026, mini projects ticket 04). Accessibility
  lets a script drive any app's interface, past the send guard; an agent asks for it only on a card, and he turns it on
  himself in System Settings. Life asks Accessibility and Automation at iMessage setup for iMessage automation (his yes
  of 8 Dec 2026): it drives Messages' own window on this Mac to do what his card or tap asked, never while Messages is
  frontmost (each act is then refused before it starts, so it never lands in a chat he is typing in nor races his
  clipboard, which it restores after). Off: turn off "Let Life react, reply and edit in Messages".
- A phone, WhatsApp number or mail he gives Life for a person is also saved in the Mac's Contacts (his yes of 31 Dec
  2026; `apps/server/src/host/acts/save-in-contacts.ts`), and so in the account Contacts syncs with, iCloud by default.
  It only adds, and never asks for the permission itself. Off: turn off Life under System Settings → Privacy & Security → Contacts.
- Models misread: an observation is a model's reading with a checked quote, not a fact.
- His agents act with his access (above), except on work a stranger's words alone started, which runs read-only. A
  person he said `direct` about ("Start work on new messages immediately") counts as the known person: their own new
  message starts full-power work even while Only what I ask for is on (`isStandingAskOf`). Code reads its sender from the
  stored message or a settled speaker: his word, his directory or his Contacts must say who it is, never Life's guess about
  an unknown number, nor the people or projects a model listed. A message he deleted counts for nothing.
  On work that runs only because of that instruction, a message of anyone he doesn't know (or one Life can't open) starts
  nothing and never steers a full-power turn. The worker's own wait may bring it one: that turn is read-only, whoever the
  matter names, and so is every later turn of the assignment, until one brings his own words to Life or a new message under
  `direct`, and no stranger's beside it (`isLastWordStrangers`). Withdrawing the instruction gives back no power. That full
  turn starts a fresh session, and reads the notes the read-only ones left as data, as it can read the stranger's message
  itself. What no one wrote him is not a stranger's message: a payment, his arrival at a place, a recorded conversation or call he was in. Other work keeps the rule above. Every send
  still waits for his card. Off: "Not directly" on that person, or remove the instruction. What only he can do is prepared on a card, never done for him.

Only a verified phone token may omit `said` to claim a settings, design or setup tap, or supply a confirmation. Other connector clients carry his verbatim words in `said` and cannot manufacture a UI confirmation, and a paired agent app changes no setting; paired-app revocation through the connector requires the phone.

## Reporting a vulnerability

Report it privately through GitHub's "Report a vulnerability" (Security tab), not in a public issue.

Voice storage, tokens, recorder risks and service-specific protections: [Voice security](../../docs/voice/SECURITY.md).


### Approving Mac folder encryption

On the phone, biometric approval releases the computer password over the Mac link only. The administrator runner shares its lock with administrator cards. It checks the password and adds one fixed line to `/etc/fstab` for the new volume UUID that Life checked with macOS. The password goes to sudo through standard input. Life drops it after the attempt and stores no new password. A Mac encrypted from its first launch lacks that line, so macOS can show a password window after a restart, though Life opens the volume by itself. The same approval adds the line for the volume Life already uses, checked again with macOS, and changes nothing else. macOS 27 refuses that line from its own dialog on the Mac, so a window on the Mac cannot approve it. The server checks the selected Mac link path for each request. Only a direct peer address assigned to the host lets a Mac window delete the original. A relay, another computer or an unknown path cannot. No card answer or connector tool approves either action.

After a later boot opens the volume unattended, this computer must verify fresh backups of memory and any recordings. Deletion requires a separate confirmation. Life checks the backups, boot, mounted volume, update and move state, and the original folder’s path and identity again before removal.
