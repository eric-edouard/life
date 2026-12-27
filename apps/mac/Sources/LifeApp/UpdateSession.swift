import Foundation
import LifeAppWire
import MacRecovery
import Sparkle

@MainActor final class UpdateSession {
    /// Keep an issued offerId valid for the lifetime of the offer (up to 24h) instead of rotating every 60s.
    static let offerLifetimeMs: Int64 = 86_400_000
    static let phonePreviewLimit = 2000

    let started = Files.now
    let root: URL
    var status: UpdateStatus
    private var issued: Int64 = 0
    private var recoveryIssued: Int64 = 0
    private var answer: ((SPUUserUpdateChoice) -> Void)?
    private(set) var generation = UUID()
    private(set) var remote: Transaction?
    var candidate: Transaction?
    var pendingRetryTarget: String?
    var size: UInt64 = 0
    var downloadedBytes: Int = 0
    var expectedBytes: Int?
    var ready = false
    var onActiveChanged: ((Bool) -> Void)?
    private var lastReportedActive = false

    init(root: URL = Files.root) {
        self.root = root
        status = UpdateStatus(
            current: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
    }

    var canPublish: Bool { root != Files.root || Bundle.main.bundleURL.path == Files.app.path }

    /// True while an accepted update (phone or local) is preparing, downloading, waiting or installing.
    var isActive: Bool {
        remote != nil || ["downloading", "waiting", "installing"].contains(status.phase)
    }

    private func syncActive() {
        let active = isActive
        guard active != lastReportedActive else { return }
        lastReportedActive = active
        onActiveChanged?(active)
    }

    /// Bounds release notes to `limit` UTF-16 code units for the phone wire, cutting cleanly at a whole line boundary.
    static func phonePreviewNotes(_ raw: String?, limit: Int = phonePreviewLimit) -> String? {
        guard let raw else { return nil }
        let normalized =
            raw
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else { return nil }
        guard normalized.utf16.count > limit else { return normalized }
        let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false)
        var kept: [Substring] = []
        var total = 0
        for line in lines {
            let added = kept.isEmpty ? line.utf16.count : line.utf16.count + 1
            if total + added > limit { break }
            kept.append(line)
            total += added
        }
        if !kept.isEmpty {
            let joined = kept.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty { return joined }
        }
        // Single first line exceeds limit: trim cleanly on Unicode scalar boundaries and append ellipsis.
        let budget = max(1, limit - 1)
        var scalarCount = 0
        var endIndex = normalized.startIndex
        for idx in normalized.unicodeScalars.indices {
            let scalar = normalized.unicodeScalars[idx]
            if scalarCount + scalar.utf16.count > budget { break }
            scalarCount += scalar.utf16.count
            endIndex = normalized.unicodeScalars.index(after: idx)
        }
        return String(normalized[..<endIndex]).trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }

    static func failureReason(for error: any Error) -> String {
        let nsError = error as NSError
        if nsError.domain == NSCocoaErrorDomain && nsError.code == NSFileWriteOutOfSpaceError
            || nsError.domain == NSPOSIXErrorDomain && nsError.code == Int(ENOSPC)
        {
            return "disk_space"
        }
        if nsError.domain == NSCocoaErrorDomain && nsError.code == NSFileWriteNoPermissionError
            || nsError.domain == NSPOSIXErrorDomain && (nsError.code == Int(EACCES) || nsError.code == Int(EPERM))
        {
            return "permission"
        }
        if nsError.domain == NSURLErrorDomain || nsError.domain == SUSparkleErrorDomain {
            return "download"
        }
        return "unknown"
    }

    static func isUserCancelled(_ tx: Transaction, root: URL = Files.root) -> Bool {
        Files.read(UUID.self, root.appending(path: tx.id.uuidString).appending(path: "user-cancel")) == tx.id
    }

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
            syncActive()
        }
    }

    func publish() {
        syncActive()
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
        syncActive()
    }

    func disable() {
        candidate = nil
        pendingRetryTarget = nil
        status = UpdateStatus(current: status.current)
        if remote != nil {
            fail()
        } else {
            syncActive()
        }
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
            notes: Self.phonePreviewNotes(notes),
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

    func issueRecoveryOffer(now: Int64 = Files.now) {
        status.recoveryOfferId = UUID().uuidString.lowercased()
        recoveryIssued = now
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
        guard now >= issued, now - issued < Self.offerLifetimeMs else { rotate(); return nil }
        guard let decision else { return nil }
        guard decision.offerId == id, decision.at >= issued, decision.at <= now, now - decision.at < 60000
        else { rotate(); return nil }
        status.offerId = nil
        return decision.action
    }

    func recoveryChoice(now: Int64) -> Decision.Action? {
        guard let id = status.recoveryOfferId else { return nil }
        let file = root.appending(path: "decision-\(id).json")
        let decision = Files.read(Decision.self, file)
        if decision != nil || FileManager.default.fileExists(atPath: file.path) {
            guard unlink(file.path) == 0 else { return nil }
        }
        guard let decision else { return nil }
        guard decision.recoveryOfferId == id, decision.action == .retry || decision.action == .skip,
            decision.at >= recoveryIssued, decision.at <= now, now - decision.at < 60000
        else { return nil }
        status.recoveryOfferId = nil
        return decision.action
    }

    func takeCancel(now: Int64) -> Bool {
        guard let attemptId = status.attemptId, ["waiting", "downloading"].contains(status.phase) else { return false }
        let file = root.appending(path: "decision-cancel-\(attemptId).json")
        let decision = Files.read(Decision.self, file)
        if decision != nil || FileManager.default.fileExists(atPath: file.path) {
            guard unlink(file.path) == 0 else { return false }
        }
        guard let decision else { return false }
        return decision.action == .cancel && decision.attemptId == attemptId
            && decision.at <= now && now - decision.at < 60000
    }

    func begin(_ tx: Transaction) {
        remote = tx
        downloadedBytes = 0
        expectedBytes = nil
        status.attemptId = tx.id.uuidString.lowercased()
        status.startedAt = Files.now
        status.stage = "preparing"
        status.stageAt = Files.now
        status.reason = nil
        status.requiredBytes = nil
        status.dataState = nil
        status.recoveryOfferId = nil
        status.capabilities = ["check", "cancel"]
        status.phase = "waiting"
        publish()
    }

    /// Cancels an active waiting/downloading remote attempt cleanly without marking `failed` or suppressing future offers.
    func cancelRemote() {
        if let remote {
            let folder = root.appending(path: remote.id.uuidString)
            do {
                if FileManager.default.fileExists(atPath: folder.path) {
                    try Files.save(remote.id, folder.appending(path: "user-cancel"))
                    try Files.save(remote.id, folder.appending(path: "cancel"))
                }
            } catch {
                HelperRead.log(error)
            }
        }
        remote = nil
        ready = false
        status.attemptId = nil
        status.startedAt = nil
        status.stage = nil
        status.stageAt = nil
        status.reason = nil
        status.requiredBytes = nil
        status.progress = nil
        status.offerId = nil
        status.recoveryOfferId = nil
        status.dataState = nil
        status.deferred = true
        status.phase = "desktop"
        status.capabilities = ["check"]
        publish()
    }

    func fail(reason: String = "unknown", requiredBytes: Int64? = nil, dataState: String? = "untouched") {
        if let remote {
            do {
                try Files.save(remote.id, root.appending(path: remote.id.uuidString).appending(path: "cancel"))
            } catch {
                HelperRead.log(error)
            }
        }
        remote = nil
        ready = false
        status.phase = "failed"
        status.stage = nil
        status.stageAt = nil
        status.progress = nil
        status.offerId = nil
        status.reason = reason
        status.requiredBytes = requiredBytes
        status.dataState = dataState
        if dataState == "untouched", status.target != nil {
            issueRecoveryOffer()
            status.capabilities = ["check", "retry"]
        } else {
            status.recoveryOfferId = nil
            status.capabilities = ["check"]
        }
        publish()
    }

    func reset() {
        generation = UUID(); answer = nil; remote = nil; candidate = nil; ready = false; status.offerId = nil
        syncActive()
    }
}
