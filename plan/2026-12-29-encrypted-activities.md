# Encrypted Live Activities [BLOCKED]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/encrypted-live-activities

Keep the same words, timing, controls and pairing flow while hiding private
activity state from the relay and Apple. Baseline c19c7a41 sends the state
openly on both relay and direct APNs paths. No dedicated test iPhone has
been identified. Main feeds real phones. Only a synthetic offline experiment
and its findings may land until hardware and compatibility are proven.

## Milestones

- [x] Inventory · trace the relay, direct APNs, Android, token ownership and consumers.
- [x] Experiment · compare real start, update and end payloads with per-pair
  AES-256-GCM using synthetic ephemeral keys, random nonces and authenticated
  version, key generation, activity, sequence and event. Compare full relay
  and APNs bytes and timing. Exercise tampering, wrong device, absent key,
  replay, rotation, revocation and oversize. Never send or truncate. Reject
  old formats in the experiment. Keep shipping code and data untouched.
- [ ] Hardware · independently review a separate test build before wiring
  credentials or network. Prove Swift decoding and rendering from the shared
  device-only key after first unlock on a dedicated phone. Compare locked,
  background, force-quit and reboot start/update/end, privacy settings,
  Dynamic Island, tap actions, dismissal and latency against today's app.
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
updates. Learning it on remote start is still a hardware gate.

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

## Dedicated phone signoff

1. Use isolated test credentials, sandbox push topics, a private relay and
   synthetic pairs. Record OS, builds, pairing time and baseline screen
   captures on the same hardware. Repeat with direct Apple delivery.
2. With the phone unlocked, locked after unlock, backgrounded, OS-terminated,
   force-quit and rebooted before unlock, test both a local start and a
   remote spoken start. Check the widget and the app independently. Verify
   the app adopts the same id and returns the update token without a tap.
3. Send listening, transcription, answering, agents-only, Face ID, answered,
   failed, deleted and stale cases. Compare all words, taps, sound, priority,
   freshness, dismissal, preview settings and delivery times. Include typed
   asks, the compact and expanded Dynamic Island and the Lock Screen. Capture bytes before each hop.
4. Repeat with two phones. Swap tokens, replay an old start after restart,
   reorder updates, alter outer dates and event, revoke mid-retry, rotate,
   remove the key and re-pair. No old words may reappear. A redraw of current
   state must still work. Check that logs and both hops contain no words.
5. Exercise all eight old/new host, relay and phone combinations plus each
   direct host/phone pair. Include existing tokens and an active ask during
   upgrade and rollback. Old readers require clear fields today. Block
   cutover until the encrypted combination can remain intact through rollback
   and no pairing loses functionality. Restore the isolated test baseline.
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
  Hardware, trusted credential lifecycle and real delivery remain blocked.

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
intentional pairing, never silent reauthorization. Any additional routine
step blocks cutover. These interactions cannot be verified offline.
