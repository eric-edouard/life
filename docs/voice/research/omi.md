# Omi

Can an Omi pendant feed lifelog's page pipeline? A read-only spike, 22 Oct 2026, against Omi's open-source repository
(BasedHardware/omi, `main` at 29797760, MIT). The same day the app gained Omi support on the owner's decision below;
"What the app does" says how.

## Before any work on the Omi

Read the latest Omi firmware release notes first (GitHub releases of BasedHardware/omi, tags `Omi_CV1_v*`) and
check `storage.c`, `custody.h` and `app/lib/services/devices/ring_protocol.dart` at that tag against `Omi.swift`.

Ring custody shipped: BasedHardware/omi#20450 ("reclaim only on app ADVANCE, persist while live") merged on 8 Nov 2026
and `Omi_CV1_v3.0.24` was released on 9 Nov 2026. `OmiFirmware.custodyFixedIn` is 3.0.24: an older Omi frees on delivery,
and Life updates it itself where it can ("Vetting a new firmware" below). Checked at that tag (6 Dec 2026):

- **Only ADVANCE frees.** Delivery, the end of a read and a disconnect free nothing; there is no opt-in for that.
- **INFO is 41 bytes**: the 31 bytes of 3.0.21, then `caps` (u8, `0x0F`: app-ACK reclaim 0x01, live persist 0x02,
  idempotent ADVANCE 0x04, ring id 0x08), the contract version (u8, 1) and `ring_id` (u64, big-endian), a random id
  the ring takes anew whenever it is cleared. Both phones decode either length.
- **ADVANCE_ID** (0x15): `[0x15, ring_id u64, seq u64]` frees below `seq` only if the ring is still `ring_id`, else
  ACK status 11 and nothing is freed. Both phones send it instead of ADVANCE whenever INFO carries a ring id, naming
  the ring the read came from, and keep the link until its ACK: the firmware queues ring commands and drops them on
  disconnect. Status 11 means the ring was cleared since the read; the next INFO's new id starts a new flash life.
- **Live custody (`CUSTODY_ENABLE`, 0x14) vs legacy live persistence.** Routing is capability-driven from `INFO`:
  - **Custody firmware (`INFO` advertises `ring_id` and `OMI_CAP_LIVE_PERSIST` `0x02`, i.e., `3.0.23`, `3.0.24`,
    `3.0.26`+):** once the initial backlog drain and all `ADVANCE_ID` ACKs settle, Life stays connected, sends
    `CUSTODY_ENABLE` (`[0x14, 0x01, 0x0F]`), verifies the exact 3-byte ACK (`[0x01, 0x00, granted]` with `0x02` set),
    and only then subscribes to live audio (`19B10001`) and button (`23BA7925`). The SD ring (`INFO` → `READ` →
    `SourceStore` → `ADVANCE_ID`) remains the sole durable storage truth, triggered on `LIVE_MARK` (`0x06`), wake, or
    `SINGLE_TAP`.
  - **Legacy ring firmware (`3.0.20–3.0.22` without `0x02`):** immediately after `INFO` (before/alongside draining any
    offline SD backlog, closing the connected-unsubscribed drop window), Life allocates a disjoint `omi-live-*`
    `FlashLife`, subscribes to `19B10001` + `23BA7925`, packs live frames losslessly into 444-byte `OmiRecord`s
    (`OmiRecord.pack`), and persists them durably to `SourceStore` *before* handing them to `HeyLifeDetector`
    (preventing false "On it" on write failure). Live records never trigger SD `ADVANCE`. Any storage write failure or
    subscribe failure immediately unsubscribes and falls back to `.resting` so the Omi resumes SD-ring recording.
    Physical limit: on `3.0.20–3.0.21` firmware without `0x02`, audio is not written to SD while subscribed, so a
    dropped BLE packet (after 3 firmware retries) or mid-transfer phone crash cannot be recovered from SD.
  A record stamped while the clock was unset (after a reboot) carries uptime (bit 31): it is stored and ACKed like
  any other, with no instant on the timeline.

## Vetting a new firmware

Every Omi CV1 revision gets a path inside Life, and no screen sends anyone to Omi's app (the owner, 19 Dec 2026;
`scripts/gates/ui-copy.test.ts` checks the phone's words). His picks of that day: firmware arrives only with an app
release; 3.0.20 and 3.0.21 are never updated; what a 3.0.19 or older Omi recorded before Life is lost on its update,
with no reader for its old storage (`docs/plans/2026-12-19-pendant-firmware-updates.md`).
A CV1 is Device Information model "Omi CV 1", or an unreadable model with a 3.x revision; DevKits report 1.x or 2.x.

| Revision | What Life does |
| --- | --- |
| below 3.0.6 | Not supported: every HEX has the stock loader, and Omi offers these nothing |
| 3.0.6 to 3.0.19 | Updates it at setup; what it recorded before Life is lost, and the offer says so |
| 3.0.20 to 3.0.21 | Syncs it as it is, never updates it (its loader may not read a staged image) |
| 3.0.22 to 3.0.25 | Syncs it; a quiet update row on the Pendant screen |
| 3.0.26 | Current |

New firmware reaches users only inside an app release; Life fetches no image. A release is bundled only when:

1. It is not `blocked`, its rollout is at 100 %, and two weeks have passed with no open install-failure issue.
2. Its `minimum_firmware_required` and any `required_bootloader_sha256` are read, and any departure from them is
   written here with its reason (as for 3.0.6 to 3.0.19 above, below Omi's 3.0.22 floor, which was raised for
   3.0.21's loader alone).
3. Its storage and custody diff (`storage.c`, `custody.h`) is read against `Omi.swift`.
4. The image's SHA-256 is pinned in a test: Omi's signing key is public, so MCUboot's signature proves integrity,
   not that Omi made the image.
5. One device run passes.

From 3.0.26 the loader is readable (characteristic `19B10043`, service `19B10040`): the PR that bundles the next
release reads it and offers the update only on a hash approved in Omi's `cv1-bootloader-policy.json`.

## Verdict

Yes, with one blocker that is not ours to fix. The Omi records the same audio as the Limitless Pendant (Opus CELT,
16 kHz mono, 20 ms frames), so nothing is transcoded. Its offline ring has numbered records, a read from a number and a
command that frees everything below a number: that maps onto pages, ACK and resend. But firmware before 3.0.24
frees records by itself as soon as Bluetooth delivers them, before the phone has stored them. That breaks the rule
that only `PageSink.ackableIndex` deletes audio from a device (`AGENTS.md`). 3.0.24 ("ring custody") frees only on the
app's command; on older firmware even a read-only test deletes what it reads from the friend's pendant.

Real support is about M+M+S+S (one to two weeks of iPhone work) once the custody question is answered.

## Custody risk, accepted by the owner

"Accept the risk, properly document and warning in-app." Gone on 3.0.24; on 3.0.21 the ring frees a record once Bluetooth delivered
it, every 2 s of a read, at its end and on disconnect. The app stores each record as it arrives, through the same
fsync'd page sink as the Limitless Pendant, and keeps storing what arrived even when the link drops. Only a phone that
dies, or an app that is killed, between receiving a record and its fsync loses it, and nothing can bring it back. The
app still ACKs (ADVANCE) only what `ackableIndex` allows. On a firmware that frees only on ADVANCE the rule holds
exactly: the drain carries on across a cleared ring only while the firmware frees on delivery (below), and otherwise
starts a fresh drain, so a held or conflicting record still stops the ADVANCE. The Pendant screen warns an Omi user while
the firmware frees on delivery, and asks them to update to 3.0.24.

Life's floor is 3.0.20 (`OmiFirmware.oldestSpoken`), the first firmware with the ring protocol (INFO 0x10, READ 0x11,
ADVANCE 0x12 in `storage.c` at `Omi_CV1_v3.0.20`); it frees only on ADVANCE, and freeing on delivery came with 3.0.21's
`sync_checkpoint_advance` (`OmiFirmware.freesOnDelivery`: 3.0.21 to 3.0.23). Not yet proven on a 3.0.20 device. Omi's
update server offers 3.0.24 to almost nobody yet (19 Dec 2026), so most Omis sit on 3.0.21. Below it the drain never starts
(`DrainCoordinator`'s firmware gate): it waits for the revision on each connection, at most `replyTimeout`, and an older
or unreadable one is let go of without reconnecting until the owner updates it and taps Try again.

## What the app does

- **Finding it.** Set up scans for the model he picked (the sheet, for either) and listens 1.5 s. One heard is
  taken; several ask him which one is his, closest first (`ConnectionState.choosing`), since a drain of a neighbour's
  Omi deletes its audio. A known pendant is reconnected, never scanned for. The services on the link say which it is
  (`DeviceKind`); the app keeps the kind with the paired pendant.
- **One drain, two codecs.** `DrainCoordinator` drains both through a `DeviceCodec`: the Omi's INFO answers both the
  identity and the status query, READ from the ring's oldest number is download mode, each record rebuilt from the
  data notifications is a page at its ring number, and ADVANCE to `ackableIndex + 1` is the ACK (ADVANCE_ID with the
  ring's id on 3.0.24, so a ring cleared since INFO frees nothing). The clock goes to its
  own characteristic. Live audio is never subscribed to.
- **Letting go vs staying connected.** On all supported ring firmware (`>= 3.0.20`), Life keeps a persistent BLE link
  in the background (`CaptureStatus.isOmiLive = true`): custody firmware (`INFO` advertises `0x02` + `ring_id`) streams
  live audio for wake detection while keeping the SD ring as the sole durable store; legacy ring firmware (`3.0.20–3.0.22`
  without `0x02`) streams live audio and persists it durably to `SourceStore` in a disjoint `omi-live-*` flash life
  (the phone reserves the following offline range at the same time). For an unnamed ring, the first sequence
  after the live interval is INFO's exclusive write number. The phone keeps this boundary in `flash_lives` as
  `omi-ring-legacy:<sequence>`. A reconnect can deliver older and newer offline records in the same read.
  Each keeps its own range, so late pages cannot push live speech forward. An ACK still requires contiguous
  evidence across all ranges, excluding the live ones. A lower write number starts a new ring. On any custody/subscribe
  or storage write failure, Life unsubscribes and falls back to `.resting` so the Omi records to its SD ring.
- **Its own slot.** Records are stored raw under the source id `omi-pendant`, so the server needs nothing new: any id
  but `import:` is a Pendant's. The page decoder reads a page by its source's kind (`DeviceKind.decodePage`).
- **One pendant per phone.** Pairing an Omi moves `CaptureStore.deviceID` to `omi-pendant`, so Limitless pages not
  uploaded yet stop uploading (they stay in the archive). Pair an Omi only on a phone without a Limitless Pendant.
- **Time.** A record's stamp is a whole second, when it was written. The timeline plays records back to back from a
  run's first stamp and starts again where a stamp jumps more than a second (`AudioPage.clockStepMillis`).
- **Flash lives.** On 3.0.24 the ring id is the flash life's evidence: a new id starts a new life before anything is
  read (an Omi updated from 3.0.21 starts one too). A ring's numbers never fall, except when it is cleared and
  restarts at 0: a write number at or below the newest record the flash life holds starts a new life. When the numbers don't
  show it (a cleared ring that wrote past what the phone holds), the first record clashes at a re-used number. While
  the firmware frees on delivery the ring can't send it again, so the clashing record and the rest of the read go
  into a new flash life and the drain carries on. On custody firmware it starts a fresh drain into the new life, as
  the Pendant does. Accepted: a link that drops between the clash and the new life (one SQLite write) leaves those
  records only as `replayConflict` incident evidence.
- **Holes.** Records the ring overwrote when full, or freed before the phone stored them, never come: the timeline
  breaks there. ADVANCE never crosses them.
- **Android.** `apps/android` copies an Omi's ring the same way (clock, INFO, READ in windows from the oldest record, ADVANCE or
  ADVANCE_ID past what it fsync'd, a new life on a new ring id) and sends each record raw to the server under the Omi's own source,
  `android-omi-<its address>`. It never subscribes to live audio. The firmware writes the ring for a connected phone that doesn't
  (`transport.c`, `pusher`, the branch for no subscription) at 3.0.23, 3.0.24 and 3.0.26, so there the link is held; at 3.0.20 and
  3.0.21 that audio is dropped, so the phone lets go between copies, and what is said during a copy is lost. It writes and
  fsyncs what came about every second of a window: on firmware that frees on delivery, a phone that dies in a copy loses
  what came since (about a second) and what Bluetooth still held, never the whole window.
- **INFO can be refused.** With the SD card not mounted 5 s after INFO, the firmware answers ACK status 9
  (`STORAGE_NOT_READY`), not INFO (`storage.c`, 3.0.21 to 3.0.26). Android waited 15 s more for an INFO, the 20 s "Timed out"
  of #4635; it now asks again and then asks him to restart the Omi.
- **The light.** Pendant light and Developer tools' Pendant light off write the dim ratio (`19B10011`, one byte 0 to
  100, kept on the device; 0 is dark, `led.c`), checked at `Omi_CV1_v3.0.26` (19 Dec 2026).
- **Charging.** Beside the standard battery level (`2A19`), the settings service exposes a read/notify charging bit
  (`19B10013`, one byte: 1 charging, 0 not charging; `transport.c`, checked at `Omi_CV1_v3.0.21` and `3.0.26`). Life
  reads and subscribes to it per link, clears it on connect, disconnect and any failed or unknown read, and only trusts
  live charging on an active `.ready` link so stale, disconnected or unknown values never show as charging or unlock a
  low-battery firmware update.
- **Updating it.** The iPhone app carries Omi's 3.0.26 image (`apps/ios/Life/Pendant/Phone/OmiFirmware/`, pinned by its
  SHA-256 in a test) and uploads it over MCUmgr (Nordic's iOSMcuManagerLibrary), as Omi's app does: no download.
  Offered only to a CV1 (Device Information model "Omi CV 1", or no model read and a 3.x revision; no hardware check,
  as 3.0.2 to 3.0.9 report "Based Hardware Omi") on 3.0.6 to 3.0.19 or 3.0.22 to 3.0.25, with 30 % battery or on the
  charger, its battery read (the firmware gate reads it before it lets go, `OmiFirmwareUpdate`). First setup asks
  before the first sync, once the gate admitted or let go of it; a paired Omi gets a quiet row on the Pendant screen.
  The drain is held from the upload's start until the uploader ends or the update ends, and Life drops its own link
  or pending connect 2 s before the uploader's (Omi's `prepareDFU`) and opens none until then (Kit's
  `OmiFirmwareUpdater`). The update counts only when the revision reads 3.0.26 on a link Life opened after that; a
  restart on the old firmware may be tried once more on his tap, and after a second one an Omi on 3.0.19 or older
  can't be used, while one on 3.0.22 to 3.0.25 syncs as before. Below 3.0.6 Life can't use or update it. The Android
  app does the same with the same file (`apps/android`, `OmiUpdater`), not yet proved on an Omi. Evidence,
  checked on 19 Dec 2026 (the full table: `docs/plans/2026-12-19-pendant-firmware-updates.md`):
  - Every CV1 tag from 3.0.2 to 3.0.26 builds MCUmgr's Bluetooth DFU; its MCUboot is overwrite-only with downgrade
    prevention, so nothing reverts. The upload is confirm-only, as Omi's app and jig: a test would mean nothing.
  - 3.0.2 to 3.0.5 builds carry the stock loader (`cv1-bootloader-release-audit.md`) and Omi's own floor was 3.0.6.
  - 3.0.20 and 3.0.21 are never offered: Omi's 3.0.26 release asks for at least 3.0.22, BasedHardware/omi#28982 counts
    63 of 127 updates from 3.0.21 ending `not_installed`, and #23940 with `cv1-manufacturing-and-field-recovery.md`
    says units shipped on 3.0.21 have a loader that can't read the staged image. Those sync as they are.
  - 3.0.19 and older keep audio in LittleFS on the SD card; 3.0.20 on use a raw ring, and 3.0.26 starts an empty ring
    when it finds none, so what such an Omi recorded before can't be read after the update. The offer says so.
- **Left out.** The button, sound activity, pause and resume, live audio: the Pendant screen and Settings
  hide the controls for a paired Omi. The heartbeat ignores the Omi's link and recording, and the Pendant screen
  otherwise shows it with the Limitless Pendant's words.

## Omi, as its firmware has it

Only the current consumer pendant ("CV1", nRF5340, firmware 3.0.20 or later) is worth targeting. The DevKits and an
older firmware use other storage commands, and Omi's own app picks the protocol by firmware version.

- **Services.** Audio `19B10000-E8F2-537E-4F6C-D104768A1214` (data `…0001` notify, codec `…0002`), time sync
  `19B10030` (write epoch seconds), storage `30295780-4301-EABD-2904-2849ADFEAE43` (control `…5781`, status `…5782`),
  button `23BA7924-0000-1000-7450-346EAC492E92` (single, double, long, down, up), standard battery and device info.
- **Codec.** Opus only: 16 kHz mono, 20 ms frames, CELT, 32 kbps. The codec characteristic reads 21 on CV1. Omi's
  public protocol page stops at 20, so it is out of date.
- **Live audio.** Each notification is a 16-bit packet counter (wraps), a fragment index and bytes. No timestamp, and a
  notification that fails three times is dropped. While a phone is subscribed, audio goes live only and never to
  storage. While a phone is connected but not subscribed, audio is dropped.
- **Offline ring.** Written only while no phone is connected, and only once the phone has set the clock. A record is
  444 bytes: UTC seconds, then Opus frames packed as length and bytes. About 480 MiB, roughly 30 hours. When full it
  overwrites the oldest and counts them as dropped; it doesn't stop recording.
- **Ring commands.** INFO (read and write numbers, dropped count), READ from a number, ADVANCE (free below a number),
  CLEAR, STOP. Data arrives in notifications not aligned to records. In 3.0.21 the firmware advances on its own every
  2 s of a read, at its end and on disconnect (`storage.c`, "Ring auto-advanced").
- **Firmware 3.0.24 (ring custody).** Only the app's ADVANCE frees. It can also keep live audio in the ring while
  streaming, gives the ring a random id (so a cleared ring is a new flash life), and flags timestamps that are uptime,
  not UTC. See the first section.

## Against lifelog's pipeline

| Omi                                | lifelog                        | Fit                                             |
| ---------------------------------- | ------------------------------ | ----------------------------------------------- |
| Ring record, 64-bit number         | a page, its index              | Good: store the raw record as the page          |
| READ from a number after reconnect | resend after a disconnect      | Good: ask from the oldest page not stored       |
| ADVANCE frees below a number       | ACK frees at or below an index | Good: send `ackableIndex + 1`                   |
| 3.0.21 frees on delivery           | only `ackableIndex` deletes    | Conflict; fixed in 3.0.24                       |
| Live notifications                 | pages                          | Poor: no durable number, lossy, not in the ring |
| UTC seconds per record             | page time in ms                | Coarse: count 20 ms frames from the stamp       |
| Ring full overwrites               | Pendant flash full stops       | Different: dropped records become gaps          |

Everything after the page store is generic already: `SourceStore`, `Timeline`, `DerivedAudioWorker`, the uploader and
the server, which knows only a source id and page numbers (`PUT /sources/{id}/speech/{firstPage}`). The
Pendant-specific code is `PendantProtocol/`, `CoreBluetoothTransport`, `DrainCoordinator`, `RecordingControl`,
`SoundActivity`, the press handling and the page decoder in `AudioPipeline/SourceAudio.swift`.

## What is missing

1. **Custody (decided: accepted, above; fixed in 3.0.24).** A guest Omi on 3.0.21 loses a record if the phone dies
   between receiving and storing it; the app asks its user to update.
2. **Omi transport and drain (M).** Other UUIDs, the clock, INFO, READ, records rebuilt from the notifications, then
   ADVANCE. The transport seam assumes one control and one data characteristic, so widen it; don't fork
   `DrainCoordinator`.
3. **Record decoder (S).** Split the packed frames; the page decoder picks by source kind.
4. **Timing (M).** A record has a 1 s UTC stamp and no uptime. Place frames 20 ms apart from a run's first stamp and
   re-anchor when a stamp jumps (the mic sleeps in silence). Omi needs its own clock anchor.
5. **Flash lives (done).** On 3.0.21 a new life is read from INFO numbers that don't match the receipts; 3.0.24's ring
   id makes it exact.
6. **Live audio (skip).** On 3.0.21 the phone stays disconnected while the Omi records and connects only to drain. The
   button and sound activity are lost between drains.
7. **Server and screens (S).** A new source id is enough for audio. The heartbeat and the Pendant screen assume one
   Limitless device and should ignore the Omi.
8. **Battery and button (checked against `Omi_CV1_v3.0.26`).** Standard battery service (`2A19`); button service
   `23BA7924-0000-1000-7450-346EAC492E92` with data characteristic `23BA7925-0000-1000-7450-346EAC492E92`
   (`button.c:40-56,91-121`):
   - `SINGLE_TAP` notifies only while a BLE connection is active (`if (conn != NULL) bt_gatt_notify(...)`) with an
     8-byte payload (`int[2]` little-endian, first word `1`): no device timestamp, no press counter, and no ring
     persistence.
   - On custody firmware (`>= 3.0.24`), Life subscribes to `23BA7925` once `CUSTODY_ENABLE` succeeds, stamps
     `SINGLE_TAP` with the phone clock, routes it through `shortPresses` / `Uploader.notePress`, and triggers an
     immediate ring drain. Legacy `< 3.0.24` Omis keep disconnecting between drains and do not subscribe to the button.
     There is no start or stop recording command.

The friend's own Omi app must not drain the pendant at the same time: on 3.0.21 each read frees for everyone, and on
3.0.24 its ADVANCE frees what Life hasn't read.

## Sources

- Firmware: `omi/firmware/omi/src/lib/core/{transport,storage,custody,button,codec,config}.*`, `src/sd_card.c`,
  `omi.conf` (custody read at `Omi_CV1_v3.0.24`).
- Omi's app: `app/lib/services/devices/ring_protocol.dart`, `connectors/omi_connection.dart`.
- BasedHardware/omi#7216 (ring buffer, merged 28 Jun 2026) and BasedHardware/omi#20450 (custody, merged 8 Nov 2026,
  released in `Omi_CV1_v3.0.24`).
- lifelog: `docs/voice/pendant.md`, `PageSink.swift`, `Capture/`, `AudioPipeline/SourceAudio.swift`, `Upload/`.
