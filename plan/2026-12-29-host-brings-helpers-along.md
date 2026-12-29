# The host brings its helper Macs along [PLAN REVIEW]

Created: 2026-12-29
Branch: t3/host-brings-helpers-along
Exposure: Strict (which signed build a Mac installs by itself).

## Outcome

The owner, 29 Dec 2026: "the update thing should be systemic. I wanted to make sure that whenever the main host gets an
update it should look after its slave for them to update as well." So: once the host runs a new version, every awake
helper reaches it with nothing set, opened or clicked on that helper. This replaces decisions 2 and 6 of
`2026-12-29-satellite-matches-host.md` (each Mac chooses its own feed, set by hand once per helper).

## What happened (29 Dec, 1.7.3)

- The host updated at 15:24. The MacBook, awake with a live collector, stayed on 1.7.0 until Life was quit and opened
  again there at 16:15. It then updated in 2.5 minutes, with no click.
- Its app had no feed for a promoted version: `SUFeedURL` was never set there, and the app reads it once, at launch.
- Its app also never tried: between 15:20 and 16:15 the system log has no Sparkle line and `update-state.json` was not
  written, though a missing feed entry should have ended in a report. The collector knew the host's version. Why the
  app's one-minute loop did not act is unknown: that process is gone and its own error line is masked as private.
- Nothing noticed: the phone only showed the helper's version.

## Decisions

1. **The host says where its version comes from.** The heartbeat's answer gains an optional `feed`: the host app's own
   `SUFeedURL` default, passed to the gateway by Life.app, absent on the public feed (every other user). The helper keeps
   it in `host-version.json` with the version it came with, under the same pairing and 15-minute rules, and
   `satellite status` hands both to the app at each step. The app's own default is no longer read on a helper.
2. **What a host can choose does not grow.** The helper still accepts only `https`, a host name and exactly
   `/mac/appcast.xml`, mapped to the target's own entry. Sparkle still checks Life's EdDSA signature and Apple team, and
   refuses an older version. A compromised host could already name any newer version Life signed; it now also learns
   that the helper fetches one address it names. Any other address counts as none.
3. **The collector looks after the app.** launchd keeps the collector running, and it hears the host's version every 5
   minutes. When an update has been due for 10 minutes and the app has said nothing about that version since, the
   collector opens Life, quitting it normally first if it runs. At most once per 30 minutes, three times per version,
   then the helper reports `needsClick`. Never while Life is the front app, while the app reported `updating` in the
   last 30 minutes, or once the pairing is paused or gone. This holds for any cause of a silent app.
4. **The masked error becomes readable:** the helper's failure line logs its kind (exit code, step) publicly, never
   content, so the next stall names its cause.

Not in scope: any new screen or words (the phone's "Needs a click there" already exists), Windows helpers (there are
none), waking a sleeping Mac (it catches up when it wakes).

## Proof

- Server: the answer carries the feed only when the host has one; a helper refuses http, other paths, queries and
  another pairing's word; an old helper ignores the field, an old host sends none and the public feed is used.
- Collector: due and silent for 10 minutes opens Life once; reported, updating, front, paused, asleep or current never
  does; the third failure reports `needsClick`; a new target starts over. Time is injected.
- Swift: the feed of the target from the host's word, the public one without it.
- Live: delete the MacBook's `SUFeedURL` default once both Macs run this build. The next promoted version must reach it
  with no hand on it. Then, with the app stopped before an update, the collector must bring it back.

## Milestones

- [ ] H1 Independent plan review clear
- [ ] H2 Built, strict review clear, landed
- [ ] H3 Both Macs run it, the MacBook's own setting deleted
- [ ] H4 The next version reaches the MacBook by itself
