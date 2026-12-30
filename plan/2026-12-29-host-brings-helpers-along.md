# The host brings its helper Macs along [DONE]

Created: 2026-12-29
Branch: t3/host-brings-helpers-along
Exposure: Strict (which signed build a Mac installs by itself).

## Outcome

The owner, 29 Dec 2026: "the update thing should be systemic. I wanted to make sure that whenever the main host gets an
update it should look after its slave for them to update as well." So: once the host runs a new version, every awake
helper reaches it with nobody opening or clicking anything there, and one that can't says so on his phone.

## What happened (29 Dec, 1.7.3)

- The host updated at 15:24. The MacBook, with a live collector, stayed on 1.7.0 until Life was quit and opened again
  there at 16:15. It then updated in 2.5 minutes, with no click.
- Life there had been relaunched at 15:20 and had restarted its collector by 15:20:26. Its system log then has no Sparkle
  line until 16:15, and `update-state.json` was not written: `follow` never got as far as starting the updater.
- Cause not proven. A concrete path exists: satellite commands have no timeout and the one-minute loop awaits each one,
  so one hung command ends every later attempt. The app of 16:17 still ticked each minute after 54 minutes idle, so
  idleness alone does not stop it.
- Nothing noticed: the phone only showed the helper's version.

## Decisions

1. **No step can hold the loop.** The status read is bounded (60 s, its process group ended), so the next tick always
   comes. Restarting the collector is never cut off, since ending it between removal and start would leave this Mac with
   none: it runs beside the loop, one at a time, each of its launchctl calls has its own short limit, and it always
   goes on to the start, even when the removal was slow or failed. A failed one is tried again a minute later. It is a
   process of its own, so Life quitting does not end it. A failed step logs its name and exit code publicly, never output.
2. **The collector notices a silent app.** launchd keeps the collector running and it hears the host's version every 5
   minutes. An update is overdue when it has been due for 30 minutes and the app has reported nothing about that version
   in the last 30. A live app reports at least every 15: at each failed try, and while a download or its unpacking
   really advances (`updating` again, at most every 5 minutes), so a long download is never taken for silence and a
   stalled one is. A gap of over 10 minutes between two of the collector's own looks (sleep) starts the 30 minutes over.
   Then:
   - Life is not running: open it in the background with the existing `--by-machine` argument, no window. At most once
     per 30 minutes, three times per version; then `needsClick`.
   - Life is running: never quit or signal it (he may be using it, or it may be installing). Report `needsClick`.
   Nothing while paused, unpaired or without a fresh host version. A Life he quit himself is opened again only for a due
   update: the collector he left running says this Mac is still a helper, and Disconnect or Pause stops it.
3. **It survives restarts.** Every app launch reinstalls the collector, so due time and openings are kept in one file by
   pairing and target. Another pairing or target starts over. A report counts only while recent, so an old `available`
   can't hide a dead app, and only from this pairing: the app's report now carries the pairing's `clientId`, and one
   without it or from another counts as none (it is a passing status, so there is nothing to convert).
4. **The host never names an address.** The first draft let the heartbeat carry the feed; the review refused it, since
   SECURITY.md rules it out and it would let a host point a helper at any server. Each Mac keeps its own feed: GitHub's
   releases for everyone, a maintainer's private one set once per Mac (done on his one helper). A helper without it
   ends in `needsClick`, not in silence.

Not in scope: new screens or words (the phone's "Needs a click there" exists), Windows helpers (there are none), waking
a sleeping Mac (it catches up when it wakes).

## Proof

- Swift: a status read that hangs is ended and the next tick follows the version; a slow collector restart neither stops
  the loop nor is ended; progress repeats `updating` at most every 5 minutes, and no progress repeats nothing.
- Collector restart: a removal that times out or fails still ends in a start, also with Life gone meanwhile.
- Collector, time and app presence injected: absent and overdue opens once; recent report, not yet due, paused,
  unpaired, asleep or current never does; running and silent reports `needsClick` and opens nothing; the third failure
  reports `needsClick`; a collector restart keeps the count; a stale report, a new target and a re-pairing each behave as
  above; an interrupted installation (a stale `updating`) becomes overdue; a 45-minute download that advances does not
  and one that stalls does; a night asleep gives the app its 30 minutes; a recent report of an earlier pairing about the
  same version is ignored.
- Live: the next promoted version reaches the MacBook with no hand on it. Then, with Life quit there before an update,
  the collector opens it and it updates.

## Milestones

- [x] H1 Independent plan review clear (f0b9b9ae87, 29 Dec)
- [x] H2 Built, strict review clear, landed (#6527, 29 Dec)
- [x] H3 Both Macs run it: 1.7.5, 30 Dec 01:07
- [x] H4 The next version reaches the MacBook by itself, then once more with Life quit there. 30 Dec: 1.7.6 ran there at
  05:00:43, 3.5 minutes after the host. 1.8.1 with Life quit at 19:33:56: due at 19:34:38, opened by the collector at
  20:04:41, running at 20:05:49, signature valid, nobody at that Mac for over two hours
