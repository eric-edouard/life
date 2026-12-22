# Host update push and visible progress

Addendum to [continuous updates](2026-12-22-continuous-updates-and-migrations.md). Status: reviewed (two blockers found, both fixed below), building.

The owner's words (22 Dec 2026): "Let's bake in also push notifications on live if a new version of the host is available as well. And then make sure that the entire UX flow from clicking that push notification to being brought to the screen where we make the host update is good and that the host update from the app properly shows uh really good loading states, etc. and uh progress bars".

## Outcome

The paired phone gets one notification per new computer version. Tapping it opens Updates. That page shows where the update is, with a real bar when a real measure exists, and says exactly what to do on the computer while phone approval is still gated.

## Push

- New kind `hostUpdate.available` in `apps/push-relay/push.ts`: `{ kind }` strict. No version, id or count. Fixed words in `apns-request.ts`: "Life update ready" / "Tap to see what's new and update your computer." Sound on, default interruption level.
- No `pushId` on purpose: shipped phones read any unknown kind with a `pushId` as a request card. Without one, `NotificationRoute` returns nil and the app opens as it was.
- `host/status/host-update-push.ts`, a watcher job every 10 minutes on the owner's own Life. It reads the updater's own `status.json` through `readHostUpdateStatus`. It pushes when `updateChecks` is allowed, a phone is paired, the phase is `available` or `desktop`, `target` differs from `current` and it isn't deferred. No feed read of its own.
- The announced version is stored after Apple accepts the push, in `LIFE_STATE_DIR/watch/host-update-push.json`. One per version; a refused push is tried again an hour later; a later version pushes at once. A phone counts as paired by `hasPairedPhone`.
- A refusal of this kind never writes `phone-push-failing.json`: a relay behind the host must not raise "Notifications don't reach your phone". A push that lands still clears it.
- A download under way sends and stores nothing, so one cancelled later is still announced unless it was deferred.
- The hosted relay parses the same schema. `tools/release-main.sh` deploys it from main before any public host carries the kind. A relay that doesn't know it answers 400 and the job tries again.
- `SECURITY.md`, `openapi.json`, `docs/glossary.md` and `docs/product.md` name it in the same PR.

## Phone

- `NotificationRoute.hostUpdate` opens `.settingsPage(.updates)` through the one door. In front, the banner shows; the page reads the status when it opens and every five seconds while it stays open.
- `UpdatesPage` shows four plain steps while an update runs: Download, Install, Update your data, Final check. Done, current and coming are told apart by glyph and words, never colour alone. Kit derives them from the phase and stage already on the wire (`HostUpdates.steps`), so nothing changes in the protocol.
- A bar appears only for bytes with a known size or migration steps with a known total. Everything else is the spinner. No invented percentage. Recovery and unknown states show no steps.
- Phase `desktop` lists the exact clicks on the computer, per platform.

## Mac

- `UpdateDriver` publishes download bytes for an install accepted on the Mac too. Today only the gated phone-approved install does, so the phone never has a bar on the only path that works. The count never passes the total.
- From extraction until the click on Install and Relaunch it publishes `waiting`, then `installing` on that click. Dismissing goes back to `desktop` and deferred, as now, so no phase can stick. The phone says to choose Install and Relaunch.

## Unchanged

The Mac `rehearsed` allowlist and Windows `recoveryProven` stay closed. No migration, setting, tool or wire phase is added.

## Proof

- Relay and voice server: accepts the bare kind, rejects extra fields, exact APNs body.
- Job: each class (current, available, desktop, deferred, stale, checks off, no phone, download under way, refused push with no fix ask, same version, newer version).
- Kit: route mapping, an old-shape fallback, step order for every phase and stage, the Mac-accepted sequence included, no bar without a total.
- Light and dark renders on iPhone 18 and Duo, one independent visual review.
