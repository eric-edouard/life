import Foundation
import LifeActions
import LifeWire
@testable import MacLink
import Testing

@Suite("BackupKeyReveal")
struct BackupKeyRevealTests {
    private static let backupA = BackupKeys.Kept(id: "0123456789abcdef", place: "iCloud Drive", keptAt: nil)
    private static let backupB = BackupKeys.Kept(id: "fedcba9876543210", place: "OneDrive", keptAt: nil)
    private static let pairingOne = PairedLife(
        origin: URL(string: "http://127.0.0.1:4100")!, clientID: "client-one", generation: 1)
    private static let pairingSameMacRePaired = PairedLife(
        origin: URL(string: "http://127.0.0.1:4100")!, clientID: "client-one", generation: 2)
    private static let pairingTwo = PairedLife(
        origin: URL(string: "http://127.0.0.1:4100")!, clientID: "client-two", generation: 2)

    @MainActor
    @Test func revealsSavedKeyOfflineAndPairedAfterOwnerCheck() async {
        let reveal = BackupKeyReveal()
        reveal.sync(pairing: nil, isActive: true, canKeep: true, listKeys: { [Self.backupA] })
        #expect(reveal.kept == [Self.backupA])

        let offlineTask = reveal.show(
            Self.backupA, pairing: nil, isActive: true, canKeep: true, biometryName: "Face ID", deviceName: "iPhone",
            authenticate: { _ in true }, readKey: { _ in "synthetic-offline-key" })
        await offlineTask?.value
        #expect(reveal.shown == .init(id: Self.backupA.id, key: "synthetic-offline-key"))
        #expect(reveal.refused == nil)

        // Pairing from unpaired clears the previously revealed key.
        reveal.setPairing(Self.pairingOne)
        #expect(reveal.shown == nil)

        let pairedTask = reveal.show(
            Self.backupA, pairing: Self.pairingOne, isActive: true, canKeep: true, biometryName: "Face ID",
            deviceName: "iPhone", authenticate: { _ in true }, readKey: { _ in "synthetic-paired-key" })
        await pairedTask?.value
        #expect(reveal.shown == .init(id: Self.backupA.id, key: "synthetic-paired-key"))
    }

    @MainActor
    @Test(arguments: [
        BackupKeyRevealTests.pairingTwo,
        BackupKeyRevealTests.pairingSameMacRePaired,
        nil,
    ])
    func hidesRevealedKeyAndClearsRefusalOnPairingChange(nextPairing: PairedLife?) async {
        let reveal = BackupKeyReveal(kept: [Self.backupA])
        reveal.sync(pairing: Self.pairingOne, isActive: true, canKeep: true, listKeys: { [Self.backupA] })

        let task = reveal.show(
            Self.backupA, pairing: Self.pairingOne, isActive: true, canKeep: true, biometryName: "Face ID",
            deviceName: "iPhone", authenticate: { _ in true }, readKey: { _ in "synthetic-key" })
        await task?.value
        #expect(reveal.shown?.key == "synthetic-key")

        reveal.setPairing(nextPairing)
        #expect(reveal.shown == nil)
        #expect(reveal.refused == nil)
    }

    @MainActor
    @Test func discardsLateAuthResultWhenPairingChangesDuringPrompt() async {
        let reveal = BackupKeyReveal(kept: [Self.backupA])
        reveal.sync(pairing: Self.pairingOne, isActive: true, canKeep: true, listKeys: { [Self.backupA] })

        let gate = AuthGate()
        var readCalled = false
        let task = reveal.show(
            Self.backupA, pairing: Self.pairingOne, isActive: true, canKeep: true, biometryName: "Face ID",
            deviceName: "iPhone",
            authenticate: { _ in await gate.wait() },
            readKey: { _ in
                readCalled = true
                return "synthetic-late-key"
            })

        await gate.waitUntilStarted()
        reveal.setPairing(Self.pairingTwo)
        await gate.finish(true)
        await task?.value

        #expect(!readCalled)
        #expect(reveal.shown == nil)
        #expect(reveal.refused == nil)
    }

    @MainActor
    @Test func hidesOnInactiveAndDiscardsLateAuthResultWhileInactive() async {
        let reveal = BackupKeyReveal(kept: [Self.backupA])
        reveal.sync(pairing: Self.pairingOne, isActive: true, canKeep: true, listKeys: { [Self.backupA] })

        let first = reveal.show(
            Self.backupA, pairing: Self.pairingOne, isActive: true, canKeep: true, biometryName: "Face ID",
            deviceName: "iPhone", authenticate: { _ in true }, readKey: { _ in "synthetic-key" })
        await first?.value
        #expect(reveal.shown != nil)

        reveal.setActive(false)
        #expect(reveal.shown == nil)

        reveal.setActive(true)
        let gate = AuthGate()
        var readCalled = false
        let second = reveal.show(
            Self.backupA, pairing: Self.pairingOne, isActive: true, canKeep: true, biometryName: "Face ID",
            deviceName: "iPhone",
            authenticate: { _ in await gate.wait() },
            readKey: { _ in
                readCalled = true
                return "synthetic-background-key"
            })

        await gate.waitUntilStarted()
        reveal.setActive(false)
        await gate.finish(true)
        await second?.value

        #expect(!readCalled)
        #expect(reveal.shown == nil)
        #expect(reveal.refused == nil)
    }

    @MainActor
    @Test func newerTapSupersedesEarlierInFlightAuth() async {
        let reveal = BackupKeyReveal(kept: [Self.backupA, Self.backupB])
        reveal.sync(
            pairing: Self.pairingOne, isActive: true, canKeep: true, listKeys: { [Self.backupA, Self.backupB] })

        let gateA = AuthGate()
        let taskA = reveal.show(
            Self.backupA, pairing: Self.pairingOne, isActive: true, canKeep: true, biometryName: "Face ID",
            deviceName: "iPhone", authenticate: { _ in await gateA.wait() }, readKey: { _ in "key-a" })
        await gateA.waitUntilStarted()

        let taskB = reveal.show(
            Self.backupB, pairing: Self.pairingOne, isActive: true, canKeep: true, biometryName: "Face ID",
            deviceName: "iPhone", authenticate: { _ in true }, readKey: { _ in "key-b" })
        await taskB?.value
        #expect(reveal.shown == .init(id: Self.backupB.id, key: "key-b"))

        await gateA.finish(true)
        await taskA?.value
        #expect(reveal.shown == .init(id: Self.backupB.id, key: "key-b"))
    }

    @MainActor
    @Test func macRefusesToListOrRevealPhoneKeys() async {
        let reveal = BackupKeyReveal(kept: [Self.backupA])
        var listCalled = false
        var authCalled = false
        var readCalled = false

        reveal.sync(pairing: Self.pairingOne, isActive: true, canKeep: false) {
            listCalled = true
            return [Self.backupA]
        }
        #expect(!listCalled)
        #expect(reveal.kept.isEmpty)

        let task = reveal.show(
            Self.backupA, pairing: Self.pairingOne, isActive: true, canKeep: false, biometryName: "Touch ID",
            deviceName: "Mac",
            authenticate: { _ in
                authCalled = true
                return true
            },
            readKey: { _ in
                readCalled = true
                return "never"
            })
        await task?.value

        #expect(!authCalled)
        #expect(!readCalled)
        #expect(reveal.shown == nil)
    }

    @MainActor
    @Test func reloadUpdatesListInPlaceWithoutHidingStillPresentKey() async {
        let reveal = BackupKeyReveal()
        reveal.sync(pairing: Self.pairingOne, isActive: true, canKeep: true, listKeys: { [Self.backupA] })

        let task = reveal.show(
            Self.backupA, pairing: Self.pairingOne, isActive: true, canKeep: true, biometryName: "Face ID",
            deviceName: "iPhone", authenticate: { _ in true }, readKey: { _ in "key-a" })
        await task?.value
        #expect(reveal.shown == .init(id: Self.backupA.id, key: "key-a"))

        reveal.reload(canKeep: true, listKeys: { [Self.backupB, Self.backupA] })
        #expect(reveal.kept == [Self.backupB, Self.backupA])
        #expect(reveal.shown == .init(id: Self.backupA.id, key: "key-a"))

        reveal.reload(canKeep: true, listKeys: { [Self.backupB] })
        #expect(reveal.shown == nil)
    }
}

private actor AuthGate {
    private var started = false
    private var startedWaiter: CheckedContinuation<Void, Never>?
    private var resultWaiter: CheckedContinuation<Bool, Never>?
    private var pendingResult: Bool?

    func wait() async -> Bool {
        started = true
        startedWaiter?.resume()
        startedWaiter = nil
        if let pendingResult {
            self.pendingResult = nil
            return pendingResult
        }
        return await withCheckedContinuation { continuation in
            resultWaiter = continuation
        }
    }

    func waitUntilStarted() async {
        if started { return }
        await withCheckedContinuation { continuation in
            startedWaiter = continuation
        }
    }

    func finish(_ passed: Bool) {
        if let resultWaiter {
            self.resultWaiter = nil
            resultWaiter.resume(returning: passed)
        } else {
            pendingResult = passed
        }
    }
}
