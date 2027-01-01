import Foundation
import LifeAppCore
import LifeAppWire
import MacRecovery
import Sparkle

@MainActor final class UpdateSession {
    /// Keep an issued offerId valid for the lifetime of the offer (up to 24h) instead of rotating every 60s.
    static let offerLifetimeMs: Int64 = 86_400_000
    static let phonePreviewLimit = 2000

    let started = Files.now
    /// Read each time: it moves when Life's folder is encrypted while this Life runs.
    var root: URL { fixedRoot ?? Files.root }
    private let fixedRoot: URL?
    var status: UpdateStatus
    private(set) var issued: Int64 = 0
    /// The offer on screen is being looked up again, and Sparkle's own session for it is over or ending.
    private(set) var refresh: Refresh?
    struct Refresh { var isChecking = false }
    /// False for an install Sparkle resumed: dismissing its question would install it at quit.
    var canRefresh = true
    /// Skipped while Sparkle had no session to tell: said when it next finds that version.
    var pendingSkipTarget: String?
    private var offeredAt: Int64 = 0
    private var recoveryIssued: Int64 = 0
    private var answer: ((SPUUserUpdateChoice) -> Void)?
    private(set) var generation = UUID()
    private(set) var remote: Transaction?
    private(set) var activeSparkleAttemptId: UUID?
    var isCancellingSparkleSession = false
    var candidate: Transaction?
    var pendingRetryTarget: String?
    var size: UInt64 = 0
    var downloadedBytes: Int = 0
    var expectedBytes: Int?
    var ready = false
    var onActiveChanged: ((Bool) -> Void)?
    private var lastReportedActive = false

    init(root: URL? = nil) {
        fixedRoot = root
        status = UpdateStatus(
            current: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
    }

    var canPublish: Bool { root != Files.root || Bundle.main.bundleURL.path == Files.app.path }

    /// True while an accepted update (phone or local) is preparing, downloading, waiting or installing.
    var isActive: Bool {
        remote != nil || ["downloading", "waiting", "installing"].contains(status.phase)
    }

    /// A question of the updater's is still open in Sparkle, which finds nothing newer until it is answered.
    var isAsking: Bool { answer != nil }

    /// Whether Life may not move its files or relaunch now. An offer nobody answered is only offered again, unless its
    /// install already began: that one goes on when Life quits.
    func blocksStorage(sparkleRuns: Bool) -> Bool {
        isActive || refresh != nil || (isAsking ? !canRefresh : sparkleRuns)
    }

    /// An offer nobody answered for an hour may have been overtaken by a newer release.
    func isStale(now: Int64) -> Bool { isAsking && refresh == nil && now - offeredAt >= 3_600_000 }

    /// Something for the next tick to do at once: the phone's request, or a lookup that hasn't started.
    var hasRequest: Bool {
        if let refresh, !refresh.isChecking { return true }
        let files = [
            "check.json", status.offerId.map { "decision-\($0).json" },
            status.recoveryOfferId.map { "decision-\($0).json" }, status.attemptId.map { "decision-cancel-\($0).json" },
        ]
        return files.contains { name in
            name.map { FileManager.default.fileExists(atPath: root.appending(path: $0).path) } ?? false
        }
    }

    /// Keeps the offer on screen while its version is looked up again, and frees Sparkle to look.
    func beginRefresh() {
        guard refresh == nil else { return }
        refresh = Refresh()
        let old = answer
        answer = nil
        old?(.dismiss)
    }

    func noteRefreshChecking() { refresh?.isChecking = true }

    /// The lookup ended with nothing to offer. A release that is gone ends its offer; a failed lookup keeps it.
    func endRefresh(isGone: Bool) {
        refresh = nil
        offeredAt = Files.now
        guard isGone else { return }
        candidate = nil
        status = UpdateStatus(current: status.current, lastCheckedAt: Files.now)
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
        var chain: [NSError] = []
        var cursor: NSError? = error as NSError
        while let current = cursor, chain.count < 16 {
            chain.append(current)
            cursor = current.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        if chain.contains(where: {
            ($0.domain == NSCocoaErrorDomain && $0.code == NSFileWriteOutOfSpaceError)
                || ($0.domain == NSPOSIXErrorDomain && $0.code == Int(ENOSPC))
        }) {
            return "disk_space"
        }
        if chain.contains(where: {
            ($0.domain == NSCocoaErrorDomain && $0.code == NSFileWriteNoPermissionError)
                || ($0.domain == NSPOSIXErrorDomain && ($0.code == Int(EACCES) || $0.code == Int(EPERM)))
                || ($0.domain == SUSparkleErrorDomain && ($0.code == 4001 || $0.code == 4008 || $0.code == 4012))
        }) {
            return "permission"
        }
        if chain.contains(where: {
            $0.domain == NSURLErrorDomain
                || ($0.domain == SUSparkleErrorDomain && ($0.code == 2001 || $0.code == 1002))
        }) {
            return "download"
        }
        if chain.contains(where: { $0.domain == SUSparkleErrorDomain && ($0.code == 3001 || $0.code == 3002) }) {
            return "signature"
        }
        if chain.contains(where: { $0.domain == SUSparkleErrorDomain && $0.code == 3000 }) { return "unpack" }
        if let error = error as? RecoveryError { return error == .watcher ? "watcher" : "check_failed" }
        return "unknown"
    }

    static func isUserCancelled(_ tx: Transaction, root: URL = Files.root) -> Bool {
        Files.read(UUID.self, root.appending(path: tx.id.uuidString).appending(path: "user-cancel")) == tx.id
    }

    static let terminalFailurePhases: Set<Transaction.Phase> = [.failed, .rolledBack, .manual, .repairNeeded]

    static func lastFailureFile(in root: URL) -> URL {
        root.appending(path: "last-failure.json")
    }

    var lastFailureFile: URL { Self.lastFailureFile(in: root) }

    /// Shared check for whether a persisted transaction is ignored (user-cancelled, already cleared, or superseded by a newer failure).
    static func isIgnoredTransaction(_ tx: Transaction, root: URL) -> Bool {
        let attemptId = tx.id.uuidString.lowercased()
        let failure = Files.read(LastFailure.self, lastFailureFile(in: root))
        let ignoredUserCancel =
            (tx.phase == .prepared || tx.phase == .installing || tx.phase == .failed)
            && isUserCancelled(tx, root: root)
        let ignoredClearedFailure =
            terminalFailurePhases.contains(tx.phase)
            && failure?.attemptId == attemptId && failure?.cleared == true
        let ignoredSupersededTerminal =
            tx.phase.terminal
            && failure != nil && failure?.attemptId != attemptId && (failure?.at ?? 0) > tx.since
        return ignoredUserCancel || ignoredClearedFailure || ignoredSupersededTerminal
    }

    /// Opening a window can precede Sparkle's first tick. Read the healed journal without consuming update requests.
    static func needsRecoveryWindow(
        role: MacRole,
        status: UpdateStatus? = nil,
        root: URL = Files.root,
        canPublish: Bool = Bundle.main.bundleURL.path == Files.app.path
    ) -> Bool {
        if let phase = status?.phase, ["failed", "manual", "rolledBack"].contains(phase) { return true }
        guard role == .host, canPublish else { return false }
        let failure = Files.read(LastFailure.self, lastFailureFile(in: root))
        let outstanding = failure != nil && failure?.cleared != true
        let current =
            status?.current
            ?? (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
        guard let tx = Files.read(Transaction.self, root.appending(path: "transaction.json")),
            tx.phase.terminal, [tx.old, tx.target].contains(current)
        else { return outstanding }
        if tx.phase == .updated {
            return isIgnoredTransaction(tx, root: root) ? outstanding : false
        }
        if tx.phase == .failed, isUserCancelled(tx, root: root) { return outstanding }
        if let failure, failure.at > tx.since, failure.attemptId != tx.id.uuidString.lowercased() {
            return outstanding
        }
        if terminalFailurePhases.contains(tx.phase) {
            return !isIgnoredTransaction(tx, root: root)
        }
        return outstanding
    }

    func needsRecoveryWindow(role: MacRole) -> Bool {
        Self.needsRecoveryWindow(role: role, status: status, root: root, canPublish: canPublish)
    }

    func isClearedFailureAttempt(_ attemptId: String) -> Bool {
        guard let existing = Files.read(LastFailure.self, lastFailureFile) else { return false }
        return existing.attemptId == attemptId && existing.cleared == true
    }

    func hasNewerFailureRecord(than timestamp: Int64, excluding attemptId: String) -> Bool {
        guard let existing = Files.read(LastFailure.self, lastFailureFile) else { return false }
        return existing.attemptId != attemptId && existing.at > timestamp
    }

    /// Idempotently records a terminal failure using its original timestamp; never refreshes `at`, resurrects a cleared attempt, or overwrites a newer failure.
    func recordTerminalFailure(
        attemptId: String?,
        phase: String,
        target: String?,
        reason: String?,
        dataState: String?,
        at: Int64
    ) {
        guard ["failed", "rolledBack", "manual"].contains(phase), let attemptId, !attemptId.isEmpty else { return }
        if let existing = Files.read(LastFailure.self, lastFailureFile),
            existing.attemptId == attemptId || existing.at > at
        {
            return
        }
        let record = LastFailure(
            attemptId: attemptId, phase: phase, target: target, reason: reason, dataState: dataState, at: at)
        do { try Files.save(record, lastFailureFile) } catch { HelperRead.log(error) }
    }

    func clearLastFailureOnSuccess(updatedAt: Int64? = nil) {
        if let updatedAt, let existing = Files.read(LastFailure.self, lastFailureFile), existing.at > updatedAt {
            return
        }
        Files.remove(lastFailureFile)
    }

    func markFailureCleared(
        attemptId: String?,
        phase: String,
        target: String?,
        reason: String?,
        dataState: String?,
        at: Int64
    ) {
        if var existing = Files.read(LastFailure.self, lastFailureFile),
            attemptId == nil || existing.attemptId == attemptId
        {
            existing.cleared = true
            do { try Files.save(existing, lastFailureFile) } catch { HelperRead.log(error) }
            return
        }
        guard let attemptId, !attemptId.isEmpty else { return }
        let record = LastFailure(
            attemptId: attemptId, phase: phase, target: target, reason: reason, dataState: dataState, at: at,
            cleared: true)
        do { try Files.save(record, lastFailureFile) } catch { HelperRead.log(error) }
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
        refresh = nil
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
        let before = status
        let wasRefresh = refresh != nil
        refresh = nil
        generation = UUID(); answer = reply; offeredAt = Files.now
        downloadedBytes = 0; expectedBytes = nil
        status = UpdateStatus(
            current: status.current, phase: eligible ? "available" : "desktop", target: target,
            notes: Self.phonePreviewNotes(notes),
            capabilities: eligible ? ["check", "skip"] : ["check"],
            lastCheckedAt: Files.now)
        if before.target == target { status.downloaded = before.downloaded }
        // The same offer looked up again keeps its id, so a tap made meanwhile counts. No other one ever takes it.
        if eligible, wasRefresh, before.phase == "available", before.target == target, before.notes == status.notes,
            let id = before.offerId
        {
            status.offerId = id
        } else if eligible {
            rotate()
        }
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
        refresh = nil
        activeSparkleAttemptId = tx.id
        isCancellingSparkleSession = false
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

    /// Accepted while Sparkle had no session for it: that exact version starts once it is found again.
    func acceptUnasked(target: String) {
        pendingRetryTarget = target
        candidate = nil
        status.phase = "waiting"
        status.stage = "preparing"
        status.stageAt = Files.now
        status.capabilities = ["check"]
        if refresh == nil { refresh = Refresh() }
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
        isCancellingSparkleSession = true
        remote = nil
        ready = false
        status.target = nil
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
        let activeTx = Files.read(Transaction.self, root.appending(path: "transaction.json"))
        let matchingTx: Transaction? =
            if let remote {
                activeTx?.id == remote.id ? activeTx : remote
            } else if let attemptId = status.attemptId, let activeTx, activeTx.id.uuidString.lowercased() == attemptId {
                activeTx
            } else {
                nil
            }
        if let remote {
            do {
                try Files.save(remote.id, root.appending(path: remote.id.uuidString).appending(path: "cancel"))
            } catch {
                HelperRead.log(error)
            }
        }
        let attemptId = status.attemptId ?? (remote?.id ?? UUID()).uuidString.lowercased()
        let crossedBoundary =
            matchingTx.map {
                $0.hasCrossedWriteBoundary || [.migrating, .repairNeeded, .restoring].contains($0.phase)
            } ?? false
        let effectiveDataState = crossedBoundary ? nil : dataState
        remote = nil
        ready = false
        status.attemptId = attemptId
        status.phase = "failed"
        status.stage = nil
        status.stageAt = nil
        status.progress = nil
        status.offerId = nil
        status.reason = reason
        status.requiredBytes = requiredBytes
        status.dataState = effectiveDataState
        if effectiveDataState == "untouched", status.target != nil {
            issueRecoveryOffer()
            status.capabilities = ["check", "retry", "skip"]
        } else {
            status.recoveryOfferId = nil
            status.capabilities = ["check"]
        }
        let failureAt =
            if let matchingTx, matchingTx.phase.terminal {
                matchingTx.since
            } else {
                Files.now
            }
        recordTerminalFailure(
            attemptId: attemptId, phase: "failed", target: status.target, reason: reason,
            dataState: effectiveDataState, at: failureAt)
        publish()
    }

    func reset() {
        generation = UUID()
        answer = nil
        remote = nil
        activeSparkleAttemptId = nil
        candidate = nil
        pendingRetryTarget = nil
        refresh = nil
        ready = false
        status.offerId = nil
        syncActive()
    }
}
