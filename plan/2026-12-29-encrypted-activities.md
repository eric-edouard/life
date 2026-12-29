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
