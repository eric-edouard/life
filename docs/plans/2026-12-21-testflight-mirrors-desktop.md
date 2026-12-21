# The iPhone release mirrors the desktop release (21 Dec 2026)

**Ask (owner, 21 Dec):** "how to make testflight releases more automatic like the host releases? mirror them if they can be too."

## Today

A public minor release (`vX.Y.0`, cut only on the owner's "release", signed after the `release-tags` approval) publishes the
Mac and Windows packages to every user. The same release's iPhone build goes automatically only to the internal
**Pilots** group (`scripts/release/testflight-delivery.ts`). Pilot users install from the app's single **external** group
(public link, today named "Friends"), which a person must add each build to by hand. `pilot-feed.ts` already watches
that external group and tells paired computers which iPhone build pilots have.

## Change (revised after independent plan review: read Apple first, re-verify the release)

After a release's build is confirmed in Pilots (`lastConfirmed` carries a release `version`), the worker sends it on to
the app's one external group and to Beta App Review, in a new `scripts/release/testflight-external.ts`.

- Same trust as the desktops: only a build the published, audited, owner-approved release tag produced. Each pass
  first re-runs `verifyPublishedReleaseTag`, so a superseded or withdrawn release never goes out. A manual build goes
  only when a release adopts it (its exact commit); otherwise it stays in Pilots.
- Read, then act: resolve the one external group (shared with `pilot-feed.ts`), link the build if Apple shows it
  unlinked, submit only if Apple reports `READY_FOR_BETA_SUBMISSION`, then read again. Sent only when Apple reports it
  linked and in review, approved or testing; never from a CLI exit or error text.
- Pilots stays the confirmation and the iOS baseline. A failure never undoes or blocks it.
- Receipt: the confirmed entry gains optional `external` (`groupId`, `state`, `submittedAt`, `error`, `alertedAt`).
  `needs-worker` (a local read) stays true while the latest release build owes the hop, for 24 hours after Pilots
  confirmation. A newer release replaces `lastConfirmed`, dropping an older pending hop.
- One mail: folded into "is on TestFlight" when Pilots confirms in the same pass; otherwise one mail on the first
  failure and one on success.
- Docs: `docs/releasing.md`. No new host: the signing Mac already talks to App Store Connect for Pilots; SECURITY.md
  covers what leaves users' machines, which this does not change.

## Proof

`testflight-delivery.test.ts`: auto confirm submits once to the external group; manual confirm does not; zero or two
external groups refuse with an alert and keep Pilots confirmed; a failed submit mails once, retries on the next pass,
stops after 24 hours; an "already submitted" answer is success. One live check: the next public release's build shows
`IN_BETA_TESTING` for external testers and the pilot feed moves to it.

## Not doing

No change to Beta App Review itself (Apple decides when external testers get it), no tester management, no change to
the OTA phone feed or the owner's own devices.
