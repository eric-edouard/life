# Phone setup: a day with Life

Design for everything on the phone after the computer's setup, and for the whole Hey Life setup. **Picked by the owner
on 23 Dec 2026:** the day, one "Continue" on permission pages, the backup key kept in iCloud Keychain, one Telegram
registration for everybody. What the computer's setup already knows is never asked again. Open [index.html](index.html):
it works offline, holds made-up data only, and its side panel reaches every step and state.

## The idea

Setup runs through one day, from the night to the evening. Each step switches on one moment, the sun on top is the
progress, and the end plays the whole day back with what is still off. The other concept, devices lighting up one by one,
showed what is connected instead of what the person gets.

Permission pages have one button, as Apple asks. Every other step can be skipped. iPhone Duo shows the same column, wider.

## Motion

Today's onboarding timing stays (`Motion.onboardingEnter`, `onboardingExit`, `onboardingTimings`).

| When | What moves |
| --- | --- |
| A step leaves | Its parts go one after the other, 18 ms apart, each in 0.2 s, with a soft blur |
| A step arrives | Picture first, then title, line and buttons, 55 ms apart, each in 0.44 s |
| Going back | The same, the other way |
| Same step, new state | The picture stays and changes in place: the pendant's light turns, a ring fills. Only the words change |
| The picture's own beat | The pendant swings in, the weeks wash in, the rays bloom, the notification drops, the pin lands |
| Something worked | One ripple in the light's own colour, with a haptic |
| iPhone's own question | Comes once the page has settled |
| Reduce Motion | Only fades |

## Pendant: what must keep working

Finding, pairing, checking, updating and syncing keep their code (`Kit/Sources/Capture`, `PendantPairing`,
`OmiFirmwareUpdater`, `PendantLight`). Only the screens on top change. Each rule below was paid for between 19 and 23
December; the build keeps its test and adds a screen check.

| Rule | From | State |
| --- | --- | --- |
| A search ends after 60 s and says what to do; it never spins on | #3735, #3938 | `miss` |
| Bluetooth off and Bluetooth refused are two pages; only refused opens Settings; back on, the search goes on by itself | #3938, #4147 | `btoff`, `btno` |
| Several nearby: the person picks, and nobody else's pendant is ever connected | #3800 | `many` |
| One found alone can still be refused: "Not mine, keep looking" skips it | #3800 | `join` |
| Try again keeps the same pendant; a new search may find one refused earlier | #3938, #4110, #4147 | `nopair` |
| Another phone "may" have it: Bluetooth can't prove it, and trying again is the person's tap | #3966, #4110 | `held` |
| Light advice is the chosen model's, never a guess | #3818, #4147 | `look`, `miss`, `guide` |
| Software and battery are read before "connected" is said | #4085 | `check` |
| Connected means connected now; older recordings arrive later and never hold setup | #3735, #4073 | `done` |
| An update asks first, says what is lost, and needs 30 % or a charger; no reading means no update | #3824, #3938 | `update`, `low`, `unread` |
| The update stays on screen until it ends; while it runs there is no way out | #3938 | `up`, `boot` |
| Every end of an update is told: done, stopped, not installed, not back yet | #3824, #4085 | `upok`, `upstop`, `upno`, `gone` |
| After two failed installs, a pendant that worked before is used as it is; the others can't be used | #4085 | `done`, `unsup` |
| Omi 3.0.20 and 3.0.21 sync as they are and are never offered the update | #3824, #4103 | none shown |
| Below Omi 3.0.6 it can't be used, and nobody is sent to another app | #3834 | `unsup` |
| Leaving for later is not "I have no pendant" | #4085 | "Later", "Finish this later" |
| A red light between syncs is normal | #3928 | `done` |
| A computer that can't turn speech into words says so once connected | #4645 | `words` |

Better than today: one picture question ("What does its light show?") with one answer each, in place of a paragraph.

Not proven on a real pendant: Omi lights come from its firmware's code, and the update has not been run on a real unit.
#4635 (an Omi that connects and sends nothing until restarted) is open on Android.

## Checks on this page

Every state in light, in dark on the wide phone, and with large text; every button in every state on Mac with Omi, Windows
with Limitless, and no pendant; three full walks from the first launch to the end.
