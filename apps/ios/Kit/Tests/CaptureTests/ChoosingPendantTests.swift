import CaptureTypes
import Foundation
import PendantProtocol
import Testing

@testable import Capture

/// Pairing a new pendant with several nearby: nothing connects until the owner picks his, since draining a
/// neighbour's Omi deletes its audio (any firmware frees records on ADVANCE_ID).
@Suite struct ChoosingPendant {
    private func scanning() -> ConnectionMachine {
        var machine = ConnectionMachine()
        _ = machine.handle(.availability(.poweredOn))
        _ = machine.handle(.discover)
        return machine
    }

    private func heard(_ count: Int) -> [DiscoveredPendant] {
        (0..<count).map { DiscoveredPendant(id: UUID(), name: "Omi", rssi: -40 - $0 * 10) }
    }

    @Test func tryAgainKeepsTheSamePendingDeviceAndRestartsOnlyAnUnfinishedHandshake() {
        var machine = scanning()
        let one = heard(1)
        let id = one[0].id
        _ = machine.handle(.discovered(one))
        #expect(machine.handle(.retryPairing(id)).isEmpty)
        for needsPair in [false, true] {
            _ = machine.handle(.linkUp(id))
            if needsPair { _ = machine.handle(.pairingRequired(id)) }
            #expect(machine.handle(.retryPairing(UUID())).isEmpty)
            #expect(machine.handle(.retryPairing(id)) == [.disconnect])
            #expect(machine.handle(.disconnected(id, .linkLost(nil))) == [.connect(id)])
        }
        _ = machine.handle(.ready(id))
        #expect(machine.handle(.retryPairing(id)).isEmpty)
        _ = machine.handle(.cancelPairing())
        #expect(machine.device == nil && machine.state == .idle)
        #expect(machine.handle(.ready(id)).isEmpty)
        #expect(machine.handle(.disconnected(id, .linkLost(nil))).isEmpty)
    }

    @Test func discoverDoesNotClobberActivePairingHandshake() {
        var machine = scanning()
        let one = heard(1)
        let id = one[0].id
        _ = machine.handle(.discovered(one))
        _ = machine.handle(.linkUp(id))
        _ = machine.handle(.pairingRequired(id))
        #expect(machine.state == .pairingPending(id))
        // Opening PairPendantSheet after Replace fires `.discover`; it must not reset `.pairingPending` to `.connecting`.
        #expect(machine.handle(.discover).isEmpty)
        #expect(machine.state == .pairingPending(id))
        #expect(machine.handle(.retryPairing(id)) == [.disconnect])
    }

    @Test func cancellingReplacementKeepsTheOldPendantExcludedUntilScanAgain() {
        var machine = scanning()
        let old = heard(1)
        _ = machine.handle(.discovered(old))
        _ = machine.handle(.forget)
        _ = machine.handle(.cancelPairing())
        #expect(machine.handle(.discover) == [.scan])
        #expect(machine.handle(.discovered(old)).isEmpty)
        _ = machine.handle(.scanTimedOut)
        _ = machine.handle(.discover)
        #expect(machine.handle(.discovered(old)) == [.stopScan, .connect(old[0].id)])
    }

    @Test func poweredOffNeverScansOrRetriesAndReturnsToThePendingScan() {
        var machine = scanning()
        _ = machine.handle(.availability(.poweredOff))
        #expect(machine.handle(.discover).isEmpty)
        #expect(machine.handle(.forget).isEmpty)
        #expect(machine.state == .bluetoothOff)
        #expect(machine.handle(.availability(.poweredOn)) == [.scan])
        #expect(machine.handle(.cancelPairing()) == [.stopScan])
        _ = machine.handle(.availability(.poweredOff))
        #expect(machine.handle(.availability(.poweredOn)).isEmpty)
        #expect(machine.state == .idle)
    }

    @Test func severalHeardNeverConnectAndWaitForHisPick() {
        var machine = scanning()
        let two = heard(2)
        let effects = machine.handle(.discovered(two))
        #expect(effects == [.stopScan])
        #expect(!effects.contains { if case .connect = $0 { true } else { false } })
        #expect(machine.state == .choosing(two))
        #expect(machine.device == nil)
        // The scan's budget ending later changes nothing: he is choosing.
        #expect(machine.handle(.scanTimedOut).isEmpty)
    }

    @Test func oneHeardConnectsAsBefore() {
        var machine = scanning()
        let one = heard(1)
        #expect(machine.handle(.discovered(one)) == [.stopScan, .connect(one[0].id)])
        #expect(machine.state == .connecting(one[0].id))
    }

    @Test func theChosenOneConnects() {
        var machine = scanning()
        let three = heard(3)
        _ = machine.handle(.discovered(three))
        #expect(machine.handle(.choose(UUID())).isEmpty, "only one he was shown")
        #expect(machine.handle(.choose(three[2].id)) == [.connect(three[2].id)])
        #expect(machine.state == .connecting(three[2].id))
        #expect(machine.device == three[2].id)
        #expect(machine.handle(.choose(three[0].id)).isEmpty, "a second pick after connecting does nothing")
    }

    @Test func rescanLooksAgain() {
        var machine = scanning()
        _ = machine.handle(.discovered(heard(2)))
        #expect(machine.handle(.discover) == [.scan])
        #expect(machine.state == .scanning)
    }

    @Test func theForgottenOneIsLeftOutBeforeCounting() {
        // He let go of the first (Not this one): it and one other heard, so only the other is left, and it connects.
        var machine = ConnectionMachine()
        let old = UUID()
        _ = machine.handle(.availability(.poweredOn))
        _ = machine.handle(.start(knownDevice: old))
        _ = machine.handle(.forget)
        let other = DiscoveredPendant(id: UUID(), name: "Omi", rssi: -70)
        let heard = [DiscoveredPendant(id: old, name: "Omi", rssi: -40), other]
        #expect(machine.handle(.discovered(heard)) == [.stopScan, .connect(other.id)])
    }

    @Test func theForgottenOneAloneIsNoCandidate() {
        var machine = ConnectionMachine()
        let old = UUID()
        _ = machine.handle(.availability(.poweredOn))
        _ = machine.handle(.start(knownDevice: old))
        _ = machine.handle(.forget)
        #expect(machine.handle(.discovered([DiscoveredPendant(id: old, name: "Omi")])).isEmpty)
        #expect(machine.state == .scanning)
    }

    @Test func aKnownPendantsReconnectNeverScansOrChooses() {
        var machine = ConnectionMachine()
        let known = UUID()
        _ = machine.handle(.availability(.poweredOn))
        #expect(machine.handle(.start(knownDevice: known)) == [.connect(known)])
        #expect(machine.handle(.discovered(heard(3))).isEmpty)
        #expect(machine.state == .connecting(known))
        // A restored link and a dropped one reconnect too, never scan.
        _ = machine.handle(.linkUp(known))
        _ = machine.handle(.ready(known))
        #expect(machine.handle(.disconnected(known, .linkLost(nil))).allSatisfy { $0 != .scan })
        #expect(machine.state == .disconnected(known, .linkLost(nil)))
        var restored = ConnectionMachine()
        #expect(restored.handle(.restored(known)).isEmpty)
        #expect(restored.handle(.availability(.poweredOn)).allSatisfy { $0 != .scan })
    }
}

/// Regression case `restored-pendant-other-iphone`: a new iPhone starts with the pendant its predecessor paired. A
/// Bluetooth id means nothing on another iPhone, so waiting for it alone showed "Found one" and never ended.
@Suite struct PairingWithOneRemembered {
    private func remembering(_ id: UUID) -> ConnectionMachine {
        var machine = ConnectionMachine()
        _ = machine.handle(.availability(.poweredOn))
        _ = machine.handle(.start(knownDevice: id))
        return machine
    }

    @Test func pairingScansBesideTheRememberedOneAndAsksBeforeTakingAnother() {
        let (old, new) = (UUID(), DiscoveredPendant(id: UUID(), name: "Pendant"))
        var machine = remembering(old)
        #expect(machine.found == nil, "a pending connect finds nothing")
        #expect(machine.handle(.pair) == [.scan, .connect(old)])
        #expect(machine.state == .scanning && machine.found == nil)
        // Even alone it may be a neighbour's, his own being flat: nothing connects before his pick.
        #expect(machine.handle(.discovered([new])) == [.stopScan])
        #expect(machine.state == .choosing([new]) && machine.device == old && machine.found == nil)
        #expect(machine.handle(.choose(new.id)) == [.disconnect, .connect(new.id)])
        #expect(machine.found == new.id)
        // The old pending connect ending late changes nothing.
        #expect(machine.handle(.disconnected(old, .cancelled)).isEmpty)
        #expect(machine.state == .connecting(new.id))
    }

    @Test func theRememberedOneComingBackIsTakenFirst() {
        let old = UUID()
        let neighbour = DiscoveredPendant(id: UUID(), name: "Pendant", rssi: -30)
        var machine = remembering(old)
        _ = machine.handle(.pair)
        #expect(machine.handle(.linkUp(old)) == [.stopScan])
        #expect(machine.found == old && machine.state == .discovering(old))
        // Heard with a closer neighbour's: this phone's own, never a question.
        var heard = remembering(old)
        _ = heard.handle(.pair)
        #expect(
            heard.handle(.discovered([neighbour, DiscoveredPendant(id: old, name: nil)]))
                == [.stopScan, .connect(old)])
        // Two others: nothing connects before his pick.
        var two = remembering(old)
        _ = two.handle(.pair)
        #expect(
            two.handle(.discovered([neighbour, DiscoveredPendant(id: UUID(), name: nil)])) == [.stopScan])
        #expect(two.handle(.choose(neighbour.id)) == [.disconnect, .connect(neighbour.id)])
    }

    @Test func hearingNothingEndsAndLeavingWaitsForTheRememberedOneAgain() {
        let old = UUID()
        var machine = remembering(old)
        _ = machine.handle(.pair)
        #expect(machine.handle(.scanTimedOut) == [.stopScan])
        #expect(machine.state == .scanTimedOut)
        #expect(machine.handle(.disconnected(old, .cancelled)).isEmpty && machine.state == .scanTimedOut)
        #expect(machine.handle(.pair) == [.scan, .connect(old)], "Look again scans again")
        #expect(machine.handle(.cancelPairing(returningTo: old)) == [.stopScan, .connect(old)])
        #expect(machine.state == .connecting(old))
        // Left with another one half paired: that one is let go.
        _ = machine.handle(.pair)
        let other = DiscoveredPendant(id: UUID(), name: nil)
        _ = machine.handle(.discovered([other]))
        _ = machine.handle(.choose(other.id))
        #expect(machine.handle(.cancelPairing(returningTo: old)) == [.disconnect, .connect(old)])
        #expect(machine.device == old && machine.found == nil)
    }

    @Test func aLivePendantIsNeverDisturbedByPairing() {
        let old = UUID()
        var machine = remembering(old)
        _ = machine.handle(.linkUp(old))
        #expect(machine.handle(.pair).isEmpty)
        _ = machine.handle(.ready(old))
        #expect(machine.handle(.pair).isEmpty)
        #expect(machine.handle(.cancelPairing(returningTo: old)).isEmpty)
        #expect(machine.handle(.cancelPairing(returningTo: UUID())).isEmpty, "paired just as he left")
        #expect(machine.state == .ready(old))
        // Lost later, it was found before, not now.
        _ = machine.handle(.disconnected(old, .linkLost(nil)))
        #expect(machine.found == nil)
    }

    @Test func withBluetoothOffPairingScansOnceItIsOn() {
        let old = UUID()
        var machine = ConnectionMachine()
        _ = machine.handle(.start(knownDevice: old))
        _ = machine.handle(.availability(.poweredOff))
        #expect(machine.handle(.pair).isEmpty)
        #expect(machine.handle(.availability(.poweredOn)) == [.scan, .connect(old)])
        // Left while Bluetooth is off: back on, it only waits for the remembered one.
        _ = machine.handle(.availability(.poweredOff))
        _ = machine.handle(.cancelPairing(returningTo: old))
        #expect(machine.handle(.availability(.poweredOn)) == [.connect(old)])
    }

    @Test func aReplacementAlreadyFoundIsNotScannedForAgain() {
        var machine = remembering(UUID())
        _ = machine.handle(.forget)
        let new = DiscoveredPendant(id: UUID(), name: nil)
        _ = machine.handle(.discovered([new]))
        #expect(machine.handle(.pair) == [.connect(new.id)])
        #expect(machine.found == new.id)
    }

    @Test func aNewPhonePairsThePendantItsPredecessorPaired() async {
        let harness = Harness(.acknowledge)
        let restored = UUID()
        await harness.run(knownDevice: restored) {
            // Launched long before he taps Pair.
            #expect(await eventually { await harness.status().connection == .connecting(restored) })
            await harness.coordinator.pair()
            #expect(
                await eventually {
                    if case .choosing = await harness.status().connection { true } else { false }
                })
            #expect(await harness.fake.connectionCount == 0, "nothing is read before his pick")
            await harness.coordinator.choose(harness.fake.id)
            #expect(
                await eventually {
                    await harness.status().connection == .ready(harness.fake.id)
                })
            #expect(await harness.status().foundPendant == harness.fake.id)
        }
    }
}

extension ChoosingPendant {
    @Test func theCoordinatorWaitsForHisPickThenPairs() async {
        let harness = Harness(.acknowledge)
        let neighbour = DiscoveredPendant(id: UUID(), name: "Pendant", rssi: -80)
        await harness.fake.setNeighbours([neighbour])
        await harness.run {
            #expect(
                await eventually {
                    if case .choosing(let heard) = await harness.status().connection { return heard.count == 2 }
                    return false
                })
            #expect(await harness.fake.connectionCount == 0)
            await harness.coordinator.choose(harness.fake.id)
            #expect(
                await eventually {
                    if case .ready = await harness.status().connection { return true }
                    return false
                })
        }
    }

    @Test func aKnownPendantWithNeighboursReconnectsAsBefore() async {
        let harness = Harness(.acknowledge)
        await harness.fake.setNeighbours([DiscoveredPendant(id: UUID(), name: "Pendant")])
        await harness.run(knownDevice: harness.fake.id) {
            #expect(
                await eventually {
                    if case .ready = await harness.status().connection { return true }
                    return false
                })
        }
    }

    @Test func theScanAsksForTheModelBeingPairedAlone() async {
        // An Omi and a Limitless nearby: pairing an Omi scans for the Omi's service only, so the Limitless is never
        // heard and never makes a picker (`CoreBluetoothTransport.scan(for:)`).
        let spy = ScanSpy()
        let coordinator = DrainCoordinator(
            transport: spy, sink: TestSink(), deviceID: { _ in Harness.deviceID },
            configuration: CaptureConfiguration())
        let runner = Task { await coordinator.run(knownDevice: nil) }
        defer { runner.cancel() }
        await coordinator.reconnect(scanning: .omi)
        #expect(await eventually { await spy.kinds == [.omi] })
    }
}

/// Bluetooth on, records which model each scan asked for, hears nothing.
private actor ScanSpy: PendantTransport {
    nonisolated let events: AsyncStream<TransportEvent>
    private let continuation: AsyncStream<TransportEvent>.Continuation
    private(set) var kinds: [DeviceKind?] = []

    init() { (events, continuation) = AsyncStream.makeStream() }

    func start() { continuation.yield(.availability(.poweredOn)) }
    func scan(for kind: DeviceKind?) { kinds.append(kind) }
    func stopScan() { /* no-op */  }
    func connect(_ id: UUID) { /* no-op */  }
    func disconnect() { /* no-op */  }
    func write(_ bytes: Data, to target: WriteTarget) async throws(TransportError) { throw .notReady }
    func readBattery() { /* no-op */  }
}
