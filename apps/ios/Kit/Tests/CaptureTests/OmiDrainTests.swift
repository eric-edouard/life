import CaptureTypes
import Foundation
import PendantProtocol
import SourceStore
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
    init(capacity: UInt64 = 10_000, freesOnDelivery: Bool = true, custody: Bool = false, ackBatchSize: Int = 25) {
        fake = FakeOmiTransport(capacity: capacity, freesOnDelivery: freesOnDelivery, custody: custody)
        let clock = clock
        coordinator = DrainCoordinator(
            transport: fake, sink: sink, deviceID: { _ in Harness.deviceID },
            configuration: CaptureConfiguration(
                ackPolicy: .acknowledge, ackBatchSize: ackBatchSize, replyTimeout: Harness.timeout,
                handshakeTimeout: Harness.timeout, pageIdleTimeout: Harness.timeout, resyncInterval: .seconds(3600)),
            now: { clock.date }, clock: clock)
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
        get async { await fake.commands.compactMap { if case .read(let from) = $0 { from } else { nil } } }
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
            case .read(let from): reads.append(from)
            default: break
            }
        }
        #expect(reads == [0, resumeFrom] && resumeFrom <= 35, "\(reads)")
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
        let reads = await harness.reads
        #expect(reads.first == 0 && reads.last.map { $0 >= 35 } == true, "\(reads)")
    }

    @Test func onCustodyFirmwareTheAckNamesTheRing() async throws {
        // 3.0.24: INFO carries the ring's id, so every ACK is ADVANCE_ID with it, never a bare ADVANCE.
        let harness = OmiHarness(custody: true, ackBatchSize: 10)
        await harness.fake.record(30)
        await harness.run {
            #expect(await harness.rested())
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
            #expect(await harness.rested())
            await harness.fake.clear()
            await harness.fake.record(15)
            await harness.coordinator.syncNow()
            #expect(await eventually { await harness.stored == Array(0..<15) })
            #expect(await harness.rested())
        }
        #expect(await harness.sink.lives.count == 2)
        #expect(await harness.sink.pages.count == 25)
        #expect(try await harness.sink.store.incidents().isEmpty, "found from the ring id, not from a clash")
        let ring = await harness.fake.ringID
        let last = await harness.fake.commands.last { if case .advanceID = $0 { true } else { false } }
        #expect(last == .advanceID(ringID: ring, to: 15))
        #expect(await harness.fake.ring.isEmpty)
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
            #expect(await harness.rested())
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
            #expect(await harness.rested())
            #expect(await harness.coordinator.status.lastAcknowledgedIndex == nil)
            await harness.fake.record(4)
            await harness.coordinator.syncNow()
            #expect(await eventually { await harness.sink.lives.count == 2 })
            #expect(await eventually { await harness.stored == Array(0..<4) })
            #expect(await harness.rested())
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
            #expect(await harness.rested())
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
            #expect(await harness.rested())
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
            #expect(await harness.rested())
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
            #expect(await harness.rested())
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
