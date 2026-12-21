import CaptureTypes
import Foundation
import PendantProtocol
import SourceStore
import Synchronization
import Testing

@testable import Capture

/// A coordinator draining a simulated Omi into a real source store. Its records are pages at their ring numbers.
private struct OmiHarness {
    let fake: FakeOmiTransport
    let sink = TestSink()
    let coordinator: DrainCoordinator
    let clock = TestClock()

    /// A download ends at the record its read began with as the newest, so no timeout needs to fire: like `Harness`,
    /// they are out of a loaded Mac's reach.
    init(
        capacity: UInt64 = 10_000, freesOnDelivery: Bool = true, custody: Bool = false, ackBatchSize: Int = 25,
        timing: CaptureConfiguration? = nil,
        legacyLive: Bool = false,
        onLiveAudioPage: (@Sendable (StoredAudioPage) -> Void)? = nil
    ) {
        fake = FakeOmiTransport(
            capacity: capacity, freesOnDelivery: freesOnDelivery, custody: custody,
            failLiveStreamingSubscribe: !custody && !legacyLive)
        let clock = clock
        coordinator = DrainCoordinator(
            transport: fake, sink: sink, deviceID: { _ in Harness.deviceID },
            configuration: timing
                ?? CaptureConfiguration(
                    ackPolicy: .acknowledge, ackBatchSize: ackBatchSize, replyTimeout: Harness.timeout,
                    handshakeTimeout: Harness.timeout, pageIdleTimeout: Harness.timeout, resyncInterval: .seconds(3600)),
            now: { clock.date }, clock: clock, isLowPowerModeEnabled: { false },
            onLiveAudioPage: onLiveAudioPage)
    }

    func run(_ body: () async throws -> Void) async rethrows {
        let coordinator = coordinator
        let runner = Task { await coordinator.run() }
        defer { runner.cancel() }
        await coordinator.reconnect()
        try await body()
    }

    /// The drain settled and the phone let go of the Omi.
    func rested() async -> Bool {
        await eventually {
            let status = await coordinator.status
            guard case .resting = status.connection else { return false }
            return status.sync.isCaughtUp
        }
    }

    /// The custody Omi finished its drain, negotiated live custody, and stayed connected.
    func isLive() async -> Bool {
        await eventually {
            let status = await coordinator.status
            guard case .ready = status.connection, status.isOmiLive else { return false }
            return status.sync.isCaughtUp
        }
    }

    /// Where each ADVANCE or ADVANCE_ID freed below.
    var advances: [UInt64] {
        get async {
            await fake.commands.compactMap {
                switch $0 {
                case .advance(let to), .advanceID(_, let to): to
                default: nil
                }
            }
        }
    }

    var reads: [UInt64] {
        get async { await fake.commands.compactMap { if case .read(let from, _) = $0 { from } else { nil } } }
    }

    /// Store indices of every page held, in the Omi's own ring numbers for the current flash life.
    var stored: [UInt64] {
        get async {
            let base = await sink.base
            return await sink.pages.map(\.key.index).filter { $0 >= base }.map { $0 - base }
        }
    }
}

@Suite(.timeLimit(.minutes(1))) struct OmiDrain {
    @Test func slowStorageNeverStopsOrReconnectsBetweenLegacyWindows() async throws {
        let harness = OmiHarness()
        await harness.fake.record(601)
        await harness.sink.holdPersists()
        await harness.run {
            #expect(await eventually { await harness.sink.waitingPersists > 0 })
            #expect(await eventually { await harness.coordinator.omiWindow?.outcome == .complete })
            #expect(await harness.reads == [0])
            #expect(await harness.advances.isEmpty)
            await harness.sink.releasePersists()
            #expect(await harness.rested())
        }
        #expect(await harness.stored == Array(0..<601))
        #expect(await harness.fake.connectionCount == 1)
        #expect(await harness.reads == Array(stride(from: UInt64(0), to: 601, by: 36)))
        #expect(await harness.fake.commands.contains(.read(from: 576, count: 25)))
        #expect(!(await harness.fake.commands.contains(.stop)))
        #expect(await harness.coordinator.status.omiTransfer.completed == 17)
        #expect(await harness.coordinator.status.omiTransfer.interrupted == 0)
    }

    @Test func onlyAWholeMatchingLegacyWindowCompletes() {
        let begin = OmiNotification.readBegin(start: 10, count: 1)
        let done = OmiNotification.done(status: 0, next: 11)
        let data = OmiNotification.data(Data(count: OmiRecord.size))
        for events in [
            [begin, done], [begin, data, .done(status: 0, next: 12)], [data, done],
            [.readBegin(start: 9, count: 1)], [begin, .data(Data(count: OmiRecord.size + 1))],
            [begin, data, .done(status: 7, next: 11)],
        ] {
            var window = OmiWindow(start: 10, limit: 11)
            for event in events { _ = window.accept(event) }
            guard case .failed = window.outcome else { Issue.record("Invalid window accepted"); return }
        }
        #expect(OmiCommand.read(from: 10, count: 36).bytes == Data([17, 0, 0, 0, 0, 0, 0, 0, 10, 0, 0, 0, 36]))
    }

    @Test func storageCanRemountBeforeTheFirstAnswer() async {
        let harness = OmiHarness(timing: .init(ackPolicy: .acknowledge))
        await harness.fake.setStorageReady(false)
        await harness.fake.record(4)
        await harness.run {
            #expect(await eventually { await harness.fake.commands.contains(.info) })
            #expect(await eventually { harness.clock.hasTimer(dueIn: .seconds(10)...(.seconds(10)), atLeast: 2) })
            await harness.clock.advance(by: .seconds(5))
            await harness.fake.setStorageReady(true)
            #expect(await harness.rested())
            #expect(await harness.stored.sorted() == [0, 1, 2, 3])
        }
    }

    @Test(arguments: [true, false]) func onlyAnOpenScreenResumesAPartialRead(keepWatching: Bool) async {
        let harness = OmiHarness(
            timing: .init(ackPolicy: .acknowledge, replyTimeout: .seconds(60), pageIdleTimeout: .seconds(1)))
        await harness.fake.record(40)
        await harness.fake.holdRead(afterRecords: 12)
        await harness.run {
            #expect(await eventually { await harness.stored.count == 12 })
            let watching = Task { await harness.coordinator.watchLive() }
            defer { watching.cancel() }
            #expect(await eventually { harness.clock.hasTimer(dueIn: .seconds(5)...(.seconds(5))) })
            // Two idle observations, one with progress then one without.
            for _ in 0..<2 {
                #expect(await eventually { harness.clock.hasTimer(dueIn: .seconds(1)...(.seconds(1))) })
                await harness.clock.advance(by: .seconds(1))
            }
            #expect(
                await eventually {
                    let status = await harness.coordinator.status
                    guard case .resting = status.connection else { return false }
                    return status.sync == .failed(.incomplete(missingFrom: 12))
                })
            #expect(await harness.coordinator.status.omiTransfer.lastInterruption == .idle)
            // The first live poll sees a partial read. Don't run the new read's idle timer while it starts.
            await harness.clock.advance(by: .seconds(3))
            #expect(await eventually { harness.clock.hasTimer(dueIn: .seconds(5)...(.seconds(5))) })
            #expect(await harness.reads == [0])
            if !keepWatching {
                watching.cancel()
                await watching.value
                await harness.clock.advance(by: .seconds(30))
                #expect(await harness.reads == [0])
                return
            }
            await harness.clock.advance(by: .seconds(5))
            #expect(await harness.rested())
            #expect(await harness.stored.sorted() == Array(UInt64(0)..<40))
            await harness.clock.advance(by: .seconds(30))
            #expect(await harness.reads == [0, 12])
        }
    }

    @Test func aStuckReadDoesNotReconnectContinuously() async {
        let harness = OmiHarness(
            timing: .init(ackPolicy: .acknowledge, replyTimeout: .seconds(60), pageIdleTimeout: .seconds(1)))
        await harness.fake.record(40)
        await harness.fake.holdRead(afterRecords: 0)
        await harness.run {
            #expect(await eventually { await harness.reads == [0] })
            let watching = Task { await harness.coordinator.watchLive() }
            defer { watching.cancel() }
            #expect(await eventually { harness.clock.hasTimer(dueIn: .seconds(5)...(.seconds(5))) })
            #expect(
                await harness.clock.eventuallyAfter(.seconds(1)) {
                    if case .resting = await harness.coordinator.status.connection { return true }
                    return false
                })
            await harness.fake.holdRead(afterRecords: 0)
            #expect(await harness.clock.eventuallyAfter(.seconds(1)) { await harness.reads.count == 2 })
            #expect(
                await harness.clock.eventuallyAfter(.seconds(1)) {
                    if case .resting = await harness.coordinator.status.connection { return true }
                    return false
                })
            for _ in 0..<4 {
                #expect(await eventually { harness.clock.hasTimer(dueIn: .zero ... .seconds(5)) })
                await harness.clock.advance(by: .seconds(5))
            }
            #expect(await harness.reads == [0, 0])
            #expect(await harness.advances.isEmpty)
            await harness.coordinator.syncNow()
            #expect(await harness.rested())
            #expect(await harness.stored.count == 40)
        }
    }

    /// Pendant light off (Developer tools): one byte on the dim ratio, 0 dark, a level as is.
    @Test func setsTheLightOnTheDimRatio() async {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.holdAdvances()
        await harness.fake.record(30)
        await harness.run {
            #expect(await eventually { await harness.fake.waitingAdvances > 0 }, "connected, mid-drain")
            #expect(await harness.coordinator.setLightBrightness(.off))
            #expect(await harness.coordinator.setLightBrightness(.low))
            #expect(await harness.fake.lightLevels == [0, 35])
            await harness.fake.releaseAdvances()
        }
    }

    /// Older firmware has no dim ratio: the light is refused and the drain goes on untouched.
    @Test func noDimRatioLeavesTheDrainAlone() async {
        let harness = OmiHarness()
        await harness.fake.setHasLight(false)
        await harness.fake.record(30)
        await harness.run {
            #expect(await !harness.coordinator.setLightBrightness(.off))
            #expect(await harness.rested())
        }
        #expect(await harness.stored == Array(0..<30))
        #expect(await harness.fake.lightLevels.isEmpty)
    }

    @Test func storesRecordsSplitAcrossNotificationsThenLetsGo() async throws {
        let harness = OmiHarness()
        await harness.fake.record(60)
        await harness.run {
            #expect(await harness.rested())
        }
        #expect(await harness.stored == Array(0..<60))
        #expect(await harness.advances.last == 60, "ADVANCE frees below the number: one past the last stored")
        #expect(await harness.fake.ring.isEmpty)
        #expect(await harness.fake.clockSets == 1)
        #expect(try await harness.sink.store.clockSyncs(deviceID: Harness.deviceID).isEmpty, "no uptime to anchor")
        let status = await harness.coordinator.status
        #expect(status.deviceKind == .omi)
        #expect(status.firmwareRevision == "3.0.21")
        let first = try #require(await harness.sink.page(at: 0))
        #expect(first.payload.count == OmiRecord.size)
        #expect(first.deviceTimeMillis % 1000 == 0, "a whole UTC second")
    }

    /// Charging status (`19B10013`) updates live on a connection, clears on an unreadable/malformed refresh without
    /// reconnecting, and clears on disconnect so a resting Omi never retains a stale charger flag.
    @Test func readsChargingStatusAndClearsOnUnreadableAndDisconnect() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.setCustodyEnableBehavior(.reject(status: 6))
        await harness.fake.holdAdvances()
        await harness.fake.setBattery(1)
        await harness.fake.setCharging(true)
        await harness.fake.record(30)
        await harness.run {
            #expect(await eventually { await harness.fake.waitingAdvances > 0 }, "connected, mid-drain")
            #expect(await harness.coordinator.status.charging?.value == .charging)

            // Same connection: 1 -> unreadable/malformed clears the prior positive reading immediately.
            await harness.fake.setCharging(nil)
            #expect(await eventually { await harness.coordinator.status.charging == nil })

            // Same connection: explicit 0 reports confirmed not charging.
            await harness.fake.setCharging(false)
            #expect(await eventually { await harness.coordinator.status.charging?.value == .notCharging })

            // Same connection back to 1, then finish drain and disconnect: resting clears charging.
            await harness.fake.setCharging(true)
            #expect(await eventually { await harness.coordinator.status.charging?.value == .charging })
            await harness.fake.releaseAdvances()
            #expect(await harness.rested())
            #expect(await harness.coordinator.status.charging == nil)
        }
    }

    @Test func aSyncConnectsAgainAndReadsOnlyWhatIsNew() async throws {
        let harness = OmiHarness()
        await harness.fake.record(10)
        await harness.run {
            #expect(await harness.rested())
            await harness.fake.record(5)
            await harness.coordinator.syncNow()
            #expect(await eventually { await harness.stored.count == 15 })
            #expect(await harness.rested())
        }
        #expect(await harness.fake.connectionCount == 2)
        #expect(await harness.reads == [0, 10])
        #expect(await harness.sink.duplicates == 0)
    }

    @Test func resumesFromTheRingsNumberAfterADroppedLink() async throws {
        // The fix: only ADVANCE frees. The link drops mid-read; the reconnect reads from the oldest record not
        // advanced past, re-sending the ones stored since, which dedupe.
        let harness = OmiHarness(freesOnDelivery: false, ackBatchSize: 10)
        await harness.fake.record(100)
        await harness.fake.dropLink(afterSendingRecords: 35)
        await harness.run {
            #expect(await harness.rested())
        }
        #expect(await harness.stored == Array(0..<100))
        // The second read starts where the last ADVANCE before it left the ring.
        var resumeFrom: UInt64 = 0
        var reads: [UInt64] = []
        for command in await harness.fake.commands {
            switch command {
            case .advance(let to) where reads.count < 2: resumeFrom = to
            case .read(let from, _): reads.append(from)
            default: break
            }
        }
        #expect(reads.prefix(2) == [0, resumeFrom] && resumeFrom <= 35, "\(reads)")
        #expect(Array(reads.dropFirst()) == Array(stride(from: resumeFrom, to: 100, by: 36)))
        let advances = await harness.advances
        #expect(advances == advances.sorted() && advances.last == 100)
        #expect(await harness.fake.ring.isEmpty)
    }

    @Test func anOmisInfoFeedsTheBacklogAndALongDrainKeepsItRecent() async throws {
        // What is left on an Omi is known and measured, like a Limitless Pendant's: the first-sync bar reads it.
        let harness = OmiHarness()
        await harness.fake.record(60)
        await harness.run {
            #expect(await harness.rested())
        }
        let coordinator = harness.coordinator
        let after = try #require(await coordinator.status.backlog)
        #expect(after.value.pages == 0)
        #expect(after.value.estimatedDuration != nil, "measured from the records it stored")
        let perPage = try #require(await coordinator.secondsPerPage)
        // Within `backlogRefresh` nothing moves, so screens don't wake on every page.
        await coordinator.refreshBacklog(DrainProgress(expected: 100, received: 40, settled: 40))
        #expect(await coordinator.status.backlog == after)
        await harness.clock.advance(by: .seconds(DrainCoordinator.backlogRefresh))
        await coordinator.refreshBacklog(DrainProgress(expected: 100, received: 40, settled: 40))
        let refreshed = try #require(await coordinator.status.backlog)
        #expect(refreshed.value.pages == 60 && refreshed.at == harness.clock.date)
        #expect(refreshed.value.estimatedDuration == .seconds(perPage * 60))
        #expect(refreshed.value.savedPage == after.value.savedPage, "what the uploader may send stays the drain's")
    }

    @Test func onReleasedFirmwareTheRingFreesWhatItDelivered() async throws {
        // 3.0.21: the ring frees on delivery. A drop mid-read resumes after what was delivered, and nothing the
        // phone stored is asked for again. A record delivered but not stored would be gone: the custody risk.
        let harness = OmiHarness(freesOnDelivery: true)
        await harness.fake.record(100)
        await harness.fake.dropLink(afterSendingRecords: 35)
        await harness.run {
            #expect(await harness.rested())
        }
        #expect(await harness.stored == Array(0..<100))
        #expect(await harness.coordinator.status.omiTransfer.lastInterruption == .linkLost)
        let reads = await harness.reads
        #expect(reads.first == 0 && reads.last.map { $0 >= 35 } == true, "\(reads)")
    }

    @Test func onCustodyFirmwareTheAckNamesTheRing() async throws {
        // 3.0.24: INFO carries the ring's id, so every ACK is ADVANCE_ID with it, never a bare ADVANCE.
        let harness = OmiHarness(custody: true, ackBatchSize: 10)
        await harness.fake.record(30)
        await harness.run {
            #expect(await harness.isLive())
        }
        #expect(await harness.stored == Array(0..<30))
        let ring = await harness.fake.ringID
        let commands = await harness.fake.commands
        #expect(!commands.contains { if case .advance = $0 { true } else { false } })
        #expect(commands.contains(.advanceID(ringID: ring, to: 30)))
        #expect(await harness.fake.ring.isEmpty)
        #expect(await harness.coordinator.status.firmwareRevision == "3.0.24")
    }

    @Test func onCustodyFirmwareANewRingIDIsANewFlashLife() async throws {
        // A cleared ring writes past what the phone holds, so the numbers don't tell; its new id does, before anything
        // is read: no clash, no incident, and the ACK names the new ring.
        let harness = OmiHarness(custody: true)
        await harness.fake.record(10)
        await harness.run {
            #expect(await harness.isLive())
            await harness.fake.clear()
            await harness.fake.record(15)
            await harness.coordinator.syncNow()
            #expect(await eventually { await harness.stored == Array(0..<15) })
            #expect(await harness.isLive())
        }
        #expect(await harness.sink.lives.count == 2)
        #expect(await harness.sink.pages.count == 25)
        #expect(try await harness.sink.store.incidents().isEmpty, "found from the ring id, not from a clash")
        let ring = await harness.fake.ringID
        let last = await harness.fake.commands.last { if case .advanceID = $0 { true } else { false } }
        #expect(last == .advanceID(ringID: ring, to: 15))
        #expect(await harness.fake.ring.isEmpty)
    }

    @Test func exerciseGetsItsFullIntervalEvenIfPreparationWasSlow() async throws {
        let harness = OmiHarness()
        await harness.fake.record(3)
        try await harness.run {
            #expect(await harness.rested())
            let status = await harness.coordinator.status
            let exercise = try #require(
                VoiceExercise(
                    status: status, paired: status.connection.peripheral, kind: .omi, syncedSince: .distantPast))
            await harness.clock.advance(by: .seconds(25))
            #expect(await harness.coordinator.beginExercise(exercise))
            await harness.clock.advance(by: .seconds(23))
            await harness.coordinator.syncIfDue()
            #expect(await harness.coordinator.status.connection == status.connection)
            #expect(await harness.coordinator.status.linksUp == status.linksUp)
        }
    }

    @Test func automaticSyncProtectsRecordingAfterTheLastAdvance() async {
        let harness = OmiHarness(custody: true)
        await harness.fake.setCustodyEnableBehavior(.reject(status: 6))
        await harness.fake.holdAdvances()
        await harness.fake.record(30)
        await harness.run {
            #expect(await eventually { await harness.fake.waitingAdvances > 0 })
            await harness.clock.advance(by: .seconds(32))
            await harness.fake.releaseAdvances()
            #expect(await harness.rested())
            let links = await harness.coordinator.status.linksUp
            await harness.fake.record(5)
            let watching = Task { await harness.coordinator.watchLive() }
            defer { watching.cancel() }
            #expect(await eventually { harness.clock.hasTimer(dueIn: .seconds(5)...(.seconds(5))) })
            await harness.clock.advance(by: .seconds(25))
            await harness.coordinator.syncIfDue()
            #expect(await harness.coordinator.status.linksUp == links)
            #expect(await eventually { harness.clock.hasTimer(dueIn: .seconds(5)...(.seconds(5))) })
            await harness.clock.advance(by: .seconds(5))
            #expect(await eventually { await harness.stored.count == 35 })
            #expect(await harness.rested())
            #expect(await harness.coordinator.status.linksUp == links + 1)
            await harness.fake.record(3)
            await harness.coordinator.syncNow()
            #expect(await eventually { await harness.stored.count == 38 })
        }
    }

    @Test func onCustodyFirmwareTheLinkWaitsForTheAdvancesAnswer() async throws {
        // 3.0.24 queues ADVANCE_ID and drops it on disconnect: a phone letting go once the write returned would free
        // nothing. It waits for the ACK.
        let harness = OmiHarness(custody: true)
        await harness.fake.record(30)
        await harness.fake.holdAdvances()
        await harness.run {
            #expect(await eventually { await harness.fake.waitingAdvances > 0 })
            if case .resting = await harness.coordinator.status.connection {
                Issue.record("let go before ADVANCE_ID answered")
            }
            #expect(!(await harness.fake.ring.isEmpty))
            await harness.fake.releaseAdvances()
            #expect(await harness.isLive())
        }
        #expect(await harness.fake.ring.isEmpty)
        #expect(await harness.coordinator.status.lastAcknowledgedIndex == 29)
    }

    @Test func onCustodyFirmwareARefusedAdvanceIsARingChange() async throws {
        // The ring is cleared between the read and its ADVANCE_ID: status 11, nothing freed or counted as ACKed. The
        // next sync's INFO names the new ring, which gets a flash life of its own.
        let harness = OmiHarness(custody: true)
        await harness.fake.record(10)
        await harness.fake.clearBeforeNextAdvance()
        await harness.run {
            #expect(await harness.isLive())
            #expect(await harness.coordinator.status.lastAcknowledgedIndex == nil)
            await harness.fake.record(4)
            await harness.coordinator.syncNow()
            #expect(await eventually { await harness.sink.lives.count == 2 })
            #expect(await eventually { await harness.stored == Array(0..<4) })
            #expect(await harness.isLive())
        }
        #expect(await harness.sink.pages.count == 14)
        #expect(await harness.fake.ring.isEmpty)
    }

    @Test func onCustodyFirmwareUptimeStampedRecordsStoreAndAdvance() async throws {
        // A reboot leaves the clock unset: 3.0.24 stamps seconds since boot. Those records are audio like any other,
        // so they must not hold the ACK back.
        let harness = OmiHarness(custody: true)
        await harness.fake.record(5)
        await harness.fake.record(5, uptimeStamped: true)
        await harness.fake.record(5)
        await harness.run {
            #expect(await harness.isLive())
        }
        #expect(await harness.stored == Array(0..<15))
        #expect(await harness.advances.last == 15)
        #expect(await harness.fake.ring.isEmpty)
        #expect(try await harness.sink.store.incidents().isEmpty)
    }

    @Test func theAckNamesTheRingTheReadCameFrom() throws {
        // A status refresh mid-drain may report another ring: the ACK still names the one the records came from, so a
        // cleared ring refuses it instead of freeing records the phone never read.
        var codec = OmiCodec()
        func info(_ ringID: UInt64) -> Data {
            OmiNotification.info(
                OmiRingInfo(
                    read: 0, write: 9, capacity: 99, custody: OmiCustody(caps: 0x0F, version: 1, ringID: ringID))
            ).encoded
        }
        _ = codec.encode(.getDeviceStatus)
        _ = try codec.decode(info(1))
        _ = codec.encode(.setDownloadMode(.download))
        _ = codec.encode(.getDeviceStatus)
        _ = try codec.decode(info(2))
        let encoded = codec.encode(.acknowledge(throughIndex: 4))
        let ack = try #require(encoded)
        #expect(ack.writes.map(\.1) == [OmiCommand.advanceID(ringID: 1, to: 5).bytes])
        #expect(codec.awaitsAcknowledgeReply)
        let answer = try codec.decode(OmiNotification.ack(status: 11).encoded)
        #expect(answer.first?.response?.requestID == ack.requestID)
        #expect(answer.first?.response?.failure != nil)
    }

    @Test func neverAdvancesPastWhatIsNotStored() async throws {
        let harness = OmiHarness(freesOnDelivery: false, ackBatchSize: 1)
        await harness.fake.record(20)
        await harness.sink.failPersists(CocoaError(.fileWriteOutOfSpace))
        await harness.run {
            #expect(
                await eventually {
                    if case .failed(.storage) = await harness.coordinator.status.sync { true } else { false }
                })
            #expect(
                await eventually {
                    if case .resting = await harness.coordinator.status.connection { true } else { false }
                })
        }
        #expect(await harness.advances.isEmpty)
        #expect(await harness.fake.ring.count == 20, "the fix keeps them for the next drain")
    }

    @Test func recordsTheRingOverwroteBecomeAHole() async throws {
        // The ring holds 20. The phone has 0..<10; 30 more overwrite 10..<20 before it connects again.
        let harness = OmiHarness(capacity: 20)
        await harness.fake.record(10)
        await harness.run {
            #expect(await harness.rested())
            await harness.fake.record(30)
            #expect(await harness.fake.dropped == 10)
            await harness.coordinator.syncNow()
            #expect(await eventually { await harness.stored.count == 30 })
            #expect(await harness.rested())
        }
        #expect(await harness.stored == Array(0..<10) + Array(20..<40))
        #expect(await harness.reads == [0, 20])
        #expect(await harness.advances.allSatisfy { $0 <= 10 || $0 > 20 }, "never across the hole")
        #expect(await harness.sink.lives.count == 1, "the same ring")
    }

    @Test func aClearedRingStartsANewFlashLife() async throws {
        let harness = OmiHarness()
        await harness.fake.record(10)
        await harness.run {
            #expect(await harness.rested())
            await harness.fake.clear()
            await harness.fake.record(4)
            await harness.coordinator.syncNow()
            #expect(await eventually { await harness.sink.lives.count == 2 })
            #expect(await eventually { await harness.stored == Array(0..<4) })
            #expect(await harness.rested())
        }
        #expect(await harness.sink.pages.count == 14, "the first ring's records stay in their own life")
        #expect(try await harness.sink.store.incidents().isEmpty, "found from the numbers, not from a clash")
    }

    @Test func aClearedRingWithMoreRecordsThanThePhoneHeldLosesNothing() async throws {
        // The numbers don't give it away (the ring writes past what the phone holds), so record 0 clashes. On 3.0.21
        // the ring freed it on delivery: the drain carries on into a new flash life instead of reading again.
        let harness = OmiHarness(freesOnDelivery: true)
        await harness.fake.record(10)
        await harness.run {
            #expect(await harness.rested())
            await harness.fake.clear()
            await harness.fake.record(15)
            await harness.coordinator.syncNow()
            #expect(await eventually { await harness.stored == Array(0..<15) })
            #expect(await harness.rested())
        }
        #expect(await harness.sink.lives.count == 2)
        #expect(await harness.sink.pages.count == 25)
        #expect(await harness.fake.ring.isEmpty)
        #expect(await harness.advances.last == 15)
    }

    @Test func aClearedRingBelowAHighFirstLifeIsNewToo() async throws {
        // A friend's Omi the Omi app drained first: the app's first life starts at 500. Cleared, it writes 0..<15,
        // below anything the life holds, so nothing clashes: only the numbers tell.
        let harness = OmiHarness()
        await harness.fake.record(500)
        await harness.fake.drainedByAnotherApp()
        await harness.fake.record(10)
        await harness.run {
            #expect(await harness.rested())
            await harness.fake.clear()
            await harness.fake.record(15)
            await harness.coordinator.syncNow()
            #expect(await eventually { await harness.sink.lives.count == 2 })
            #expect(await eventually { await harness.stored == Array(0..<15) })
            #expect(await harness.rested())
        }
        #expect(await harness.sink.pages.count == 25)
        #expect(try await harness.sink.store.incidents().isEmpty)
    }

    @Test func aNewLifeThatFailsToStartInAStatusLetsGo() async throws {
        let harness = OmiHarness()
        await harness.fake.record(10)
        await harness.run {
            #expect(await harness.rested())
            await harness.fake.clear()
            await harness.fake.record(4)
            await harness.sink.failNewLives(CocoaError(.fileWriteOutOfSpace))
            await harness.coordinator.syncNow()
            #expect(await harness.failedAndRested())
        }
        #expect(await harness.fake.ring.count == 4, "nothing was read")
    }

    @Test func aCarryWhoseNewLifeFailsToStartLetsGo() async throws {
        // 15 records past the 10 the phone holds: the numbers don't tell, record 0 clashes, and the carry's new life
        // fails. The storage failure path ends the drain and lets go, instead of a drain left half done.
        let harness = OmiHarness(freesOnDelivery: false)
        await harness.fake.record(10)
        await harness.run {
            #expect(await harness.rested())
            await harness.fake.clear()
            await harness.fake.record(15)
            await harness.sink.failNewLives(CocoaError(.fileWriteOutOfSpace))
            await harness.coordinator.syncNow()
            #expect(await harness.failedAndRested())
        }
        #expect(await harness.advances.allSatisfy { $0 <= 10 }, "nothing of the new ring was ADVANCEd")
        #expect(await harness.fake.ring.count == 15)
    }
}

extension OmiHarness {
    /// A storage failure ended the drain and the phone let go of the Omi.
    fileprivate func failedAndRested() async -> Bool {
        await eventually {
            let status = await coordinator.status
            guard case .resting = status.connection, case .failed(.storage) = status.sync else { return false }
            return true
        }
    }
}

/// The firmware gate: an Omi older than 3.0.20 never answers INFO, so nothing is sent to it (no clock, no INFO, no read,
/// no ack) until its revision is read on this connection, and an older or unread one is let go of until Try again.
@Suite(.timeLimit(.minutes(1))) struct OmiFirmwareGate {
    @Test(arguments: ["3.0.19", "2.9"]) func neverDrainsFirmwareTooOld(revision: String) async throws {
        let harness = OmiHarness()
        await harness.fake.reportFirmware(revision)
        await harness.fake.record(20)
        await harness.run {
            #expect(await harness.isLetGo())
            // Past every timer a connection sets: still let go, never connected again.
            await harness.clock.advance(by: .seconds(3600))
            await harness.coordinator.syncNow()
            #expect(await harness.isLetGo())
        }
        #expect(await harness.fake.connectionCount == 1, "no reconnect loop")
        #expect(await harness.fake.commands.isEmpty)
        #expect(await harness.fake.clockSets == 0)
        #expect(await harness.fake.ring.count == 20)
        #expect(await harness.sink.pages.isEmpty)
        let status = await harness.coordinator.status
        #expect(status.deviceKind == .omi && status.firmwareRevision == revision, "what the screen names")
    }

    @Test func anUnreadRevisionFailsClosedAfterItsWait() async throws {
        let harness = OmiHarness()
        await harness.fake.reportFirmware(nil)
        await harness.fake.record(20)
        await harness.run {
            #expect(await eventually { await harness.coordinator.session != nil })
            #expect(await harness.fake.commands.isEmpty, "nothing is sent while the revision is awaited")
            #expect(await harness.fake.clockSets == 0)
            #expect(
                await harness.clock.eventuallyAfter(.seconds(5)) {
                    if case .busyElsewhere = await harness.coordinator.status.connection { true } else { false }
                })
            #expect(await harness.isLetGo())
        }
        #expect(await harness.fake.connectionCount == 1)
        #expect(await harness.fake.commands.isEmpty)
        #expect(await harness.coordinator.status.firmwareRevision == nil)
    }

    /// 3.0.20 frees only on ADVANCE, 3.0.21 to 3.0.23 on delivery (the carry path), 3.0.24 on with ring custody.
    @Test(arguments: [("3.0.20", false, false), ("3.0.21", true, false), ("3.0.26", false, true)])
    func drainsFirmwareLifeSpeaks(revision: String, freesOnDelivery: Bool, custody: Bool) async throws {
        let harness = OmiHarness(freesOnDelivery: freesOnDelivery, custody: custody)
        await harness.fake.reportFirmware(revision)
        await harness.fake.record(20)
        await harness.run {
            #expect(custody ? await harness.isLive() : await harness.rested())
        }
        #expect(await harness.stored == Array(0..<20))
        #expect(await harness.fake.commands.first == .info)
        #expect(await harness.fake.ring.isEmpty)
        #expect(await harness.coordinator.status.firmwareRevision == revision)
        #expect(await harness.coordinator.carriesDrainIntoNewLife(.omi) == freesOnDelivery)
    }

    @Test func aRevisionFromAnEarlierLinkNeverCounts() async throws {
        let harness = OmiHarness()
        await harness.fake.record(10)
        await harness.run {
            #expect(await harness.rested())
            await harness.fake.reportFirmware(nil, model: nil)
            await harness.fake.record(5)
            await harness.coordinator.syncNow()
            #expect(await eventually { await harness.fake.connectionCount == 2 })
            #expect(
                await harness.clock.eventuallyAfter(.seconds(5)) {
                    if case .busyElsewhere = await harness.coordinator.status.connection { true } else { false }
                })
        }
        #expect(await harness.reads == [0], "nothing read on the link with no revision")
        #expect(await harness.coordinator.status.firmwareRevision == nil, "the screen says none was read")
        #expect(await harness.coordinator.status.modelNumber == nil, "nor the model of an earlier link")
    }

    @Test func tryAgainRechecksTheFirmware() async throws {
        let harness = OmiHarness()
        await harness.fake.reportFirmware("3.0.19")
        await harness.fake.record(20)
        await harness.run {
            #expect(await harness.isLetGo())
            // A revision left from the last connection never counts: the update is read afresh.
            await harness.fake.reportFirmware("3.0.21")
            await harness.coordinator.reconnect(to: harness.fake.id)
            #expect(await harness.rested())
        }
        #expect(await harness.fake.connectionCount == 2)
        #expect(await harness.stored == Array(0..<20))
        #expect(await harness.coordinator.status.firmwareRevision == "3.0.21")
    }
}

extension OmiHarness {
    func status() async -> CaptureStatus { await coordinator.status }

    /// The gate let go of the Omi and waits for the owner's Try again.
    fileprivate func isLetGo() async -> Bool {
        await eventually {
            guard case .busyElsewhere = await coordinator.status.connection else { return false }
            return await coordinator.session == nil
        }
    }
}

/// An Omi firmware update holds the pendant: nothing is written to it, so no drain runs, until it lets go.
extension OmiDrain {
    @Test func anUpdateHoldWritesNothingUntilReleased() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.record(20)
        await harness.coordinator.holdForFirmwareUpdate()
        await harness.run {
            #expect(
                await eventually {
                    if case .ready = await harness.coordinator.status.connection { true } else { false }
                })
            let status = await harness.coordinator.status
            #expect(status.firmwareRevision == "3.0.24")
            #expect(status.modelNumber == OmiFirmwareUpdate.cv1Model)
            await harness.coordinator.syncNow()
            #expect(await harness.fake.commands.isEmpty, "no INFO, read or ADVANCE while held")
            #expect(await harness.fake.clockSets == 0)
            await harness.coordinator.releaseFirmwareUpdateHold(afterUpdate: false)
            #expect(await harness.isLive())
        }
        #expect(await harness.stored == Array(0..<20))
    }

    /// First setup of a 3.0.19 Omi: the firmware gate lets go of it, the update runs from there, and the release
    /// connects again and drains it on the new firmware, through the gate.
    @Test func anOmiTheGateLetGoOfDrainsAfterItsUpdate() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.reportFirmware("3.0.19")
        await harness.fake.record(20)
        await harness.run {
            #expect(await harness.isLetGo())
            await harness.coordinator.holdForFirmwareUpdate()
            await harness.coordinator.releaseLinkForFirmwareUpdate()
            await harness.fake.reportFirmware("3.0.26")
            await harness.coordinator.releaseFirmwareUpdateHold(afterUpdate: true)
            #expect(await harness.isLive())
        }
        #expect(await harness.stored == Array(0..<20))
        #expect(await harness.coordinator.status.firmwareRevision == "3.0.26")
    }

    @Test func releasingAfterAnUpdateReadsItsVersionAgain() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.coordinator.holdForFirmwareUpdate()
        await harness.run {
            #expect(
                await eventually {
                    if case .ready = await harness.coordinator.status.connection { true } else { false }
                })
            #expect(await harness.coordinator.status.firmwareRevision == "3.0.24")
            // Life lets go of its link before the uploader's, as Omi's app does.
            await harness.coordinator.releaseLinkForFirmwareUpdate()
            #expect(
                await eventually {
                    if case .resting = await harness.coordinator.status.connection { true } else { false }
                })
            #expect(await harness.fake.commands.isEmpty)
            await harness.fake.reportFirmware("3.0.26")
            await harness.coordinator.releaseFirmwareUpdateHold(afterUpdate: true)
            #expect(await eventually { await harness.coordinator.status.firmwareRevision == "3.0.26" })
            #expect(await harness.fake.connectionCount == 2, "the release connects again")
        }
    }
}

/// The updater on a real coordinator and a simulated Omi and upload: Life stays off the link while it runs, every end
/// lets go of the drain, and only a revision read on a link after the restart says how it ended.
@MainActor @Suite(.serialized, .timeLimit(.minutes(1))) struct OmiUpdateGlue {
    /// An MCUboot header for 3.0.26 with an empty body.
    static let image: (url: URL, header: MCUbootImage) = {
        var bytes = [UInt8](repeating: 0, count: 32)
        withUnsafeBytes(of: MCUbootImage.magic.littleEndian) { bytes.replaceSubrange(0..<4, with: $0) }
        bytes[8] = 32
        (bytes[20], bytes[21], bytes[22]) = (3, 0, 26)
        return (URL(filePath: "/dev/null"), MCUbootImage(Data(bytes))!)
    }()

    /// An updater on `harness`'s coordinator, fed its statuses, with `upload` as its uploader.
    private func updater(
        _ harness: OmiHarness, upload: @escaping @MainActor () -> any OmiImageUpload
    ) -> (OmiFirmwareUpdater, Reports) {
        let updater = OmiFirmwareUpdater(image: Self.image, clock: harness.clock) { _, _ in upload() }
        updater.drain = harness.coordinator
        let reports = Reports()
        updater.report = { reports.all.append($0.reason.map { "failed:\($0)" } ?? $0.outcome) }
        let statuses = harness.coordinator.statusUpdates
        Task { for await status in statuses { updater.observe(status) } }
        return (updater, reports)
    }

    private func fakeUpload(_ harness: OmiHarness, _ outcome: FakeOmiUpload.Outcome)
        -> @MainActor () -> any OmiImageUpload
    {
        let (omi, clock) = (harness.fake, harness.clock)
        return { FakeOmiUpload(omi: omi, version: "3.0.26", outcome: outcome, clock: clock) }
    }

    /// Passes time, half a second a look, until `condition` holds.
    private func until(_ harness: OmiHarness, _ condition: () async -> Bool) async -> Bool {
        await soon {
            if await condition() { return true }
            await harness.clock.advance(by: .milliseconds(500))
            return await condition()
        }
    }

    /// `eventually` on the main actor, where the updater lives.
    private func soon(_ condition: () async -> Bool) async -> Bool {
        let deadline: ContinuousClock.Instant = ContinuousClock.now + .seconds(20)
        while ContinuousClock.now < deadline {
            if await condition() { return true }
            do { try await Task.sleep(for: .milliseconds(5)) } catch { return false }
        }
        return await condition()
    }

    /// `OmiHarness.run` on the main actor.
    private func run(_ harness: OmiHarness, _ body: () async -> Void) async {
        let coordinator = harness.coordinator
        let runner = Task { await coordinator.run() }
        defer { runner.cancel() }
        await coordinator.reconnect()
        await body()
    }

    private func isHeld(_ harness: OmiHarness) async -> Bool { await harness.coordinator.isHeldForFirmwareUpdate }

    /// A 3.0.19 Omi the gate let go of, with its battery read.
    private func letGoOn3019(_ harness: OmiHarness) async {
        await harness.fake.reportFirmware("3.0.19")
        await harness.fake.record(20)
        await harness.fake.setBattery(80)
    }

    @Test func installedLetsGoAndDrainsOnTheNewFirmware() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await letGoOn3019(harness)
        let (updater, reports) = updater(harness, upload: fakeUpload(harness, .installed))
        await run(harness) {
            #expect(await harness.isLetGo())
            updater.start(await harness.status(), peripheral: harness.fake.id)
            #expect(await until(harness) { updater.state == .installed })
            #expect(await harness.isLive())
        }
        #expect(!(await isHeld(harness)))
        #expect(await harness.stored == Array(0..<20))
        #expect(reports.all == ["started", "succeeded"])
    }

    @Test(arguments: ["3.0.19", "3.0.24"])
    func twoVerifiedOldRestartsOnlyReleaseSetupForReadableFirmware(revision: String) async {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.reportFirmware(revision)
        await harness.fake.setBattery(80)
        let (updater, reports) = updater(harness, upload: fakeUpload(harness, .notInstalled))
        await updater.checkAtSetup(linksUp: 0)
        await run(harness) {
            for attempt in 1...2 {
                #expect(await soon { (await harness.status()).batteryPercent?.value == 80 && updater.isSetupStep })
                updater.start(await harness.status(), peripheral: harness.fake.id)
                #expect(await until(harness) { updater.state == .notInstalled(revision: revision) })
                #expect(updater.failedInstalls == attempt)
                #expect(updater.holdsPairing == (attempt == 1 || revision == "3.0.19"))
                #expect(updater.isActiveAtSetup == updater.holdsPairing)
                if attempt == 1 { updater.reset() }
            }
            #expect(!updater.canTryAgain)
            #expect(updater.offer(for: await harness.status()) == (revision == "3.0.19" ? .unsupported : nil))
        }
        #expect(reports.all == ["started", "failed:not_installed", "started", "failed:not_installed"])
    }

    @Test func notInstalledLetsGo() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await letGoOn3019(harness)
        let (updater, reports) = updater(harness, upload: fakeUpload(harness, .notInstalled))
        await run(harness) {
            #expect(await harness.isLetGo())
            updater.start(await harness.status(), peripheral: harness.fake.id)
            #expect(await until(harness) { updater.state == .notInstalled(revision: "3.0.19") })
        }
        #expect(!(await isHeld(harness)))
        #expect(updater.failedInstalls == 1 && updater.canTryAgain)
        #expect(reports.all == ["started", "failed:not_installed"])
    }

    @Test func aFailedUploadLetsGo() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await letGoOn3019(harness)
        let (updater, reports) = updater(harness, upload: fakeUpload(harness, .uploadFailed))
        await run(harness) {
            #expect(await harness.isLetGo())
            updater.start(await harness.status(), peripheral: harness.fake.id)
            #expect(await until(harness) { updater.state == .uploadFailed(timedOut: false) })
            #expect(await soon { !(await isHeld(harness)) })
        }
        #expect(reports.all == ["started", "failed:upload_failed"])
    }

    @Test func aStalledUploadTimesOutCancelsAndLetsGo() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await letGoOn3019(harness)
        let stalled = StalledUpload()
        let (updater, reports) = updater(harness) { stalled }
        await run(harness) {
            #expect(await harness.isLetGo())
            updater.start(await harness.status(), peripheral: harness.fake.id)
            #expect(await until(harness) { updater.state == .uploadFailed(timedOut: true) })
            #expect(await soon { !(await isHeld(harness)) })
        }
        #expect(stalled.isCancelled)
        #expect(reports.all == ["started", "failed:timed_out"])
    }

    /// The Omi stays away past the restart limit while the uploader still waits on it: the uploader is stopped and the
    /// drain let go, and Check again reads the version it came back on.
    @Test func unreachableBeforeTheUploaderEndsLetsGoAndChecksAgain() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await letGoOn3019(harness)
        var upload: FakeOmiUpload?
        let (omi, clock) = (harness.fake, harness.clock)
        let (updater, reports) = updater(harness) {
            let made = FakeOmiUpload(omi: omi, version: "3.0.26", outcome: .restartsLate, clock: clock)
            upload = made
            return made
        }
        await run(harness) {
            #expect(await harness.isLetGo())
            updater.start(await harness.status(), peripheral: harness.fake.id)
            #expect(await until(harness) { updater.state == .unreachable })
            #expect(await soon { !(await isHeld(harness)) })
            #expect(upload?.isCancelled == true)
            await harness.fake.setInRange(true)
            updater.checkAgain()
            #expect(await until(harness) { updater.state == .installed })
            #expect(await harness.isLive())
        }
        #expect(await harness.stored == Array(0..<20))
        #expect(reports.all == ["started", "failed:no_reconnect", "succeeded"])
    }

    /// A rested Omi on 3.0.24: a sync as the update begins connects, and that link is dropped; one during it never
    /// connects Life, so the old revision of a link before the restart can't end it as not installed.
    @Test func noSyncConnectsDuringTheUpdate() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.record(20)
        await harness.fake.setBattery(80)
        let (updater, reports) = updater(harness, upload: fakeUpload(harness, .installed))
        await run(harness) {
            #expect(await harness.isLive())
            updater.start(await harness.status(), peripheral: harness.fake.id)
            await harness.coordinator.syncNow()
            #expect(
                await until(harness) { if case .uploading(let sent, _) = updater.state { sent > 0 } else { false } })
            let links = await harness.fake.connectionCount
            #expect(await harness.status().connection == .resting(harness.fake.id))
            #expect(
                await until(harness) {
                    await harness.coordinator.syncNow()
                    return updater.state == .restarting
                })
            #expect(await harness.fake.connectionCount == links, "Life stays off the link while it uploads")
            #expect(await until(harness) { updater.state == .installed })
            #expect(await harness.fake.connectionCount == links + 1)
        }
        #expect(reports.all == ["started", "succeeded"])
        #expect(!(await isHeld(harness)))
    }

    /// A pending connect when the update begins is cancelled, and nothing connects until the release.
    @Test func releasingTheLinkCancelsAPendingConnect() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.setCustodyEnableBehavior(.reject(status: 6))
        await harness.fake.record(20)
        await run(harness) {
            #expect(await harness.rested())
            await harness.fake.setInRange(false)
            await harness.coordinator.syncNow()
            #expect(await harness.status().connection == .connecting(harness.fake.id))
            await harness.coordinator.holdForFirmwareUpdate()
            await harness.coordinator.releaseLinkForFirmwareUpdate()
            #expect(await harness.status().connection == .resting(harness.fake.id))
            await harness.fake.setInRange(true)
            await harness.coordinator.syncNow()
            await harness.coordinator.reconnect()
            #expect(await harness.fake.connectionCount == 1)
            await harness.coordinator.releaseFirmwareUpdateHold(afterUpdate: true)
            #expect(await soon { await harness.fake.connectionCount == 2 })
        }
    }

    /// Replace during an update: the scan the forget began, suppressed while off the link, runs on release.
    @Test func aReplaceDuringTheUpdateScansOnRelease() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.record(20)
        await run(harness) {
            #expect(await harness.isLive())
            await harness.coordinator.holdForFirmwareUpdate()
            await harness.coordinator.releaseLinkForFirmwareUpdate()
            let scans = await harness.fake.scans
            await harness.coordinator.forget()
            #expect(await harness.status().connection == .scanning)
            #expect(await harness.fake.scans == scans, "no scan while off the link")
            await harness.coordinator.releaseFirmwareUpdateHold(afterUpdate: false)
            #expect(await soon { await harness.fake.scans == scans + 1 })
        }
    }

    @Test func onlyRecentPowerReadingsCountForAStart() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        let id = UUID()
        var status = CaptureStatus()
        status.batteryPercent = Observed(80, at: now.addingTimeInterval(-60))
        #expect(status.omiUpdatePower(now: now).battery == 80)
        status.batteryPercent = Observed(31, at: now.addingTimeInterval(-CaptureStatus.omiUpdatePowerMaxAge - 1))
        #expect(status.omiUpdatePower(now: now).battery == nil, "an old reading is read again first")
        status.connection = .ready(id)
        status.charging = Observed(.charging, at: now.addingTimeInterval(-10))
        #expect(status.omiUpdatePower(now: now).isCharging)
        status.charging = Observed(.charging, at: now.addingTimeInterval(-400))
        #expect(
            !status.omiUpdatePower(now: now).isCharging, "charging past the 360 s freshness window never authorizes")
        status.charging = Observed(.charging, at: now.addingTimeInterval(-3600))
        #expect(!status.omiUpdatePower(now: now).isCharging)
        status.charging = Observed(.notCharging, at: now.addingTimeInterval(-10))
        #expect(!status.omiUpdatePower(now: now).isCharging)
        status.connection = .busyElsewhere(id)
        status.charging = Observed(.charging, at: now.addingTimeInterval(-10))
        #expect(!status.omiUpdatePower(now: now).isCharging, "a disconnected charger reading never authorizes a start")
    }

    /// A disconnected charger flag (after the firmware gate lets go) never unlocks a low-battery update; only a live
    /// connected charger reading (e.g. held at setup) does, and unplugging blocks it immediately.
    @Test func disconnectedChargerReadingNeverAuthorizesLowBatteryUpdate() async throws {
        // 3.0.19 at 10% on charger: gate disconnects into busyElsewhere, clearing charging so update cannot start.
        let letGo = OmiHarness(freesOnDelivery: false, custody: true)
        await letGo.fake.reportFirmware("3.0.19")
        await letGo.fake.setBattery(10)
        await letGo.fake.setCharging(true)
        let (letGoUpdater, _) = updater(letGo, upload: fakeUpload(letGo, .installed))
        await run(letGo) {
            #expect(await letGo.isLetGo())
            let status = await letGo.status()
            #expect(status.charging == nil)
            #expect(!status.omiUpdatePower(now: letGo.clock.date).isCharging)
            letGoUpdater.start(status, peripheral: letGo.fake.id)
            #expect(letGoUpdater.state == .idle)
        }

        // 3.0.24 held at setup (stays connected .ready): live charging at 10% allows start, unreadable blocks it.
        let live = OmiHarness(freesOnDelivery: false, custody: true)
        await live.fake.reportFirmware("3.0.24")
        await live.fake.setBattery(10)
        await live.fake.setCharging(true)
        await live.fake.record(10)
        let (liveUpdater, _) = updater(live, upload: fakeUpload(live, .installed))
        await liveUpdater.checkAtSetup(linksUp: 0)
        await run(live) {
            #expect(await soon { liveUpdater.isSetupStep })
            let onCharger = await live.status()
            #expect(onCharger.omiUpdatePower(now: live.clock.date) == (10, true))

            // Unreadable refresh on the same connection blocks start immediately.
            await live.fake.setCharging(nil)
            #expect(await soon { await live.status().charging == nil })
            liveUpdater.start(await live.status(), peripheral: live.fake.id)
            #expect(liveUpdater.state == .idle)

            // Live charging returns on the same connection: update starts and installs.
            await live.fake.setCharging(true)
            #expect(await soon { await live.status().charging?.value == .charging })
            liveUpdater.start(await live.status(), peripheral: live.fake.id)
            #expect(await until(live) { liveUpdater.state == .installed })
        }
    }

    @Test func chargingNeverEnablesAnUpdateOn3021() async throws {
        let harness = OmiHarness()
        await harness.fake.reportFirmware("3.0.21")
        await harness.fake.setBattery(100)
        await harness.fake.setCharging(true)
        await harness.fake.record(5)
        let (updater, _) = updater(harness, upload: fakeUpload(harness, .installed))
        await run(harness) {
            #expect(await harness.rested())
            var liveStatus = await harness.status()
            liveStatus.connection = .ready(harness.fake.id)
            liveStatus.charging = Observed(.charging, at: harness.clock.date)
            #expect(updater.offer(for: liveStatus) == nil)
            updater.start(liveStatus, peripheral: harness.fake.id)
            #expect(updater.state == .idle)
        }
    }

    /// Low-battery 3.0.19 is blocked until charged to 30%, then Check again reads the new level and installs 3.0.26.
    @Test func checkAgainAfterChargingUnblocksLowBattery3019Update() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.reportFirmware("3.0.19")
        await harness.fake.setBattery(12)
        await harness.fake.record(10)
        let (updater, _) = updater(harness, upload: fakeUpload(harness, .installed))
        await run(harness) {
            #expect(await harness.isLetGo())
            let low = await harness.status()
            #expect(low.omiUpdatePower(now: harness.clock.date) == (12, false))
            updater.start(low, peripheral: harness.fake.id)
            #expect(updater.state == .idle)

            // Charged to 40%: Check again reconnects, reads 40%, lets go, and Update now installs 3.0.26.
            await harness.fake.setBattery(40)
            updater.checkAgain()
            #expect(await soon { await harness.fake.connectionCount == 2 })
            #expect(await harness.isLetGo())
            let charged = await harness.status()
            #expect(charged.omiUpdatePower(now: harness.clock.date) == (40, false))
            updater.start(charged, peripheral: harness.fake.id)
            #expect(await until(harness) { updater.state == .installed })
            #expect(await harness.isLive())
        }
        #expect(await harness.stored == Array(0..<10))
    }

    @Test func noUpdateStartsWithoutItsBatteryRead() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.reportFirmware("3.0.19")
        await harness.fake.withholdBattery(true)
        let (updater, _) = updater(harness, upload: fakeUpload(harness, .installed))
        await run(harness) {
            #expect(
                await until(harness) {
                    if case .busyElsewhere = await harness.status().connection { true } else { false }
                })
            #expect(await harness.status().batteryPercent == nil)
            updater.start(await harness.status(), peripheral: harness.fake.id)
            #expect(updater.state == .idle)
        }
        #expect(!(await isHeld(harness)))
    }

    @Test func heldPairingCanReadBatteryAgainWithoutStartingSync() async {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.reportFirmware("3.0.24")
        await harness.fake.withholdBattery(true)
        let (updater, _) = updater(harness, upload: fakeUpload(harness, .installed))
        await updater.checkAtSetup(linksUp: 0)
        await run(harness) {
            #expect(await soon { updater.isSetupStep })
            #expect(await harness.status().batteryPercent == nil)
            await harness.fake.withholdBattery(false)
            updater.checkAgain()
            #expect(await soon { await harness.status().batteryPercent?.value == 64 })
            #expect(await harness.fake.commands.isEmpty)
        }
    }

    @Test func firmwareWaitIsBoundToOneLiveOmiLink() async {
        let harness = OmiHarness()
        let (updater, _) = updater(harness, upload: fakeUpload(harness, .installed))
        var status = CaptureStatus()
        status.linksUp = 1
        status.deviceKind = .omi
        status.firmwareRevision = "3.0.26"
        status.firmwareReadOnLink = 1
        await updater.checkAtSetup(linksUp: 1)
        status.connection = .scanning
        updater.observe(status)
        #expect(!updater.holdsPairing)
        status.connection = .ready(harness.fake.id)
        status.linksUp = 2
        updater.observe(status)
        #expect(updater.isCheckingAtSetup && updater.holdsPairing)
        status.connection = .disconnected(harness.fake.id, .linkLost(nil))
        updater.observe(status)
        #expect(!updater.holdsPairing)
        status.linksUp = 3
        status.connection = .ready(harness.fake.id)
        status.firmwareReadOnLink = 3
        status.firmwareRevision = "3.0.21"
        updater.observe(status)
        #expect(!updater.holdsPairing && updater.offer(for: status) == nil)
        await updater.checkAtSetup(linksUp: 3)
        status.linksUp = 4
        status.deviceKind = .limitless
        updater.observe(status)
        #expect(!updater.holdsPairing)
    }

    /// First setup: the gate's word on the first link decides, and nothing is written meanwhile.
    @Test(arguments: [("3.0.24", true), ("3.0.26", false)])
    func setupAsksOnlyAnOmiItWouldUpdate(revision: String, asks: Bool) async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.reportFirmware(revision)
        await harness.fake.record(20)
        let (updater, _) = updater(harness, upload: fakeUpload(harness, .installed))
        await updater.checkAtSetup(linksUp: 0)
        #expect(!updater.holdsPairing, "the silent check holds no pairing face")
        await run(harness) {
            if asks {
                #expect(await soon { updater.isSetupStep })
                #expect(await soon { await harness.status().batteryPercent?.value == 64 })
                #expect(await harness.fake.commands.isEmpty)
                updater.start(await harness.status(), peripheral: nil)
                #expect(await until(harness) { updater.state == .installed })
            }
            #expect(await harness.isLive())
        }
        #expect(await harness.stored == Array(0..<20))
        #expect(!updater.isSetupStep)
    }
}

@MainActor private final class Reports { var all: [String] = [] }

/// An upload that never sends a byte.
@MainActor private final class StalledUpload: OmiImageUpload {
    private(set) var isCancelled = false
    func start() -> AsyncStream<OmiUpdateEvent> { AsyncStream { _ in /* never sends */ } }
    func cancel() { isCancelled = true }
}

extension OmiFirmwareGate {
    /// With no battery read on its link, the gate reads it before it lets go of an Omi an update may take.
    @Test func readsTheBatteryBeforeItLetsGo() async throws {
        let harness = OmiHarness()
        await harness.fake.reportFirmware("3.0.19")
        await harness.fake.setBattery(nil)
        await harness.run {
            #expect(await harness.isLetGo())
        }
        #expect(await harness.coordinator.status.batteryPercent?.value == 64)
    }
}

@Suite(.timeLimit(.minutes(1))) struct OmiLiveParity {
    @Test func custodyOmiNegotiatesLiveOnlyAfterAdvancesSettleAndStaysConnected() async throws {
        let harness = OmiHarness(custody: true)
        await harness.fake.record(10)
        await harness.fake.holdAdvances()
        await harness.run {
            #expect(await eventually { await harness.fake.waitingAdvances > 0 })
            #expect(!(await harness.fake.commands.contains(.custodyEnable())))
            #expect(!(await harness.fake.liveStreamingEnabled))
            #expect(!(await harness.coordinator.status.isOmiLive))

            await harness.fake.releaseAdvances()
            #expect(await harness.isLive())
            #expect(await harness.fake.liveStreamingEnabled)
            #expect(await harness.fake.commands.contains(.custodyEnable()))
            #expect(await harness.coordinator.status.connection == .ready(harness.fake.id))
        }
    }

    @Test func firmware3_0_20UsesLegacyLiveWithoutSendingCustodyEnable() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: false, legacyLive: true)
        await harness.fake.reportFirmware("3.0.20")
        await harness.fake.record(5)
        await harness.run {
            #expect(await harness.isLive())
        }
        #expect(!(await harness.fake.commands.contains(.custodyEnable())))
        #expect(await harness.fake.liveStreamingEnabled)
        #expect(await harness.coordinator.status.isOmiLive)
    }

    @Test func firmware3_0_23AdvertisingLivePersistTakesCustodyPath() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: true)
        await harness.fake.reportFirmware("3.0.23")
        await harness.fake.record(5)
        await harness.run {
            #expect(await harness.isLive())
        }
        #expect(await harness.fake.commands.contains(.custodyEnable()))
        #expect(await harness.fake.liveStreamingEnabled)
    }

    @Test func failedOrPartialCustodyEnableNeverSubscribesAndFallsBackToResting() async throws {
        for behavior: FakeOmiTransport.CustodyEnableBehavior in [
            .reject(status: 6), .twoByteAck(status: 0), .grant(0x0D),
        ] {
            let harness = OmiHarness(custody: true)
            await harness.fake.setCustodyEnableBehavior(behavior)
            await harness.fake.record(4)
            await harness.run {
                #expect(await harness.rested())
            }
            #expect(await harness.fake.liveStreamingSubscriptions == 0)
            #expect(!(await harness.coordinator.status.isOmiLive))
        }
    }

    @Test func custodyEnableTimeoutAndLateAckWhileConnectedNeverSubscribes() async throws {
        let harness = OmiHarness(custody: true, timing: .init(ackPolicy: .acknowledge, replyTimeout: .seconds(5)))
        await harness.fake.setCustodyEnableBehavior(.dropReply)
        await harness.fake.record(4)
        await harness.run {
            #expect(await eventually { await harness.fake.commands.contains(.custodyEnable()) })
            // Hold the link via firmware-update hold after CUSTODY_ENABLE is in flight? No: let timeout fire while a
            // second drain holds the link, or verify late ACK on an active connection by holding a firmware update
            // after timeout? Even cleaner: holdForFirmwareUpdate cancels negotiation while staying connected, then
            // deliver a late 3-byte ACK over the still-connected link and confirm it is ignored.
            await harness.coordinator.holdForFirmwareUpdate()
            await harness.fake.sendRawNotification(.ack(status: 0, grantedCaps: 0x0F))
            await harness.clock.advance(by: .seconds(1))
            #expect(await harness.coordinator.status.connection == .ready(harness.fake.id))
            #expect(await harness.fake.liveStreamingSubscriptions == 0)
            #expect(!(await harness.coordinator.status.isOmiLive))
        }
    }

    @Test func custodyEnableTimeoutFallsBackToResting() async throws {
        let harness = OmiHarness(custody: true, timing: .init(ackPolicy: .acknowledge, replyTimeout: .seconds(5)))
        await harness.fake.setCustodyEnableBehavior(.dropReply)
        await harness.fake.record(4)
        await harness.run {
            #expect(await eventually { await harness.fake.commands.contains(.custodyEnable()) })
            // Handshake, identify, drain query, idle watch, and acknowledge already arm 5 s timers before custody.
            #expect(await eventually { harness.clock.hasTimer(dueIn: .seconds(5)...(.seconds(5)), atLeast: 6) })
            await harness.clock.advance(by: .seconds(6))
            #expect(await harness.rested())
            #expect(await harness.fake.liveStreamingSubscriptions == 0)
            #expect(!(await harness.coordinator.status.isOmiLive))
        }
    }

    @Test func liveStreamingSubscribeFailureFallsBackToResting() async throws {
        let harness = OmiHarness(custody: true)
        await harness.fake.setFailLiveStreamingSubscribe(true)
        await harness.fake.record(4)
        await harness.run {
            #expect(await harness.rested())
        }
        #expect(!(await harness.fake.liveStreamingEnabled))
        #expect(!(await harness.coordinator.status.isOmiLive))
    }

    @Test func unresolvedAdvanceTimeoutReconnectsInsteadOfEnablingCustodyOnStaleFIFO() async throws {
        let harness = OmiHarness(custody: true, timing: .init(ackPolicy: .acknowledge, replyTimeout: .seconds(5)))
        await harness.fake.record(10)
        await harness.fake.holdAdvances()
        await harness.run {
            #expect(await eventually { await harness.fake.waitingAdvances > 0 })
            // Handshake, identify, drain query, and idle watch already arm 5 s timers before acknowledge.
            #expect(await eventually { harness.clock.hasTimer(dueIn: .seconds(5)...(.seconds(5)), atLeast: 5) })
            let links = await harness.fake.connectionCount
            await harness.clock.advance(by: .seconds(6))
            #expect(
                await eventually {
                    let conn = await harness.coordinator.status.connection
                    if case .ready = conn {
                        return await harness.fake.connectionCount == links + 1
                    }
                    return true
                })
            await harness.clock.advance(by: .seconds(2))
            #expect(await eventually { await harness.fake.connectionCount == links + 1 })
            #expect(!(await harness.fake.commands.contains(.custodyEnable())))
            await harness.fake.releaseAdvances()
            #expect(await harness.isLive())
        }
    }

    @Test func liveMarkTriggersFreshRingDrainWhenIdleAndCoalescesDuringActiveDrain() async throws {
        let harness = OmiHarness(custody: true)
        await harness.fake.record(5)
        await harness.run {
            #expect(await harness.isLive())
            #expect(await harness.stored == Array(0..<5))

            // Idle LIVE_MARK triggers a fresh INFO -> READ -> ADVANCE_ID without disconnecting.
            let connectionsBefore = await harness.fake.connectionCount
            await harness.fake.record(4)
            await harness.fake.sendLiveMark()
            #expect(await eventually { await harness.stored == Array(0..<9) })
            #expect(await harness.fake.connectionCount == connectionsBefore)

            // LIVE_MARK arriving while a drain is active coalesces into a guaranteed follow-up INFO.
            await harness.sink.holdPersists()
            await harness.fake.record(3)
            await harness.fake.sendLiveMark()
            #expect(await eventually { await harness.sink.waitingPersists > 0 })
            await harness.fake.record(2)
            await harness.fake.sendLiveMark()
            await harness.sink.releasePersists()
            #expect(await eventually { await harness.stored == Array(0..<14) })
            #expect(await harness.isLive())
        }
    }

    @Test func liveAudioBatchesMonotonicallyWithIdleFlushAndGapJumpWithoutWritingStore() async throws {
        let received = Mutex<[StoredAudioPage]>([])
        let harness = OmiHarness(
            custody: true,
            onLiveAudioPage: { page in received.withLock { $0.append(page) } })
        try await harness.run {
            #expect(await harness.isLive())
            let storedBefore = await harness.sink.pages.count

            // 26 frames -> 1 full 25-frame batch immediately (packet 25 triggers emit of 0..<25), plus 1 pending.
            let initialContact = await harness.coordinator.status.lastContact
            #expect(await harness.coordinator.status.lastOmiAudioAt == nil)
            for i in 0..<26 {
                await harness.fake.sendLiveAudioFrame(Data([0xB8, UInt8(i)]))
            }
            #expect(await eventually { received.withLock(\.count) == 1 })
            #expect(
                await harness.coordinator.status.lastContact == initialContact,
                "50 Hz live audio must not flood CaptureStatus.lastContact")
            #expect(await harness.coordinator.status.lastOmiAudioAt == harness.clock.date)
            let first = received.withLock { $0[0] }
            #expect(first.pageIndex == 0)
            #expect(first.packets.count == DrainCoordinator.omiLiveBatchFrames)

            // Idle flush after 250 ms flushes trailing frames without stranding them.
            #expect(await eventually { harness.clock.hasTimer(dueIn: .milliseconds(250)...(.milliseconds(250))) })
            await harness.clock.advance(by: .milliseconds(300))
            #expect(await eventually { received.withLock(\.count) == 2 })
            let second = try #require(received.withLock { $0.count > 1 ? $0[1] : nil })
            #expect(second.pageIndex == 1)
            #expect(second.packets.count == 1)

            // Packet drop (jump packet_id from 26 -> 40) causes a +2 pageIndex jump for the detector.
            await harness.fake.sendLiveAudioPacket(Data([40, 0, 0, 0xB8, 0x77]))
            #expect(await eventually { harness.clock.hasTimer(dueIn: .milliseconds(250)...(.milliseconds(250))) })
            await harness.clock.advance(by: .milliseconds(300))
            #expect(await eventually { received.withLock(\.count) == 3 })
            let afterGap = try #require(received.withLock { $0.count > 2 ? $0[2] : nil })
            #expect(afterGap.pageIndex == 3, "discontinuity jumps pageIndex by +2 so detector resets")
            #expect(await harness.sink.pages.count == storedBefore, "live audio never writes to SourceStore")
        }
    }

    @Test func singleTapEmitsShortPressAndDrainsWhileMalformedPayloadIsIgnored() async throws {
        let harness = OmiHarness(custody: true)
        await harness.run {
            #expect(await harness.isLive())
            let presses = Mutex<[ShortPress]>([])
            let listener = Task {
                for await press in harness.coordinator.shortPresses {
                    presses.withLock { $0.append(press) }
                }
            }
            defer { listener.cancel() }

            // Malformed short payload and non-tap codes are ignored.
            await harness.fake.sendButton(Data([1, 0]))
            await harness.fake.sendButton(Data([2, 0, 0, 0, 0, 0, 0, 0]))
            await harness.fake.record(3)
            await harness.fake.sendSingleTap()

            #expect(await eventually { presses.withLock(\.count) == 1 })
            #expect(await eventually { await harness.stored == Array(0..<3) })
            #expect(presses.withLock { $0.first?.isPausedAtPress == false })
        }
    }

    @Test func resumeDownloadTimeoutClearsWedgedPausedDrainDespiteLiveMarks() async throws {
        let harness = OmiHarness(
            custody: true,
            timing: .init(ackPolicy: .acknowledge, replyTimeout: .seconds(5), pageIdleTimeout: .seconds(5)))
        await harness.run {
            #expect(await harness.isLive())
            // Force a paused drain via backpressure, then make storage unresponsive to resumeDownload INFO.
            await harness.sink.holdPersists()
            await harness.fake.record(80)
            await harness.fake.sendLiveMark()
            #expect(await eventually { await harness.fake.commands.contains(.stop) })

            await harness.fake.setStorageReady(false)
            let infosBeforeResume = await harness.fake.commands.filter { $0 == .info }.count
            await harness.sink.releasePersists()
            #expect(await eventually { await harness.fake.commands.filter { $0 == .info }.count > infosBeforeResume })
            // Keep sending live marks while resumeDownload times out.
            await harness.fake.sendLiveMark()
            for _ in 0..<2 where await harness.coordinator.status.sync != .failed(.noReply) {
                await harness.clock.advance(by: .seconds(6))
                _ = await eventually(.milliseconds(500)) {
                    await harness.coordinator.status.sync == .failed(.noReply)
                }
            }
            #expect(await harness.coordinator.status.sync == .failed(.noReply))

            // Once storage answers again, the next LIVE_MARK recovers immediately with a fresh drain.
            await harness.fake.setStorageReady(true)
            await harness.fake.sendLiveMark()
            #expect(await eventually { await harness.stored == Array(0..<80) })
            #expect(await harness.isLive())
        }
    }

    @Test func voiceExerciseAllowsLiveCustodyOmiWhileReadyAndLegacyWhileResting() throws {
        let id = UUID()
        var liveStatus = CaptureStatus()
        liveStatus.deviceKind = .omi
        liveStatus.connection = .ready(id)
        liveStatus.isOmiLive = true
        liveStatus.sync = .caughtUp(at: Date())
        liveStatus.linksUp = 1
        let liveExercise = try #require(
            VoiceExercise(status: liveStatus, paired: id, kind: .omi, syncedSince: .distantPast))
        #expect(liveExercise.canSpeak(liveStatus, paired: id))

        var legacyStatus = liveStatus
        legacyStatus.isOmiLive = false
        #expect(VoiceExercise(status: legacyStatus, paired: id, kind: .omi, syncedSince: .distantPast) == nil)
        legacyStatus.connection = .resting(id)
        let legacyExercise = try #require(
            VoiceExercise(status: legacyStatus, paired: id, kind: .omi, syncedSince: .distantPast))
        #expect(legacyExercise.canSpeak(legacyStatus, paired: id))
    }
}

@Suite(.timeLimit(.minutes(1))) struct OmiLegacyLive {
    private struct StorageFailure: Error {}

    @Test func legacy3_0_21SubscribesImmediatelyDuringBacklogDrainPersistsLiveAudioAndNeverAdvancesLive() async throws {
        let received = Mutex<[StoredAudioPage]>([])
        let harness = OmiHarness(
            freesOnDelivery: true, custody: false, legacyLive: true,
            onLiveAudioPage: { page in received.withLock { $0.append(page) } })
        await harness.fake.record(10)
        await harness.sink.holdPersists()
        try await harness.run {
            // Live streaming activates immediately after INFO even while the offline SD drain is still held.
            #expect(await eventually { await harness.fake.liveStreamingEnabled })
            #expect(await eventually { await harness.coordinator.status.isOmiLive })
            #expect(!(await harness.fake.commands.contains(.custodyEnable())))

            await harness.sink.releasePersists()
            #expect(await harness.isLive())
            #expect(await harness.stored == Array(0..<10))
            let advancesAfterOffline = await harness.advances
            #expect(await harness.coordinator.status.lastOmiAudioAt == nil)

            // Stream 26 live Opus frames -> persisted into disjoint omi-live-* flash life, then delivered to detector.
            for i in 0..<26 {
                await harness.fake.sendLiveAudioFrame(Data([0xB8, UInt8(i)]))
            }
            #expect(await eventually { received.withLock(\.count) == 1 })
            let first = try #require(received.withLock { $0.first })
            #expect(first.pageIndex == 0)
            #expect(first.packets.count == DrainCoordinator.omiLiveBatchFrames)

            #expect(await harness.coordinator.status.lastOmiAudioAt == harness.clock.date)
            // Flush trailing frame via syncNow() (as wake candidate / PendantExercise does).
            await harness.coordinator.syncNow()
            #expect(await eventually { received.withLock(\.count) == 2 })
            #expect(await harness.advances == advancesAfterOffline, "live records never send SD ADVANCE")
            #expect(await harness.sink.lives.count == 3, "offline ring, disjoint live audio and next offline range")
            // Preserves real totalPages from INFO (never fabricated).
            #expect(await harness.coordinator.status.storage?.value.totalPages == 10_000)
            #expect(await harness.coordinator.status.backlog?.value.pages == 0)
            #expect(await harness.coordinator.status.backlog?.value.savedPage != nil)
        }
    }

    @Test func legacyPersistFailurePreventsFalseOnItUnsubscribesAndFallsBackToResting() async throws {
        let received = Mutex<[StoredAudioPage]>([])
        let harness = OmiHarness(
            freesOnDelivery: true, custody: false, legacyLive: true,
            onLiveAudioPage: { page in received.withLock { $0.append(page) } })
        await harness.run {
            #expect(await harness.isLive())
            await harness.sink.failPersists(StorageFailure())

            for i in 0..<30 {
                await harness.fake.sendLiveAudioFrame(Data([0xB8, UInt8(i)]))
            }
            #expect(
                await eventually {
                    if case .resting = await harness.coordinator.status.connection { true } else { false }
                })
            #expect(!(await harness.fake.liveStreamingEnabled))
            #expect(!(await harness.coordinator.status.isOmiLive))
            let receivedEmpty = received.withLock(\.isEmpty)
            #expect(receivedEmpty, "failed persist must never trigger wake detector / false On it")
            #expect(
                await harness.coordinator.status.incidents.contains {
                    if case .storageWriteFailed = $0 { true } else { false }
                })
        }
    }

    @Test(arguments: [true, false])
    func liveDuringInterruptedDownloadSeparatesOldAndNewRingPages(freesOnDelivery: Bool) async throws {
        let harness = OmiHarness(freesOnDelivery: freesOnDelivery, ackBatchSize: 50, legacyLive: true)
        await harness.fake.reportFirmware(freesOnDelivery ? "3.0.21" : "3.0.20")
        await harness.fake.record(10)
        await harness.fake.holdRead(afterRecords: 3)
        try await harness.run {
            try #require(await eventually { await harness.sink.pages.count == 3 })
            for i in 0..<6 { await harness.fake.sendLiveAudioFrame(Data([0xB8, UInt8(i)])) }
            try #require(await eventually { await harness.sink.pages.count == 4 })
            await harness.fake.record(5)
            await harness.fake.restart()
            try #require(await eventually { await harness.fake.connectionCount >= 2 })
            try #require(await harness.isLive())
            let indices = await harness.sink.pages.map(\.key.index)
            let original = FlashLife(number: 1).base
            let live = FlashLife(number: 2).base
            let resumed = FlashLife(number: 3).base
            #expect(
                indices == (0..<10).map { original + UInt64($0) } + [live, live + 1]
                    + (10..<15).map { resumed + UInt64($0) })
            #expect(await harness.advances.last == 15)
            #expect(await harness.coordinator.status.backlog?.value.pages == 0)
            #expect(try await harness.sink.store.incidents().isEmpty)
        }
    }

    @Test func legacyTeardownRescuesReceivedCompleteLiveFrames() async throws {
        let harness = OmiHarness(freesOnDelivery: true, custody: false, legacyLive: true)
        await harness.run {
            #expect(await harness.isLive())
            // Send 4 frames (below the 5-frame pack threshold), then disconnect immediately.
            for i in 0..<4 {
                await harness.fake.sendLiveAudioFrame(Data([0xB8, UInt8(i)]))
            }
            await harness.fake.disconnect()
            await harness.coordinator.waitForPersistence()
            #expect(await eventually { await harness.sink.pages.count >= 1 })
        }
    }

    @Test func legacy3_0_20DroppedLinkMidDrainReusesRingLifeAndDedupesOnReconnect() async throws {
        let harness = OmiHarness(freesOnDelivery: false, custody: false, legacyLive: true)
        await harness.fake.reportFirmware("3.0.20")
        await harness.fake.record(100)
        await harness.fake.dropLink(afterSendingRecords: 35)
        await harness.run {
            #expect(await harness.isLive())
            #expect(await eventually { await harness.stored == Array(0..<100) })
        }
        #expect(
            await harness.sink.lives.count == 1, "reconnected 3.0.20 ring reuses omi-ring-legacy without duplicates")
        #expect(await harness.sink.pages.count == 100)
        #expect(try await harness.sink.store.incidents().isEmpty)
    }

    @Test func incompleteOfflineDrainIsNeverOverwrittenByLiveFlushAndRetriesOnSyncNow() async throws {
        let harness = OmiHarness(
            freesOnDelivery: true, custody: false,
            timing: .init(ackPolicy: .acknowledge, replyTimeout: .seconds(5), pageIdleTimeout: .seconds(2)),
            legacyLive: true)
        await harness.fake.record(20)
        await harness.fake.holdRead(afterRecords: 10)
        await harness.run {
            #expect(await eventually { await harness.fake.liveStreamingEnabled })
            #expect(await eventually { await harness.sink.pages.count == 10 })
            await harness.clock.advance(by: .seconds(3))
            await harness.clock.advance(by: .seconds(3))
            #expect(
                await eventually {
                    if case .failed(.incomplete) = await harness.coordinator.status.sync { true } else { false }
                })

            // Live frames still persist durably, and steady-state live publishing must NOT overwrite
            // `.failed(.incomplete)` with `.caughtUp`.
            await harness.clock.advance(by: .seconds(6))
            for i in 0..<11 {
                await harness.fake.sendLiveAudioFrame(Data([0xB8, UInt8(i)]))
            }
            #expect(await eventually { await harness.sink.pages.count >= 12 })
            if case .failed(.incomplete) = await harness.coordinator.status.sync {
                // Expected: incomplete offline drain preserved, heardThrough never advanced past missing records.
            } else {
                Issue.record("Expected .failed(.incomplete), got \(await harness.coordinator.status.sync)")
            }

            // On the next syncNow(), legacy live retries the incomplete offline drain instead of staying frozen,
            // recovers the remaining records, and reaches `.caughtUp`.
            await harness.fake.holdRead(afterRecords: 100)
            await harness.coordinator.syncNow()
            #expect(await harness.isLive())
            #expect(await eventually { await harness.sink.pages.count >= 22 })
        }
    }

    @Test func legacySingleTapAndBackwardClockJumpPersistMonotonicallyAndEmitShortPress() async throws {
        let harness = OmiHarness(freesOnDelivery: true, custody: false, legacyLive: true)
        await harness.run {
            #expect(await harness.isLive())
            let presses = Mutex<[ShortPress]>([])
            let listener = Task {
                for await press in harness.coordinator.shortPresses {
                    presses.withLock { $0.append(press) }
                }
            }
            defer { listener.cancel() }

            for i in 0..<6 {
                await harness.fake.sendLiveAudioFrame(Data([0xB8, UInt8(i)]))
            }
            // Simulate a backward wall-clock jump before the next frames and SINGLE_TAP.
            await harness.clock.advance(by: .seconds(-10))
            for i in 6..<10 {
                await harness.fake.sendLiveAudioFrame(Data([0xB8, UInt8(i)]))
            }
            await harness.fake.sendSingleTap()

            #expect(await eventually { presses.withLock(\.count) == 1 })
            #expect(await eventually { await harness.sink.pages.count >= 2 })
            let timestamps = await harness.sink.pages.map(\.deviceTimeMillis)
            #expect(timestamps == timestamps.sorted(), "packed live records stay monotonic across backward clock jump")
        }
    }
}
