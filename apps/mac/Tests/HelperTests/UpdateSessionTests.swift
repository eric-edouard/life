import Foundation
import LifeAppWire
import Sparkle
import Testing
@testable import LifeApp
@testable import MacRecovery

@MainActor struct UpdateSessionTests {
    private func isolated() throws -> URL {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString).resolvingSymlinksInPath()
        try Files.prepare(root)
        return root
    }

    @Test func requestedCheckIsOneShotAndCannotAnswerAnOffer() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        let file = root.appending(path: "check.json")
        var count = 0
        let tick = { driver.tick { count += 1 } }
        try Files.save(Files.now, file)
        tick()
        driver.automatic = true
        for at in [Files.now - 61000, Files.now + 61000, Int64.min] {
            try Files.save(at, file)
            tick()
        }
        session.status.phase = "waiting"
        try Files.save(Files.now, file)
        tick()
        session.status.phase = "current"
        tick()
        #expect(count == 0)
        _ = session.offer(target: "1.2.3", notes: nil, eligible: false) { _ in Issue.record("unexpected reply") }
        try Files.save(Files.now, file)
        tick()
        tick()
        #expect(count == 1)
    }

    @Test func singleWinner() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        var choices: [SPUUserUpdateChoice] = []
        let first = session.offer(target: "1.2.3", notes: nil, eligible: true) { choices.append($0) }
        let second = session.offer(target: "1.2.4", notes: nil, eligible: true) { choices.append($0) }
        session.take(first)?(.install)
        let id = try #require(session.status.offerId)
        try Files.save(
            Decision(offerId: id, action: .later, at: Files.now), root.appending(path: "decision-\(id).json"))
        #expect(session.choice(now: Files.now) == .later)
        #expect(session.choice(now: Files.now) == nil)
        session.take(second)?(.dismiss)
        session.take(second)?(.install)
        #expect(choices == [.dismiss, .dismiss])
    }

    @Test func expiryAndOptOut() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let generation = session.offer(target: "1.2.3", notes: nil, eligible: true) { _ in
            Issue.record("unexpected reply")
        }
        for at in [Files.now - 61000, Files.now + 61000] {
            let id = try #require(session.status.offerId)
            try Files.save(Decision(offerId: id, action: .update, at: at), root.appending(path: "decision-\(id).json"))
            #expect(session.choice(now: Files.now) == nil)
            #expect(session.status.offerId != id)
        }
        let current = session.status.offerId
        #expect(session.choice(now: Files.now + 60000) == nil)
        #expect(session.status.offerId != current)
        session.disable()
        #expect(session.status.offerId == nil)
        #expect(session.take(generation) != nil)
    }

    @Test func desktopOnly() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let tx = Transaction(old: "1.0.0", target: "1.1.0", shape: String(repeating: "0", count: 64))
        #expect(!tx.rehearsed)
        #expect(!tx.eligible(size: 123456))
        #expect(throws: (any Error).self) { try Files.team(root, app: true) }
        let session = UpdateSession(root: root)
        _ = session.offer(target: tx.target, notes: String(repeating: "a", count: 3000), eligible: false) { _ in
            Issue.record("unexpected reply")
        }
        let status = try #require(Files.read(UpdateStatus.self, root.appending(path: "status.json")))
        #expect(status.phase == "desktop")
        #expect(status.offerId == nil)
        #expect(status.notes?.count == 1999)
    }

    @Test func sparkleCallbacks() async throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        let tx = Transaction(old: "1.0.0", target: "1.1.0", shape: "")
        session.begin(tx)
        var cancelled = 0
        driver.showDownloadInitiated { cancelled += 1 }
        #expect(cancelled == 1)
        let result: SPUUserUpdateChoice = await withCheckedContinuation { continuation in
            driver.showReady { continuation.resume(returning: $0) }
        }
        #expect(result == .skip)
        var acknowledged = 0
        driver.showUpdaterError(RecoveryError.unsafe) { acknowledged += 1 }
        #expect(session.status.phase == "failed")
        driver.dismissUpdateInstallation()
        #expect(session.remote == nil)
        session.begin(tx)
        driver.showUpdateInstalledAndRelaunched(true) { acknowledged += 1 }
        #expect(session.status.phase == "checking")
        driver.dismissUpdateInstallation()
        session.begin(tx)
        driver.showUpdateNotFoundWithError(RecoveryError.unsafe) { acknowledged += 1 }
        #expect(acknowledged == 3)
    }

    @Test func localCancellationIsDeferredAndDevelopmentCannotPublish() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        session.status.phase = "downloading"
        session.endDownload()
        #expect(session.status.phase == "desktop" && session.status.deferred == true)
        #expect(!UpdateSession().canPublish)
    }

    @Test func recoveryAfterInterruption() throws {
        var tx = Transaction(old: "1.0.0", target: "1.1.0", shape: "")
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let journal = root.appending(path: "transaction.json")
        func resume(
            _ phase: Transaction.Phase, installed: String?, quiet: Bool = true, elapsed: Int64 = 600000,
            cancelled: Bool = false, running: Bool = false, stable: Bool = false
        ) throws -> Transaction.Phase {
            tx.phase = phase
            try Files.save(tx, journal)
            let resumed = try #require(Files.read(Transaction.self, journal))
            return resumed.nextPhase(
                elapsed: elapsed, quiet: quiet, installed: installed, cancelled: cancelled, running: running,
                stable: stable)
        }
        #expect(try resume(.prepared, installed: "1.0.0") == .failed)
        #expect(try resume(.installing, installed: "1.0.0", elapsed: 100, cancelled: true, running: true) == .failed)
        #expect(try resume(.installing, installed: "1.0.0") == .restarting)
        #expect(try resume(.restarting, installed: "1.0.0", stable: true) == .failed)
        #expect(try resume(.installing, installed: nil, quiet: false) == .manual)
        #expect(try resume(.installing, installed: nil) == .restoring)
        #expect(try resume(.installing, installed: "1.2.0") == .manual)
        #expect(try resume(.installing, installed: "1.1.0") == .validating)
        #expect(try resume(.validating, installed: "1.1.0", elapsed: 200000) == .validating)
        #expect(try resume(.validating, installed: "1.1.0", stable: true) == .updated)
        #expect(try resume(.validating, installed: "1.1.0") == .restoring)
        #expect(try resume(.restoring, installed: "1.0.0") == .restored)
        #expect(try resume(.restored, installed: "1.0.0") == .manual)
        #expect(try resume(.restored, installed: "1.0.0", stable: true) == .rolledBack)
        #expect(try resume(.manual, installed: "1.0.0", stable: true) == .manual)
    }

    @Test func healthWindow() {
        var observation = Observation()
        let attempt = UUID()
        func sample(_ now: Int64, gateway: Int32 = 7, serving: Int32 = 7) -> Bool {
            var health = Health(
                attempt: attempt, version: "2.0.0", gateway: gateway, workers: [gateway, 8], started: 100)
            health.at = now
            return observation.stable(
                health, serving: Serving(pid: serving, at: now), attempt: attempt, version: "2.0.0", after: 90, now: now
            )
        }
        for time: Int64 in stride(from: 1000, through: 81000, by: 10000) { #expect(!sample(time)) }
        #expect(!sample(91000, serving: 42))
        for time: Int64 in stride(from: 101000, through: 181000, by: 10000) { #expect(!sample(time)) }
        #expect(sample(191000))
        #expect(!sample(192000, gateway: 9, serving: 9))
        #expect(!sample(300000, gateway: 9, serving: 9))
    }
}
