# Encrypted Live Activities [IMPLEMENTING]

Created: 2026-12-29
Updated: 2026-12-30
Branch: t3/activity-protected-path

Keep the same words, timing, controls and pairing flow while hiding private
activity state from the relay and Apple. Baseline c19c7a41 sends the state
openly on both relay and direct APNs paths. Land the protected path through
normal software checks and independent review for the joint candidate.
The owner verifies signed Apple hardware, real APNs delivery, biometric
unlock, relaunch and installed upgrades after promotion. These results
remain unverified. No live changes, external sends or signing changes.

## Reopened implementation

Use the paired phone's authenticated, confidential token registration.
Generate a dedicated random activity key before registering. Share it
only with the widget through device-only Keychain storage accessible
after first unlock. Bind it to the pairing, never Vault or OAuth secrets.
Store the active binding and token digests under host secret storage
outside exports. Check the authenticated client, token and current binding
through the dedicated loopback check at every attempt. Clear on revocation.
Never let an old registration roll back a rotation. Preserve pending work
across interruption. A restored binding requires independent freshness
before delivery. Inventory and obtain approval before changing real data.

Seal the existing composed snapshot at the host with authenticated
encryption after lossless compression. Use a unique nonce and authenticate
the event and ordering information. Accept only the sealed activity on the
relay and direct Apple path. Disable cached activity retries and return
failure to host delivery as specified below. Keep unrelated pushes intact.
Check both final byte budgets. Reject oversize without clipping or sending
words. Any reachable loss of delivery remains a release blocker.

Decode bounded authenticated content in the shared ActivityKit type for
the app and widget. Preserve local activities without accepting remote
plaintext. Reject stale generations and replays while allowing redraw.
Exercise actual registration, retry, revoked and rotated credentials,
restart and restore with intercepted transport, Swift state and tap parity,
and existing non-activity contracts. Verify upgrade and rollback with synthetic stores before promotion. No flags or dual writers.
Keep the existing disclosure until the entire cutover is proven.

Use a dedicated phone/widget Keychain access group in branch project
metadata. No profile or signing identity changes. Check shared entitlements in the project. Verify access on the signed
installation after promotion. Re-read ActivityKit's current start and active update
tokens on launch and reconnect, including unchanged tokens. Register
idempotently, retry failed registration from that durable source and
honor disablement. A phone-first rejection leaves registration pending.
A host-first missing binding holds delivery until authenticated renewal.
Keep the binding outside backups. Prove both upgrade orders and
interruption, including loss of either endpoint. Reject stale generations.
Supported restores must preserve independent freshness evidence or
require renewal. See the separate whole-machine restore limit below.

### Direct HTTPS pairing

Windows without the native module can pair over HTTPS. Its terminating
proxy can see the existing phone proof. Do not send activity keys in that
channel. For fresh direct pairs, include a separate random 32-byte
enrollment secret in the local pairing QR only. Keep it outside OAuth
tokens, network requests, redirects, logs and backups. Bind its use to
the scanned origin and that QR's grant. On the host keep it in the
private activity directory keyed by the grant identifier. On the phone
use device-only Keychain storage scoped to origin and client.

Wrap registration and clear requests using AES-GCM with random nonces
and authenticated method, origin and client. Authenticate replies in a
separate direction and bind them to the exact request. Reject tampered,
replayed or substituted registration, clear and acknowledgment. Never
retry the same envelope or fall back to a readable request. Prove with
intercepted requests and cross-language fixtures. Keep the same inner
registration, generation and delivery rules for both secure transports.

For existing direct-only pairs without a trusted binding, test one-time
confirmation preserving the existing grant and pending deliveries across
cancellation and interruption. Never run ordinary re-pair as recovery.
On 30 December the owner approved “Yes, offer one scan to affected users only.”
Use existing pairing surfaces only. Windows offers a short-lived, single-grant
QR for an active direct iPhone grant with no native link or enrollment proof.
No offer to Android, fresh pairs or protected grants. Bind the QR to the exact
origin, grant and client. Only the in-app scanner accepts this purpose, never
a deep link, paste or normal OAuth pairing. Stage a pending phone-only proof
before sending the encrypted confirmation via the existing activity route.
Promote only an authenticated, unexpired confirmation under the OAuth lock,
without changing OAuth or any delivery state. Support lost acknowledgments
by retrying with the same durably staged proof and a fresh counter. Never
overwrite confirmed trust. On success re-register current tokens normally.
No activity token or enabling previews is required to confirm. Skip, wrong
phone, cancellation, expiry, retry and success must preserve the grant and
pending work. Verify disappearance after success, including restart.
Do not enable release until
direct-only recovery and the other gates pass.

The experiment-only constraints below record prior milestones. They
do not restrict implementation on the isolated branch.

## Milestones

- [x] Inventory · trace the relay, direct APNs, Android, token ownership and consumers.
- [x] Experiment · compare real start, update and end payloads with per-pair
  AES-256-GCM using synthetic ephemeral keys, random nonces and authenticated
  version, key generation, activity, sequence and event. Compare full relay
  and APNs bytes and timing. Exercise tampering, wrong device, absent key,
  replay, rotation, revocation and oversize. Never send or truncate. Reject
  old formats in the experiment. Keep shipping code and data untouched.
- [ ] After promotion the owner checks the installed phone as detailed below.
- [ ] Cutover · requires fresh strict review, parity and recovery evidence.
  Bind a distinct secret to authenticated pairing through host credentials,
  verify ownership again on retries, invalidate on revoke and re-pair.
  Prove durable replay handling across restarts without suppressing redraws,
  stale remote starts or cross-activity substitutions. Test old host, phone
  and relay combinations and in-flight tokens. Never downgrade to plaintext.
  Hold rollout if incompatible. No migration or destructive action authorized.

The experiment proves neither delivery nor OS key access. A relay can change
outer APNs metadata. Test this separately before trusting lifecycle events.
Rollback of the experiment is removal of test files only. A shipped rollback
would need a proven encrypted reader and sender throughout.

## Offline findings

The strict relay schema limits request, calendar, chat, exact alert and
thread events to opaque ids and optional interruption levels. Chat and
request removals carry id lists. Updates, moves, test notifications and
voice waiting or ready carry only their kind. Google receives data only.
It excludes voice ready and both activity formats. Android reads known
kinds in Push.of. Fixed APNs alerts contain no private words. Both
liveActivity and the older heyLife.activity carry words. The relay can
duplicate a spoken lead for older phones. The direct Apple path uses the
same composer. The voice server checks the owning client on starts,
retries and updates. Preserve that check before resolving any pair key.

Run LIFE_ACTIVITY_MEASURE=1 bun test apps/push-relay/encrypted-activity.test.ts and the Kit test
EncryptedActivityExperimentTests. The public vector is synthetic. It
covers the uncompressed typed answer only. The test receivers use the
same authenticated header and a single activity in memory. An activity
id is inside authenticated ciphertext. They assume an expected id for
updates. Check remote start on the installed phone after promotion.

A typed start with three agents and repeated multibyte text grew from
3,767 to 4,915 bytes at the relay and 3,394 to 4,542 at Apple. In separate
near-limit samples with varied three-byte characters, raw DEFLATE before
sealing plus base64 instead of hex for a 512-character token used 3,947
relay and 3,740 Apple bytes typed, 3,899 and 3,692 spoken. These are sample
sizes, not upper bounds. The token must round-trip exactly. The regular
hex relay body still overflowed for the compressed typed case. No fetch,
clipping or plaintext retry is acceptable. Check high-entropy inputs,
escaping, length leakage across mixed-origin fields and bounded Swift
decompression before choosing a codec. The local timing probe excludes
key lookup, transport, wake and drawing.

## Owner acceptance after promotion

1. Check that the upgraded phone stays paired. Only existing unprotected
   Windows HTTPS-only pairings need an optional scan. Confirm ordinary
   renewals need no action.
2. With the phone locked after first unlock, backgrounded and terminated,
   try typed and spoken asks. Check start, progress, answer, timing, preview
   settings, Dynamic Island and a single tap to the right thread.
3. Reboot, unlock and relaunch. Check that interrupted work catches up
   once, dismissed words stay gone and revoked phones get no new activity.

Keep adversarial swaps, replays, failure injection and mixed-version
rollback checks in synthetic tests. Never ask the owner to restore an
old writer or share tokens. The separate sandbox procedure below applies
only to an independently authorized lab run.

## Additional offline gates

Keep all changes in test targets and synthetic fixtures. Extend the same
experiment after its initial landing. No production wiring, disk migrations,
real tokens, network sends or user-device interaction.

- Use a public compressed AES-GCM vector from the host with authenticated
  version 2. Bound input and output, authenticate before raw DEFLATE decode,
  reject oversized or malformed streams, compare actual Swift presentation,
  state and tap link with the existing fixture. Test tampering and expansion.
- Model a trusted, serial per-pair/activity acceptance store in a disposable
  directory. Persist the last authenticated packet atomically before showing
  it. Recreate the reader after restart. Separate exact redraw from delivery.
  Reject stale, equal, forged, revoked and post-end events and broken storage.
  No claim of multi-process locking or anti-rollback.
- Enumerate eight relay and four direct combinations. Use real old parsers
  and simulated encrypted-only endpoints, no downgrade. Record who can see
  words on old paths. Measure complete envelopes with high-entropy multilingual
  data, long tokens, maximal counters and worst escaping. Record counterexamples
  without changing current fields or assuming all valid states fit.
- Run the focused Bun file and mini Swift test. Revert test changes to undo.
  This experiment did not exercise hardware, credential storage or real delivery.

### Follow-up observations

The compressed experiment authenticates version 2. Token encoding now
carries the original hex length for odd lengths. At maximum safe integer
generation and sequence, near-limit states used 3,980 relay and 3,760
Apple bytes typed, 3,932 and 3,712 spoken. A larger state accepted by the
schema with a short token, beyond the current composer's 3,200-byte
agent retention threshold, went from 3,874 to 4,208 Apple bytes typed
and 3,989 to 4,288 spoken. Even lossless compression has no universal
fit guarantee. Keep the existing presentation as the baseline.

The serial file simulation starts with an authenticated start already
stored. It rejects a repeated delivery after restart but permits a redraw
of the stored end. It cannot detect restoration of an older valid file.
The 12 simulated version combinations delivered only where all participants
used the same format. Current senders expose words even to a rejecting relay.
This rules out switching readers and senders independently. No real network,
Keychain access or widget execution is part of that matrix.

### Composer versus wire

The larger schema examples above retain agents by construction. They are
wire-only counterexamples. The real composer in both v1.7.0 and this
checkout checks size once. It drops the agents array's contents but keeps
the count, without checking size again. Synthetic update input with 300
escaped control characters in each words field left 3,807 typed and 3,922
spoken bytes after removal. With a 512-character token the baseline relay
bodies already exceed its limit at 4,423 and 4,538. Direct Apple bodies
fit at 3,897 and 4,012. The compressed trial preserved those exact states
and used 427 and 483 Apple bytes. These exercise the composer, without
claiming a real dictation produces that input.

For short spoken updates both forms fit alongside one another. With 300
three-byte characters in both fields the old conversion kept the older
shape alone and direct current composition kept the current shape alone.
The same spoken lead survived encryption. No threshold changed. The Kit
test compares decoded state and the entire presentation including the tap
link with the existing typed answer. Apple delivery is still untested.

For hardware parity count taps and prompts. On first use require only the
existing pairing flow. On repeat updates require no app launch, unlock or
fetch. During rotation or transient failure require automatic recovery and
the original one-tap destination without widening preview permissions.
Verify a revoked pairing stays revoked. A new trust decision requires
intentional pairing, never silent reauthorization. Report any additional routine
step as a regression during post-promotion acceptance.

## Branch migration and release gates

The branch adds private grant-scoped recipient records and phone device-only
Keychain entries. Voice rows, OAuth grants and outstanding sequences retain
their stored shapes. There is no conversion of unchanged rows. A fresh phone
and an upgraded one register the same current tokens and use one sender.
An existing direct-only grant without independent proof cannot safely enroll
over the proxy. Preserve the grant and owed state through cancellation.
Use the approved one-scan enrollment above.

Host first holds unbound work. Phone first cannot accept the old readable
wire. The new relay rejects old payloads, and an older sender can still leak
words even on a rejected request. Block release until writer replacement,
reader readiness and recovery are coordinated, including direct sends and
restores. A rollback to a readable writer is unsafe. Repair forward with
the encrypted reader and sender. Test outstanding work after rotation,
restoration of an older voice snapshot, and loss of either endpoint.

### Retire authorization for older voice writers

The v1.7.0 voice process accepts a boolean from the same paired-phone
read that the current host still serves. It can then send readable words
to either destination. Replace that GET with one loopback-only
`/paired-phones/status/:clientId` read for the current voice process.
No alias. Keep both protected POST routes and the dedicated bearer.
A missing route means temporarily unavailable, never revocation.
Exercise the old request against the current host with a valid token,
current paired and revoked reads, incorrect credentials, origin and host,
the current client against an old host and a resumed current delivery
after temporary refusal. Check the shared pendant status consumer too.
Use the real v1.7.0 sender with synthetic destinations and intercepted
transport. Verify no start, update or end escapes and pending work survives.

This closes old voice with current host only. Before promotion also prove
that the updater stops old processes and cannot automatically revert both
writers after the first protected write. A complete machine restore
including binaries and credentials cannot be detected from those same
bytes. Distinguish that case from supported backup restore and test each
available independent freshness source. Keep release held for unverified
paths, including previously authorized in-flight sends.

On 30 December a network-disabled probe loaded the v1.7.0 delivery
module against the branch host, synthetic tokens and intercepted transport.
Before retirement it sent start, update and end. Afterward the three
checks yielded zero sends. With the same voice database, real host
registration and current sender, the next flush sent one encrypted end.
The decrypted answer matched and a second flush sent nothing. Separate
direct and relay tests simulated an older host returning 404 and recovered
the pending end after registration. Windows handoff and failed shutdown
tests passed, as did Mac job refresh and changed build tests. These are
synthetic checks, not installed updater or device results.

### Coordinated recovery

Include both durable host writers, activity-binding.ts and activity-direct.ts,
in the existing Mac and Windows rollback shape. Their receipts and enrollment
counters are new private state. No conversion. Test that changing either
file independently changes the packaged shape, including across line endings.
Exercise startup with a changed shape and no other conversion, both before
and after the recovery acknowledgment. Through createStatusReads hit both
paired-phone POST routes under a changed-shape transaction. Require 503
and unchanged private files before acknowledgment, then normal claim
and dismissal writes after acknowledgment. Run restoreFromMove with real
restore, a synthetic manifest carrying stale activity bindings, deletion
records and direct credentials, and a parked destination with newer ones.
Verify only destination records survive both a failed voice import with
rollback and a successful retry.
Keep one active writer. No release script run, real restore or live writes.
This covers the updater transaction and Life backups only. Keep independent
restores of the entire machine and old processes as separate gates.

### Automatic desktop Sparkle handoff

The first supervisor refresh calls voice start with the new build.
Previously keepRunning wrote the new plist before stopping the old job.
An interruption there leaves the new file and an old loaded label.
The next refresh can mistake those two facts for a current worker.
For the Mac voice server, stage its new plist beside the destination,
require confirmed unloading of its label, then publish by rename and
bootstrap. Keep the existing app-only guard. Do not remove the last
plist on interruption or change unrelated launch jobs. Preserve the
automatic retry on failed refresh. No user step or new durable marker.
Verify using a temporary plist and fake launchctl: initial start, changed
build, unchanged live worker, failed stop, slow stop, interruption before
bootstrap and retry. A failed stage leaves the existing worker alone.
The retired GET prevents new readable dispatches during the transition.
No check can retract a send authorized before the gateway switched.

Synthetic results on 30 December: both writer mutations changed the
packaged rollback shape. Before acknowledgment, both POST routes refused
writes with 503 and left the private records unchanged. Both succeeded
afterward. Production restore preserved current records over stale copies
with and without a voice snapshot, including interrupted import and retry.
With fake launchctl, failed staging and failed unload preserved the old
configuration, a slow stop delayed publication and an interrupted
bootstrap retried successfully. No real launch jobs or installs were used.

### Promotion prerequisite

Life must replace the old worker automatically on each host. No user
should have to stop a job. Before declaring the protected path active,
the release operator must remove old relay instances from ingress,
allow outstanding requests to finish or terminate them, and confirm
that only the protected image serves traffic. The relay has no durable
queue. Old in-memory requests can still retry after a host timeout.
Treat requests already issued to the relay or Apple as exposed even if
they fail. Count sends newly authorized after handoff separately. In particular, changing the relay first
still lets a readable request reach it. Direct Apple sends bypass it. A
phone-first update cannot stop the old host from using a stored token.
Keep the host, voice worker, reader and relay together in the candidate.
Check that a current phone has registered before expecting delivery.

On Windows the supervisor waits for its children before handing off and
restarts unchanged on failure. On a phone-driven Mac update the supervisor
drains, then LifeProcesses.clear unloads jobs and waits for exit before
handoff. A Mac desktop Sparkle install lacks that recovery transaction.
The supervisor refreshes the voice server job on launch and retries
a failed refresh. Confirm the previous job is gone before publishing
the new job configuration. This cannot cancel a previously authorized
request. Never start a restored old system online with old credentials.
That whole-machine rollback bypasses Life's updater and backup exclusions.
For recovery, first stop its jobs and install the protected build offline.
Treat prior attempts as potentially exposed. Do not replay old buffers.

### Terminal retry and deletion

Reuse the stored terminal snapshot and sequence on repeated typed or spoken
delivery, including partial success across phones. Retain each phone’s
acceptance. The sole successor to an attempted end is an immediate,
wordless dismissal for deletion. Signal it only on the authenticated
loopback attempt. Before reporting a deletion taken, persist its resolved
ask id under the host OAuth lock via the dedicated loopback credential,
even without a token or available phone. Keep this private deletion set
outside voice restores alongside bindings for the one-day delivery window.
Check it before granting any key. If that host write fails, retain the
wordless snapshot and report failure for retry. Exercise pre-deletion
restore after no token, offline phone and token rotation. Require a later
sequence for the same ask and time for replacement of a pending end.
For a phone that already accepted the end on this exact token and generation, settle locally without sending
again. Never allow the earlier words to return. Exercise failure, restart,
partial acceptance, deletion and stale replay with synthetic inputs.

On 30 December a network-denied integration exercised the actual paired
phone routes, protected sender and disposable voice database. After a
429, only the missed phone retried sequence 2. A second failed end
followed by deletion sent only the wordless dismissal to the missed
phone at sequence 3 (11 assertions). This used intercepted transport.
No live device or service was involved.

### Late tokens after the activity cursor closes

Check the entry through the host’s existing shown-entry read before a
key can leave for any composed entry. Include its numeric entry only on
authenticated loopback. A missing or unreadable store must withhold the
key. If the entry is gone, persist deletion under the same lock even
after the cursor closed, then return a deletion result without a key.
For that result only, replace the outgoing state with an immediate
wordless end, recheck authorization, and seal it. Never send a deleted
start. Keep the existing pre-token deletion record. Reserve the largest
safe sequence for authenticated dismissal alone, ahead of any restored
ordinary receipt. Persist it before dispatch. Retry only the same
wordless dismissal, never a conflicting ordinary end. Test a late token
after the cursor closed, restore and reordering, and a newer host receipt.
After acceptance on A and deletion, a replacement token B receives only
the wordless dismissal, even if a snapshot was restored.

The 30 December network-denied integration used an actual synthetic
thread store, the host routes and two voice databases. After the end
was taken without a token, deleting the entry and registering two
successive tokens against the two copies yielded only dismissals.
All 18 assertions passed. The protected sender regression additionally
opens each packet and checks that no question, answer or agent survived.

### Shared replies

For a cached answer with a first line, send its digest on loopback.
Resolve the reply the thread still shows, including a different entry
answering a follow-up. Check visibility of both entries and compare the
first line using the same renderer as the composer. If the source is
gone or the text differs, withhold the key for that snapshot. Test a
visible shared answer, deletion of only its source, and substitution of
a different visible reply through the actual host route. Keep the tap on
the asking entry. No extra stored field or public wire change.

### Recovering an older voice snapshot

Keep one ordering receipt per ask in the existing private phone binding,
under the same lock, outside voice snapshots and host exports. Before
returning a key, record the highest attempted sequence, event and digest
of the composed state. Reject older or conflicting restores and any state
after a terminal end. Allow the same pending state to be sealed again after
an ambiguous timeout or rotation. On Apple acceptance record its exact
receipt via loopback before marking voice sent. Require the exact token
digest and generation as well as the current grant and state. An old
acceptance never settles a new target. Test token and key rotation in
flight followed by restore and retry. Measure lock time with a synthetic
day of asks. A matching acknowledged
snapshot only repairs the local sent marker. Never infer acceptance from
a timeout. Do not retain words. Keep receipts across renewal for the same
grant and prune at the existing one-day ask lifetime. Reject expired
snapshots even after pruning. New grants start empty. A complete rollback
of host state or loss of the private directory still requires independent
phone freshness evidence. This change cannot constrain an old binary.

Synthetic measure on 30 December: 288 distinct asks, each with a claim and
acceptance, using the real OAuth lock and private writer. Last 54 lock
operations had median 1.12 ms and p95 1.66 ms on macOS, excluding HTTP
and Apple latency. Windows and production contention remain unmeasured.

## Historical migration and simulator check

The earlier offline PRs carried test evidence only. Keep the existing disclosure, wire,
credentials and stores. No production change, conversion, deletion or new
permission. Check fresh and upgraded hosts against the supported migration
chain, including 1.7.0. Trace both orders of phone and host update, relay and
direct delivery, cached retries, interrupted updates, restore and rollback.
Distinguish observations from future release requirements.

Use a disposable simulator app and widget with their own bundle IDs and
a public synthetic key. Request local start, update and end with authenticated
content, observe the widget separately from the app and record only whether
start and update tokens became available. No provider credential or external
push. Remove the test app and its build after the check. Simulator evidence
cannot establish physical lock protection or remote delivery.

Use disposable databases from tagged migration journals and the actual
forward migrator. Compare fresh schema, active ask, paired ownership and
owed sequence. Interrupt, retry and restore the original snapshot, check
unattributed and revoked routing separately. Record forward repair limits.

### Upgrade matrix

Scope is this experiment. No new durable state on either host, the relay,
iPhone, Mac app or Android. Keep every forward migration. No key enrollment,
token reset, re-pair, forced unlock or user action for this change.

| Starting point or order | Preservation and recovery |
| --- | --- |
| Fresh install | Use normal pairing and the current schema. No experiment keys or packets enter the app. |
| 1.7.0 to current | Same voice migration tree. Preserve the active ask, owning client, start and update tokens, latest state and sent sequence. Retry only what is owed after checking pairing. |
| 0.17.1 and later with earlier schemas | Run the existing forward chain before sending. Reopen after interruption and recheck ownership. A revoked or unattributed token cannot receive an update. |
| 0.14.0 to 0.17.0 | The earliest tested tree predates the activity tables. Later trees include rows without ownership and then attributed rows. Preserve the rows through conversion. See the older pending state limit below. |
| Phone first or host first, relay first or last | This work leaves both shipping paths unchanged. An older host can still send readable words. An older reader cannot open the experiment. Keep encryption off the live path until every participant can stay encrypted across upgrades and rollback. Direct Apple delivery skips only the relay. |

At eff71e5714, a disposable test grouped 67 stable tags from 0.14.0 through
1.7.5 by the Git tree of their voice migrations. All 11 distinct histories
reached the fresh activity schema. For each, create a database with that
journal, seed an active ask where supported with sequence 4 owed after 3,
then upgrade two independent copies with the current migrator. On the ten
older journals, abort a migration journal insert on the first copy, verify
the original activity schema and retry. Repeat migration on both copies.
Compare stored payload, ownership, outstanding sequence and token lists.
This tests SQL interruption and snapshot restore, not power loss, whole
installation rollback or either native updater.

The run with format-specific payloads passed 220 assertions. A fake
transport received a current update once after authorization recovered
and none on revocation. A separate current-format control included
unattributed rows. Three focused voice tests covered missing attribution,
missed revocation on restart and retry after temporary unavailability.
These were synthetic host checks with networking denied.

**Older pending state limit.** The 0.14.3 composer supplied a spoken
`heyLife.activity` update for the two older histories with activity tables.
The relay accepts that wire. The database preserves it, but the current
`keptStateOf` reads only `liveActivity`. A flush left the old update owed.
Storage parity does not establish delivery for an active ask crossing
that boundary. Before claiming continuity, prove a reviewed forward
conversion for still-relevant asks with their original attribution and
expiry. Never revive expired, deleted or revoked content. No conversion
or replay of actual user data is authorized here.

The 30 December isolated check used the tagged 0.17.0 writer and a
current disposable SQLite store. A newly owed attributed update stayed
owed with zero sends. A current snapshot for the same ask sent once to
the fake sender. Restoring the old snapshot at 25 hours and running
normal pruning removed the expired ask and token with no send (10
assertions). Since 0.17.1 the writer creates only the current shape.
The old widget registered `HeyLifeActivityAttributes`. The current app
enumerates `LifeActivityAttributes` only. Conversion of JSON alone
cannot give an old activity a current reader. Preserve existing aging
and the underlying ask. No migration of old rows is authorized or
needed on the 1.7.0 or fresh path. An in-progress direct jump from an
older binary cannot promise continuation of the old widget.

### Timeout during key rotation

In the original network-disabled experiment,
the shipping relay rejected the encrypted packet and the direct APNs
builder expected readable state. Disposable copies accepted the envelope.
On both routes, rotating the key during transport backoff left
`sendWithRetry` in `apps/push-relay/apns-request.ts` resending the same
ciphertext under the retired key. Checking pairing before the first
attempt missed that retry.

Returning the timeout to the host let a new delivery instance on the
same synthetic database recheck pairing and encrypt the owed end with
the new key. The intercepted transport saw one fresh attempt. A second
flush sent nothing. The decoded states and APNs metadata matched the
separate 429 retry run. In that run Swift matched all eight request bodies
(start, update, failed end and retried end on each route) to the original
state, fresh and stale presentation and tap destination. This proves
neither backup recovery nor what Apple accepted before a timeout.

Before cutover, force a timeout on each route and rotate or revoke during
backoff. Require the host to recheck token ownership, pairing, generation
and the latest eligible sequence before each new attempt. No transport
may retry cached activity bytes or switch environments on its own. On
rotation, encrypt the still-owed state again with the current key. On
revocation, send nothing. Test both outcomes of an ambiguous timeout
(Apple accepted or missed the first attempt). Require one visible result,
unchanged content, timing and tap, and no replay after acknowledgment or
restore. Preserve bounded start recovery only while still listening.
When Apple explicitly rejects the token with BadDeviceToken, preserve the
shipped development and distribution routing. Return the attempted APNs
environment to the host on both routes. Only the host may make one
new attempt in the other environment, after a fresh recipient check and
seal. Honor that explicit destination over cached routing. Unknown routing
keeps work pending. The separate sandbox lab path must never switch.

Today the host retries starts only when pairing authorization is
unavailable, so removing transport retries alone could lose a start.

### Rollback and release limits

Removing these tests and notes requires no data rollback. For an encrypted
release, stop old senders and drain or invalidate outstanding attempts
before switching writers. Recheck token ownership and generation at send
time on both routes. A simulated cached start still reached a fake sender
after token removal while the pair remained valid. Revocation stopped it.
The updater's write boundary protects coordinated schema changes. It
cannot retire an older writer restored independently of that transaction.

A simulated independent copy of the latest authenticated packet recovered
a redraw and refused a duplicate after restoring an older file. Restoring
both copies lost that protection. Require device-bound freshness or safe
renewal after restore. Once a protected writer commits, repair forward
with compatible readers and senders. Never roll back to readable pushes.
Require software recovery, payload fit and interaction tests for promotion.
Keep the disclosure for older writers. Device acceptance follows promotion.

### Simulator and sandbox

An isolated iOS 27.3 Simulator app requested a token-enabled local
activity. Its companion widget authenticated a synthetic AES-GCM packet
with a test key and used the existing Glance presentation model. The
expanded Dynamic Island showed the question. The compact sequence
advanced from 1 to 2. A second run showed both the updated step and
question in the expanded island. ActivityKit reported ended with sequence
3 and the final answer in the app. This does not prove a Lock Screen
render of that answer or delivery while terminated.

Neither a push-to-start token nor an activity token appeared on repeated
reads. A second build also listened for both asynchronous token updates.
The probe used a development entitlement without a real signing identity.
Absence in this test does not establish a simulator platform limitation.

[Apple's simulator procedure](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications)
still involves APNs for remote delivery. Before any external test, obtain
separate authorization, a push-enabled test bundle with a development
entitlement, a provider token authorized for its Live Activity topic and
a sandbox destination token. Use the push-to-start token for remote start
and the resulting activity token for update and end. Keep tokens out of
reports. Never reuse the installed app's identity or production credentials.

The compiled probe's simulator entitlement section contained
`aps-environment = development`, matching the phone project. The build
was ad hoc with no team identity. Check registration separately from
provider authorization. A third build also called UIKit's
`registerForRemoteNotifications()` and observed the two ActivityKit streams.
After a minute UIKit still had no success or failure callback and neither
ActivityKit token appeared. No provider key or relay was part of the probe.

Any later authorized provider test must use only
`api.sandbox.push.apple.com` and the isolated bundle's
`.push-type.liveactivity` topic. Stop on rejection. Do not use the normal
APNs sender for this test. It can switch environments on a bad token.

## Release repair · ownership

Four folder checks and the Swift target graph failed on d7590549ee.
Keep every gate unchanged. Leave MacLink untouched. Use Shared/AppGroup's
existing Catalyst-safe container for the lock, refusing a missing group.
Supply it to Glance through a directory provider generic on the Codable
content type, specialized in Shared/LifeActivity.swift for phone and
widget. This works even before app initialization. Keep the ActivityKit
attributes name, packet and Keychain format, lock and access unchanged.

Remove Glance from LifeTransport. Inject a Sendable registration closure
from LifeStore into MCPClient returning only the generation and optional
key for the existing enable, rotate and disable operations. Clients without
the provider cannot register. Bind the same isolated key implementation
in tests. No new target. Both the app and widget resolve the same lock.

Use the injected LifeSettingsActions for offer reads, confirmation and
token refresh. Observe LifeReachability’s paired Life directly so even a
replacement pairing at the same address invalidates an old offer.
Keep both row initializers unchanged and preserve cancellation, errors
and retries. Use phoneNeedsReachableAddress in both eligibility checks
and test fixtures, keeping all grant and phone checks. Verify all five
gates, synthetic confirmation, Swift enrollment and unsigned Apple builds.
No visual or stored data changes. Installed checks follow promotion.

## Windows installed pairing fixture

The offline phone passed the setup page's opaque display handle to the
gateway parser. Reproduced the null string error with a synthetic handle.
Keep the shipped setup, phone parser and all gateway assertions unchanged.
Reuse the browser's in-memory canvas and jsQR scan from #6701. Check
the exact displayed code against both the opaque response and native QR
on initial mint and renewal. Require the host key, relay, origin and phone
proof, rejecting direct-only links in this native gateway fixture. Mask
both QR types and the code on every saved setup image, including failures.
Keep credentials out of diagnostics. Test genuine synthetic QR rendering,
stale codes and malformed inputs. Verify the offline Windows job without
promotion. The separate installer check owns handle and SVG safety.

After the browser driver change, both Windows setup steps load the
test-only browser after the host has already read its environment.
Reproduced the guard refusal with the workflow command and a disposable
address. Set NODE_ENV=test only on those two steps before Bun starts,
remove the late assignment and keep the import guard intact. Recheck
the entry point and the rendered QR and masked screenshots on this driver.
