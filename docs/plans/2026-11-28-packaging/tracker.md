# Packaging tracker

Updated at every move. Plan: [README.md](README.md). Spec: [spec.md](spec.md).
Status: ⏳ waiting · 🔄 in progress · 👀 in review · ✅ merged.

| Bundle | Issue | PR | Needs | Runs beside | Status |
|---|---|---|---|---|---|
| D. Distribution and bundling | #1572 | #1594 | – | R, A1 | ✅ |
| R. Reach and push (re-cut on iroh) | #1573 | #1641 (other session), #1649, #1646 | #1604 | A1 | ✅ |
| A1. The integration read | #1574 | #1613 | – | R | ✅ |
| A2. Core with nothing of the owner's | #1575 | #1633, #1639 | A1; R for voice files | G, T, M, I | ✅ |
| G. Connect Google | #1576 | #1640 | A1 | A2, T, M, I | ✅ |
| H. History imports | #1583 | #1644 | A1, A2; G for Gmail | G, T, M, I | ✅ |
| T. Trust | #1577 | #1637 | A1 | A2, G, M, I | ✅ |
| M. Mac app | #1578 | #1682 | A1, one-Mac-app bundle 4, onboarding design | A2, G, T, I | ✅ |
| I. iPhone onboarding, day one | #1579 | #1692 | A1, voice rename B2/B3, onboarding design | A2, G, T, M | ✅ |
| D2. D's follow-up: uv on PATH, one tag table, signed and notarized release | #1596 | #1614 | D | R | ✅ |
| iPhone app id → com.ericedouard.life | #1597 | #1652 | R | A1 | ✅ |
| Pilots' release + rehearsal (fresh Mac account) | #1582 | – | A2, G, H, M, I, D, #1597 | – | ⏳ |
| I2. Getting to know you | #1580 | #1697 | I, onboarding design | W | ✅ |
| W. Windows host | #1581 | #1705, #1709 | A1, A2, G, onboarding design | I2 | ✅ |

Progress: 🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩 100% (12 of 12 built) — ⏳ #1582 pilots' release: Windows voice backfill cap (#1715), a real Windows 11 PC check (#1695), pilots' emails, the first release (owner's yes)

## Log

- 29 Nov: the owner approved the onboarding designs; M and I builders started. His yeses: deploy the push relay on Fly (builder started), set the release signing secrets (four set from 1Password; notarizing moves to the ASC API key, builder started). Google: three accounts (Personal, Shop and Studio) connected through Life's client; a fourth (Agency) skipped. Pilots' emails to come.
- 30 Nov: Windows voice goes to ElevenLabs Scribe (owner's pick; #1714 merged, closes #1708). Mac swap held while the voice session fixes a recording outage. Backfill cost cap: #1715.
- 30 Nov: W merged (#1705, #1709 at 201c58859); Mac swapped. Ran live on an AWS Windows Server machine (stopped, not terminated). Voice transcription on Windows waits on #1708; leftovers #1710, #1711.
- 30 Nov: I2 merged (#1697, f18256550); Mac app swapped, iPhone app installed. The owner's phone gets the setup interview once (#1698 item 1).
- 29 Nov: the iPhone app is named Life (#1696) and installed on the owner's phone with I. I2 passed (#1697: ran live on a simulator, 12 steps twice) and is landing; a real phone checks the person tiles for an ambiguous name. Windows testing planned (#1695).
- 29 Nov: M merged (#1682, live on the Mac) and I merged (#1692); I's phone install waits for the owner's iPhone. I2 started.
- 29 Nov: the re-pair fix merged (#1686) and the owner's phone paired. Setup opens sign-ins and payments in the default browser with an "Open in Safari/Chrome instead" link (owner's pick: passwords and 1Password work there). M ran live (8 steps and the menu bar); a fresh full review asked for rework. I passed (#1692, ran live on a simulator) and is landing; a real phone checks the Bluetooth prompt, Omi pairing and messaging sign-ins.
- 29 Nov: push relay merged (#1678). M passed its verdict (#1682, net −146); its live check waits for mains power. The owner's real re-pair over the Mac link failed after the paired-phones gate (#1649): a builder is fixing it.
- 29 Nov: the release workflow (#1675: notarized with the App Store Connect API key, every secret set) merged; not run, a release waits on the owner's yes. The push relay is live at life-push.fly.dev (one auto-stop machine, under $2 a month) and #1678 is landing. Dev Mac builds now keep their own Keychain service (#1681), after a dev build made macOS ask the owner for each "Life" item. Load flakes fixed (#1663).
- 29 Nov: G merged (#1640, c6cf036ac) and swapped. The owner's main account is signed in through Life's client (calendar, contacts, Gmail read and send, tasks); his three other accounts wait on his choice. The swap build carried no Google client (LIFE_GOOGLE_CLIENT unset): the sign-in used the 1Password copy; the release build must set it (#1582). A builder fixes the three load-flaky tests in one PR.
- 29 Nov: Google's consent screen moved to hostedbyme.app (pages from eric-edouard/hostedbyme on GitHub Pages; ericedouard.com property and record removed, owner's call) and published, In production, unverified. G (#1640): a new full review found two Blocking archive bugs (recipients split on commas, own words cut before storing); fixed, confirm "no debt added", sent to the lander. Follow-up #1661 (one mail across Mail and Gmail).
- 29 Nov: the owner chose to swap without notifications until Life is installed (no APNS_TOPIC change). The lander swaps once the Mac is on AC. #1653 (load-proof run-step test, #1624) merged.
- 28 Nov: #1652 merged (fd5906799). The Mac's swap to the new app is held for the owner: keep pushes on the old app (APNS_TOPIC) or swap and go without until Life is installed. Later server batches wait with it.
- 28 Nov: #1652 (app id rename, #1597) passed its verdict and went to the lander. Owner, once after it lands: build Life once from Xcode while signed in (creates the app group, profiles and time-sensitive capability), delete the old Lifelog app, install Life, pair again.

- 28 Nov: R done: the paired-phone gate on main's Mac link (#1649) and ids-only pushes (#1646) merged; #1636 closed. The push relay for the pilots (#1638) is built on `push-relay.ts` and waits on the owner's yes to deploy it. Bridge clone cache (#1648) merged. The app id rename (#1597) started; the owner re-pairs once after it.
- 28 Nov: H merged (#1644). G #1640 passed (full + two confirms) and is held until the owner can publish the consent screen and sign in again. R: another session's Mac link (#1641) merged first, so R became a gate PR (paired phones only, on main's mac-link.ts) and the ids-only push PR #1646; the relay deploy waits on the owner.
- 28 Nov: A2 (#1633), its backup offer (#1639: off unless picked) and T (#1637: the audit agent answered "safe") merged. G #1640 is in review fixes; Gmail is a full copy in archive/gmail.sqlite (owner's OK). Google project life-oauth-261128 with a Desktop client (1Password); the home and privacy pages are live; domain verification and Publish wait on an unlocked Mac. Leftovers: #1642 (Gmail), #1643 (backup password home).
- 28 Nov: A1 merged (#1613) and D2 merged (#1614). A2 and G started; A1's verdict fixes go in their own PR.
- 28 Nov: the Lander session lands every packaging PR. A1 #1613 "debt reduced"; D2 #1614 "no debt added", the notarized dry release passed spctl and stapler, and the Sparkle key is in 1Password (release.ts change noted on #1582). The relay was parked (#1604, #1610): R is re-cut on iroh, the Mac accepts only paired phones, and an ids-only push service `life-push` deploys on the owner's yes.
- 28 Nov: Apple side set up: Developer ID certificate in its own keychain (password in 1Password), notary profile `life-notary`, Paid Apps agreement accepted (owner's yes), App Store Connect record "Life: Your Memory" on com.ericedouard.life ("Life" is taken). D2 started (#1596). A1 waits on #1561 (access card: conflicting, "debt added"); its session asked.
- 28 Nov: D merged (#1594): git, gog and the bridges ship in Life.app, TestFlight script, dry release, install page. Leftovers in #1596 (uv not on the helper's PATH among them). Owner: Developer ID certificate and notary credentials, the App Store Connect app record, the pilots as users, a yes before the first public release.
- 28 Nov: onboarding design handed to a Designer sub-session; M, I, I2 and W wait for the owner's approved designs.
- 28 Nov: D (branch packaging-d) and R (branch packaging-r) started, one builder each.
- 28 Nov: H's failures: a card when the user can fix it, else a paused line that resumes after an update; never a matter.
- 28 Nov: history imports added as bundle H (#1583): code only, no agent; parsers mended upstream.
- 28 Nov: Windows setup ruled a local page in the browser.
- 28 Nov: issues #1572–#1582 filed; push through the relay and attested releases approved.
- 28 Nov: investigation done; game plan and spec written; Fable review reshaped them (A split into A1, A2, G).
