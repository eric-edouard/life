# Settings, in pictures [IMPLEMENTING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/investigate-ai-onboarding-ux
Issue: [#4659](https://github.com/eric-edouard/life/issues/4659)
PRs: design and plan [#4697](https://github.com/eric-edouard/life/pull/4697)

## Goal

Settings a person understands at a glance: one simple choice on top, a picture of what it does under it, every detail one level below. The app must look like the HTML design, with iOS's own materials and controls.

**Done when:** every page in `reference/` exists in the app and passes side-by-side visual review in light and dark, on iPhone 18 and Duo; every setting in `parity.md` can be read, changed, reset and found by search; and "quiet until I'm back from my run, unless it's about the wedding" holds a notification during the run and delivers it after.

## The design is the spec

| What | Where |
|---|---|
| Live design, every tap works | [`docs/design/2026-12-22-settings/index.html`](../docs/design/2026-12-22-settings/index.html) |
| 58 screens, light and dark, full height | [`reference/`](../docs/design/2026-12-22-settings/reference) named `<theme>-<page>.webp` |
| Where each setting lives and how it is edited | [`parity.md`](../docs/design/2026-12-22-settings/parity.md) |
| Names and words | [`wording.md`](../docs/design/2026-12-22-settings/wording.md) |

When prose and design differ, the design wins; the decisions below win over both. Values in the design are made up. The page code (`V`, `SH`, `st…` functions) gives exact geometry, words and states: read it, don't guess from pictures.

**Native first.** Copy the composition, not the web widgets:
- **Liquid Glass wherever it earns its place** (the owner, 22 Dec: "throughout the settings", "definitely" the level selectors): selectors, back and close, the "Ask for any change" pill, Undo and floating actions, steppers, primary buttons in sheets, the sheets. Glass means "you can touch this": text and example pictures stay plain, with no borders or shadows, and never glass on glass.
- System navigation with swipe back and zoom from the tapped picture; `.sheet` with detents; `Toggle`, `Stepper`, `DatePicker`, `ColorPicker`, `Menu`; system scroll edges, haptics and keyboard.
- The one selector is one shared view: a glass capsule with a sliding choice. The example under it has no fill, no chevron and no button trait, so it can't be read as tappable.
- Pictures (pendant, phone, laptop, usage bars, flows, lock screen) are SwiftUI `Shape`/`Canvas` with `Palette` colors. No bitmaps, no web view. They animate only when the choice changes, with Reduce Motion respected.
- DM Sans for large titles, SF Pro for the rest, `Metrics` spacing, Dynamic Type up to accessibility sizes (pictures shrink or stack, words never clip), 44 pt targets, one VoiceOver sentence per picture.

## Decisions (the owner, 22 Dec 2026)

1. **The visual version is the base.** Areas: Pendant, Phone, Computer, Interruptions, Automation, AI usage, Privacy.
2. **No setting or choice is lost,** except the eight numbers in 6 and Card alerts. The first screen leads with a problem when there is one ("Never sleep isn't set up"), else "All good".
3. **Automation:** Only when asked, Asks first, Does small tasks, plus **Custom** when the parts match none. Choosing a level never touches anything but its four parts, and offers Undo. **New installs start on Asks first.** Existing installs keep their values.
4. **Developer** is hidden until turned on, and still found by search.
5. **Exceptions and instructions take any words.** No type, date or person pickers. Each shows how Life understood it and whether it applies now.
6. **Eight numbers go,** Life judges or a fixed rule replaces them: `askWithinDays`, `urgentWithinHours`, `cardMaxHoldHours`, `notNowHoldHours`, `ownPromiseWaitHours`, `autoAddDaily`, `wakeSettleSeconds`, `eventWakeGapMinutes`. A changed number of to-dos a day becomes an instruction (PR 6).
7. **Card alerts** becomes an exception in words.
8. **AI usage comes from T3.** No plumbing of Life's own where T3 already reads it. Memory and agents are shown apart. Real dollars and list-price estimates are never added. Unknown stays "Unknown". One account's quota is never shown as another's.
9. **When an AI account runs out,** Life offers the backup, and switches by itself only when the person already chose one in T3 (today's behavior).
10. **Computer:** Unlock and Sleep only. Backup and connection show as state with one fix, not as preferences.
11. **AI usage is horizontal bars,** one per account, filled by what is left. No tanks, no waves (22 Dec 2026). A credit gets a bar only when its full amount is known.

Stays in code, whatever a model judges: a push is never held past its deadline margin, unless his own words say so; spending limits; sensitive subjects never push; nothing is sent or paid without a yes; a flood of to-dos or agent turns is stopped.

## How it is built

### One list, two views
`read_settings` stays the only source, with its keys, rules ("Are you sure?"), defaults and writer. The phone adds one map from key to page. **A key the map doesn't know still shows**, under More of its section's area, with today's generic control: a new setting never needs an app release to be reachable. A Kit test reads `setting-rows.json` and fails when a key resolves to no page. `life://open?screen=settings/<key>` and search open the exact place.

The generic rows (`SettingRow`, `LiveSettingRow`, editors) are kept and restyled for More pages and sheets. `SettingsScreen`'s root, `SettingsSectionPage`, `SettingsSectionParts`, `AIAccountsOverviewRows` and `HowLifeHandles` are deleted once replaced.

### PR 1 · The interruption choice really works (server, strict)
Found in review: `minInterruptImpact` only sorts the inbox today. No gate or push code reads it, so the selector would picture an effect that does not exist. Also, a held card is missing from the inbox.

**One rule: a hold only ever delays the push. The card is in the inbox from the start.** `visibleInInbox` already does this for one urgent case; it becomes true for every hold. Cards sent back to their agent stay hidden, and so does the inline Face ID card for its 20 s (`FACE_ID_INLINE`): neither is made visible nor read again.

**A hold that ended stays pending, and visible, until the gate reads it.** Today it turns into "delivered, silent" 10 minutes later, so a computer asleep at that moment loses the push for good. Read after the deadline, a card still open is delivered silently.

| Asker's `push` | Only what I ask | Urgent only | Life decides (default) |
|---|---|---|---|
| `now` | never | push | push |
| `good_moment` | never | push at the deadline margin | push at a good moment |
| `none` | never | never | never |

**Only what I ask** (the owner's pick, 22 Dec; "Everything" is gone, "Important" is now called "Life decides"). Life never notifies by itself, not for an urgent thing, not at a deadline: it waits quietly in Life, and the page says so. What he asked for still reaches him at every level: his `interrupt` instructions, the follow-up to what he just did, his main session's cards, and the result or news he asked to be told about ("tell me when the plumber replies"). The agent says which of his asks a card answers and code checks that the ask is his; an agent's word alone is never enough. A stored "Everything" becomes "Life decides".

Then, in order of strength:
- Never pushed at any level: a sensitive subject, or a matter marked not useful unless his `interrupt` covers it: his explicit words win.
- His `quiet`: no push while it is in force, not even at the deadline, unless his words say so. The card is in the inbox. The page says "Deadlines still reach you unless an exception says otherwise".
- His `interrupt`: pushes at any level, time-sensitive, as today.
- `batch`: waits for the time he named. A bad moment waits until it ends, 12 h at most, then pushes. The reply-hour hold stays as it is.
- **At the deadline margin a held push goes out, even in a bad moment**, except under Only what I ask. Today it goes out silently.
- **A changed instruction or level reads held cards again**, from the card's own `push` and the instructions in force, never from stored readings. So "goblin" stops a waiting push, "castle" releases it, and switching to Life decides does too. Today a second read ignores instructions, and the write refuses held cards. The card keeps its first visible time, so Ask Life is not told of it twice.
- **A follow-up to what he just did** skips the level and the moment, never `quiet` or a sensitive subject. One asked `none` follows the table.
- **Cards the gate never reads** (his main session's, Life's own) keep today's push: they answer something he asked, and his `quiet` makes them passive.
- A card with no matter follows the same table: the level acts on `push`, never on a guessed impact. No `push` (older cards, Life's own askers) keeps today's default: `now` when due within 12 h, else `none`.
- The level goes into the asker's context, so the model knows what each `push` value will do.

### PR 2 · Server facts the pictures need
- **Automation level:** levels and their four values in `wire/settings/`; the current one, or custom, in `read_settings`. One write, `automationLevel`, sends only the parts that differ and checks every part before writing any. `settings.json` and the ledger can't share a transaction: the ledger line goes first, and a failed second write puts it back or says which part didn't change. Undo restores the raw earlier values, `initiative.requestedSince` included: the normal setter drops it. With no to-do app, `autoAdd` is left out of the match and the write, and the page says "Add a to-do app for this". Setup writes Asks first on a fresh install only.
- **Yesterday's notifications:** his local day's delivered cards: time, title, pushed, silent or held until. The gate also stores the ids of the instructions that decided, from now on; an older line shows no reason. "Held 2 yesterday" is counted from those ids. The page says it lists what Life asked or told him, not every alert.
- **AI usage:** keep T3's usage windows, resets, `needsUsageAccess` and `resetCredits` in the accounts overview, plus OpenRouter credit and month use split by memory and agents. "Use a saved reset" (`provider.consumeResetCredit`) and "Allow usage access" (`server.updateSettings`) go through the existing setup operations, after "Are you sure?", with words for each refusal. `credentialFingerprint` and emails are stripped at the parser. The month-end figure is the month's daily average times its days, shown as "About", from day 5 on.

### PR 3 · Phone: shell, first screen, Interruptions, Automation
Selector, picture kit, page scaffold with the Ask pill, More, Defaults, All settings, the key map and its test. Then Interruptions and Automation with exceptions and instructions. "Ask for any change" is an ordinary `ask_life` with the page as its screen ref: no command list, no parsing on the phone. Links to sections (`connection`, `diagnostics`) keep working, not only links to keys.

### PR 4 · Phone: AI usage and Privacy
### PR 5 · Phone: Pendant, Phone, Computer and the remaining pages
4 and 5 start from PR 3 and run side by side. The old pages go with the last one.

**Updates sheet:** the reference shows only the calm state. Every state of today's `UpdatesPage.swift` stays reachable: progress by step, restarting or not answering, which device goes first, not enough space, back on the previous version, open Life on the computer. The phone's button says what it really does (open TestFlight or the App Store), never "Install". The words in `UpdatesPage.swift`, `HostUpdateRow.swift` and `HostUpdates.swift` belong to the updates thread's PR: reuse them.

### PR 6 · Eight numbers gone, words understood (server, strict)
- **`push` is required on a new agent card.** Older cards and Life's own askers keep PR 1's default.
- **"Until I'm back":** first try one line in the tool's help: to wait for something, wait for it with the wake conditions agents already have (with a fallback time), then ask. Only if the run case still fails does a card get its own condition, always with a fallback time, a check of what already happened, and a name other than `after`.
- **The numbers become constants of their rule** at today's defaults: 3 days ahead, 12 h, the promise wait (life#785 needs it), the settle and the gap. The flood guard on to-dos becomes a constant of 20 a day, the most the setting ever allowed, and the model judges below it. Per-step "ask from this day" by the observer is a prompt-version bump: not here, it needs the owner's yes.
- **Read-back:** an instruction line gets an optional `understood`, written by the model that saves it, covering words that start and stop it. The page shows "Applies now" only for an effect in force and "Ended" past its `until`; otherwise only what Life understood. The `quiet` text says it covers Life's notifications only.
- **Conversion,** coordinated in startup admission: read the raw numbers, back up, append the instruction with a stable id and no model call, commit, then drop the keys and parse strictly. Once the backup and the line are on disk nothing stops the start: a failed commit is logged and the night commits it. Counted in `pendingCount`; a staged restore runs it too. Only the to-dos a day become an instruction, because only there does a model decide: `said` is his recorded words, or the line is marked as converted, never an invented quote. `autoAddDaily: 0` turns `autoAdd` off. The seven others are read by code alone, so an instruction would be a promise nothing keeps: they go back to the constant, with the old value in the backup. New writer in `memory.md`, converter in `rollback-shape.ts`, frozen fixtures, migration gate.

### PR 7 · Yesterday, with another choice
Once PR 1 is live: the gate's own pure rule run again over yesterday's stored cards with the chosen level. No model, writes and sends nothing. A new instruction in words is not replayed. Until then the page shows only what really happened.

### Facts the design shows, and what the app does
| In the design | In the app |
|---|---|
| "Use ChatGPT until Friday", then back | "Use ChatGPT", with Undo: no timed switch-back exists |
| "Not active. Say goblin to start" | Only what Life understood |
| Quotes of what each AI and the developer received | Labelled "Example", unless read from a real record |
| Last use of a connected app | Left out: Life doesn't record it |
| "43 messages waiting" | The number only when a status read has it, else "Messages waiting" |
| Computer battery | From the resource samples; left out when there is none |

**A made-up value never reaches a real screen.** A missing fact is "Unknown" or absent.

## Proof
- **PR 1:** the whole table, each row crossed with sensitive, quiet, interrupt, batch, bad moment, deadline near, no matter and no `push`. A card is in the inbox during every hold. The margin push is a real push, not a silent delivery. Quiet given after a hold stops it; its end releases it. A three-day calendar event hides nothing and still pushes at 12 h. The gate stopped across the end of a hold: the push still goes out. A follow-up under `quiet`. A level change with a card on hold. Inline Face ID still shows once.
- **PR 2:** a level writes only differing parts, or none when one is refused; a failed second write is put back; no to-do app; Undo keeps `requestedSince`; an existing install is untouched by the new default; no email, token or fingerprint in the reads; two accounts of one provider never mix; unknown stays unknown.
- **PR 3 to 5:** the key map test; Kit tests for level, labels and unknown keys; every page captured in light and dark on iPhone 18 and Duo, normal, long, empty, unknown, offline and largest text, beside its reference image; an independent visual reviewer loops until it says it matches, and checks that each fact on screen comes from a read; VoiceOver order on the first screen, Interruptions and one sheet.
- **PR 6:** before and after on made-up cases with the real prompt: run and wedding (arrival before and after the ask), goblin and castle, urgent under quiet, passport against milk, no instruction. Conversion with none, one and all eight changed, `autoAddDaily: 0`, run twice, stopped between each step, and from a backup.
- **Live:** after landing, the owner's phone opens each area on real data, and one real notification is followed end to end.

## Order and risk
1, 2 and 3 start together (3 uses made-up data in previews until 1 and 2 land), then 4 and 5 together, then 6, then 7.
- PR 1 is the risky one: a mistake means a missed or badly timed notification. It lands alone.
- PR 1, 2 and 6 touch strict paths (connector, agent service, prompts, stored shapes): one independent review each.
- Mac and Windows setup pages read the same accounts overview: checked in PR 2, not redesigned.

## Review
Independent plan review, Opus 5.6, on `c921e7a1df`: reshape, seven blockers, all checked in the code and folded in above. A second look at the new parts, on `e76d163da4`: seven more, folded in with the smallest fix each. PR 1, 2 and 6 each get their own strict review on the code.

## Not in this plan
A redesign of Mac or Windows setup; restart or lock actions; an estimated "Life's share" of a plan; showing old instructions in the person's own words when only Life's wording was stored (new ones show theirs from `said`).

## Milestones
- [ ] The interruption choice really works · P1
- [ ] Server facts · P2
- [ ] Phone shell, first screen, Interruptions, Automation · P3
- [ ] Phone AI usage and Privacy · P4
- [ ] Phone devices and remaining pages · P5
- [ ] Eight numbers gone, words understood · P6
- [ ] Yesterday, with another choice · P7
