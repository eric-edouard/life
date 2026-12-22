import Foundation
import LifeAppWire
import MacRecovery
import Sparkle

@MainActor final class UpdateSession {
    let started = Files.now
    let root: URL
    var status: UpdateStatus
    private var issued: Int64 = 0
    private var answer: ((SPUUserUpdateChoice) -> Void)?
    private(set) var generation = UUID()
    private(set) var remote: Transaction?
    var candidate: Transaction?
    var size: UInt64 = 0
    var downloadedBytes: Int = 0
    var expectedBytes: Int?
    var ready = false

    init(root: URL = Files.root) {
        self.root = root
        status = UpdateStatus(
            current: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
    }

    var canPublish: Bool { root != Files.root || Bundle.main.bundleURL.path == Files.app.path }

    func takeCheck(enabled: Bool, now: Int64) -> Bool {
        let file = root.appending(path: "check.json")
        let requested = Files.read(Int64.self, file)
        guard unlink(file.path) == 0, enabled, remote == nil, let requested,
            requested > 0, requested <= now, now - requested < 60000
        else { return false }
        return ["current", "desktop", "available", "updated", "rolledBack", "failed"].contains(status.phase)
    }

    func expect(_ length: UInt64) {
        guard length > 0, length <= UInt64(Int.max) else { return }
        expectedBytes = Int(length)
        showBytes()
    }

    func receive(_ length: UInt64) {
        guard length <= UInt64(Int.max) else { return }
        downloadedBytes += Int(length)
        showBytes()
    }

    /// Never past the total: a feed's length can run short of the bytes that come.
    private func showBytes() {
        status.progress = UpdateProgress(
            completed: min(downloadedBytes, expectedBytes ?? downloadedBytes), total: expectedBytes, unit: "bytes")
    }

    /// Accepted on this Mac: downloaded, and Sparkle waits for "Install and Relaunch". `endDownload` takes it back to
    /// `desktop` when the prompt is closed instead.
    func awaitRelaunch() {
        status.progress = nil
        status.phase = "waiting"
        publish()
    }

    func beginLocalInstall() {
        status.phase = "installing"
        publish()
    }

    func endDownload() {
        guard ["downloading", "waiting"].contains(status.phase) else { return }
        if remote != nil {
            fail()
        } else {
            status.phase = "desktop"
            status.progress = nil
            status.deferred = true
        }
    }

    func publish() {
        guard canPublish else { return }
        status.at = Files.now
        do { try Files.save(status, root.appending(path: "status.json")) } catch { HelperRead.log(error) }
    }

    /// Life ran again after a parked update, so its record was cleared (`clearParkedUpdate`, the server's).
    func clearParked() {
        guard remote == nil, status.phase == "manual",
            !FileManager.default.fileExists(atPath: root.appending(path: "transaction.json").path)
        else { return }
        let refused = RefusedRelease.target(for: status.current, root: root)
        status = UpdateStatus(current: status.current, phase: refused == nil ? "current" : "failed", target: refused)
    }

    func disable() {
        candidate = nil
        status = UpdateStatus(current: status.current)
        if remote != nil { fail() }
    }

    func offer(
        target: String,
        notes: String?,
        eligible: Bool,
        reply: @escaping (SPUUserUpdateChoice) -> Void
    ) -> UUID {
        let old = answer
        generation = UUID(); answer = reply
        downloadedBytes = 0; expectedBytes = nil
        status = UpdateStatus(
            current: status.current, phase: eligible ? "available" : "desktop", target: target,
            notes: notes.map { String(decoding: $0.utf16.prefix(1999), as: UTF16.self) },
            capabilities: eligible ? ["check", "skip"] : ["check"],
            lastCheckedAt: Files.now)
        if eligible { rotate() }
        publish()
        old?(.dismiss)
        return generation
    }

    func rotate() {
        status.offerId = UUID().uuidString.lowercased()
        issued = Files.now
    }

    func take(_ id: UUID) -> ((SPUUserUpdateChoice) -> Void)? {
        guard generation == id, let answer else { return nil }
        self.answer = nil; status.offerId = nil; candidate = nil
        return answer
    }

    func choice(now: Int64) -> Decision.Action? {
        guard let id = status.offerId else { return nil }
        let file = root.appending(path: "decision-\(id).json")
        let decision = Files.read(Decision.self, file)
        if decision != nil || FileManager.default.fileExists(atPath: file.path) {
            guard unlink(file.path) == 0 else { return nil }
        }
        guard now >= issued, now - issued < 60000 else { rotate(); return nil }
        guard let decision else { return nil }
        guard decision.offerId == id, decision.at >= issued, decision.at <= now, now - decision.at < 60000
        else { rotate(); return nil }
        status.offerId = nil
        return decision.action
    }

    func begin(_ tx: Transaction) {
        remote = tx
        downloadedBytes = 0
        expectedBytes = nil
        status.attemptId = tx.id.uuidString.lowercased()
        status.startedAt = Files.now
        status.stage = "preparing"
        status.stageAt = Files.now
        status.capabilities = ["check"]
        status.phase = "waiting"
        publish()
    }

    func fail() {
        if let remote {
            do {
                try Files.save(remote.id, root.appending(path: remote.id.uuidString).appending(path: "cancel"))
            } catch {
                HelperRead.log(error)
            }
        }
        status.phase = "failed"; status.stage = nil; status.progress = nil
        status.offerId = nil; status.capabilities = ["check"]; publish()
    }

    func reset() {
        generation = UUID(); answer = nil; remote = nil; candidate = nil; ready = false; status.offerId = nil
    }
}
