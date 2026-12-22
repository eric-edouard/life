import Foundation
import LifeAppWire

public struct Observation {
    private var sample: Health?
    private var first: Int64
    private var last: Int64 = 0
    public init() { first = 0 }

    public mutating func stable(
        _ health: Health?, serving: Serving?, attempt: UUID, version: String,
        after: Int64, now: Int64
    ) -> Bool {
        guard let health, let serving, health.attempt == attempt, health.version == version,
            health.started > after, health.at >= health.started, serving.at >= health.started,
            serving.pid == health.gateway, health.workers.contains(serving.pid),
            health.at <= now, now - health.at < 20000, serving.at <= now, now - serving.at < 25000
        else { sample = nil; return false }
        sample?.at = health.at
        if sample != health || now < last || now - last > 15000 { first = now }
        sample = health; last = now
        return now - first >= 90000
    }
}

extension Transaction {
    /// Bounded stall window (ms) for an active migration heartbeat before parking safely in `.repairNeeded`.
    public static let migrationStallLimitMs: Int64 = 120_000

    /// How long the current phase has lasted, by its own limits. Installing counts from when Life hands over to the
    /// installer (`installFile`): the download before it depends on the connection, so it gets an hour.
    public func elapsed(now: Int64, installingSince: Int64?) -> Int64 {
        guard phase == .installing, now >= since else { return now - since }
        guard let installingSince, installingSince >= since else { return max(0, now - since - 3_000_000) }
        return now - installingSince
    }

    /// Life hands over only while the watcher is sure to still be there: a little before that hour ends.
    public func canHandOver(now: Int64) -> Bool { phase == .installing && now - since < 3_480_000 }

    /// Why a release isn't offered again: it failed here after it was installed, or it failed before that and he
    /// didn't ask himself. A failed update installed nothing, so his own check may offer it again.
    public static func isSuppressed(prior: Phase?, refused: Bool, userInitiated: Bool) -> Bool {
        switch prior {
        case .rolledBack, .manual, .repairNeeded: true
        case .failed: !userInitiated
        case nil: refused
        default: false
        }
    }

    /// Both releases say how they store data. Without that, no rollback can be proven safe.
    public var hasShapes: Bool {
        [shape, effectiveTargetShape].allSatisfy { $0.wholeMatch(of: /[0-9a-f]{64}/) != nil }
    }

    /// An absent or failed target can be replaced only after the installer has gone quiet.
    /// A different release may be a newer manual installation. Leave it alone.
    /// Once `writeBoundaryAt` is stamped (or `targetShape != shape` after preflight), rollback is permanently forbidden.
    public func nextPhase(
        elapsed: Int64, quiet: Bool, installed: String?, cancelled: Bool,
        running: Bool, stable: Bool, migration: MigrationProgress? = nil, now: Int64? = nil
    ) -> Phase {
        let expired = elapsed >= 600000
        guard !phase.terminal else { return phase }
        guard elapsed >= 0 else { return hasCrossedWriteBoundary ? .repairNeeded : .manual }
        if phase == .prepared { return cancelled || elapsed >= 300000 ? .failed : .prepared }
        guard quiet else { return expired ? (hasCrossedWriteBoundary ? .repairNeeded : .manual) : phase }
        guard installed == nil || installed == old || installed == target else {
            return hasCrossedWriteBoundary ? .repairNeeded : .manual
        }
        let matchingMigration =
            migration.flatMap { $0.attempt == id && $0.version == target ? $0 : nil }
        let safeRollbackAllowed = !hasCrossedWriteBoundary && effectiveTargetShape == shape
        switch phase {
        case .installing:
            if installed == target { return (recoveryProtocol ?? 1) >= 2 ? .preflight : .validating }
            if installed == nil { return expired ? .restoring : .installing }
            if expired || cancelled { return running ? .failed : .restarting }
        case .preflight:
            // Durable state is untouched in preflight: failure or timeout can still roll back cleanly.
            if installed != target { return expired ? .restoring : .preflight }
            if matchingMigration?.stage == "failed" { return .restoring }
            if matchingMigration?.requestWriteBoundary == true { return .migrating }
            if matchingMigration?.stage == "verifying" { return .validating }
            if matchingMigration == nil && stable { return .updated }
            if expired { return .restoring }
        case .migrating:
            // Past the durable write boundary: never roll an older binary back over converted stores.
            if installed != target { return .repairNeeded }
            if matchingMigration?.stage == "failed" { return .repairNeeded }
            if matchingMigration?.stage == "verifying" { return .validating }
            let clockNow = now ?? (since + elapsed)
            let lastBeat = matchingMigration?.at ?? migrationHeartbeatAt ?? since
            if clockNow < lastBeat || clockNow - lastBeat >= Self.migrationStallLimitMs {
                return .repairNeeded
            }
            return .migrating
        case .validating:
            if installed == target && stable { return .updated }
            if expired { return safeRollbackAllowed ? .restoring : .repairNeeded }
        case .restoring:
            if hasCrossedWriteBoundary { return .repairNeeded }
            if installed == old { return .restored }
            // With no app installed there is nothing to settle for: keep restoring.
            if elapsed >= 120000, installed != nil { return .manual }
        case .restarting, .restored:
            if installed == old && stable { return phase == .restored ? .rolledBack : .failed }
            if expired { return .manual }
        default: break
        }
        return phase
    }
}
