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
    /// Tolerates minor forward clock/read skew between `migration.json` writes and watcher sampling.
    public static let migrationClockSkewLimitMs: Int64 = 5_000

    /// How long the current phase has lasted, by its own limits. Installing counts from when Life hands over to the
    /// installer (`installFile`): while downloading, active progress heartbeats renew the idle window up to a 4h cap.
    public func elapsed(now: Int64, installingSince: Int64?, downloadBeatAt: Int64? = nil) -> Int64 {
        guard now >= since else { return now - since }
        guard phase == .installing else { return now - since }
        if let installingSince {
            guard installingSince >= since else { return installingSince - since }
            guard now >= installingSince else { return now - installingSince }
            return now - installingSince
        }
        let lastActivity = max(since, min(now, downloadBeatAt ?? since))
        return max(0, max(now - lastActivity - 3_000_000, now - since - 13_800_000))
    }

    /// Life hands over only while the watcher is sure to still be there: a little before idle or absolute limits end.
    public func canHandOver(now: Int64, downloadBeatAt: Int64? = nil) -> Bool {
        guard phase == .installing, now >= since else { return false }
        let lastActivity = max(since, min(now, downloadBeatAt ?? since))
        return now - lastActivity < 3_480_000 && now - since < 14_280_000
    }

    /// How long the installer must have been gone. With the new version in place it only tidies up; without it, another
    /// of its programs may still be about to start.
    public func quietNeeded(installed: String?) -> Int64 { installed == target ? 2000 : 10000 }

    /// Whether the watcher looks often: from the hand-over until the new version runs, each look it waits is time
    /// without Life. A download and the health watch are long.
    public func looksOften(handedOver: Bool) -> Bool {
        switch phase {
        case .prepared, .preflight, .migrating: true
        case .installing: handedOver
        default: false
        }
    }

    /// Production `.prepared` watcher step: returns `.failed` on cancel or 5m expiry, `.installing` on `begin`, or `nil`.
    public func preparedStep(now: Int64, cancelled: Bool, begun: Bool) -> Phase? {
        guard phase == .prepared else { return nil }
        let phaseElapsed = elapsed(now: now, installingSince: nil)
        if cancelled || phaseElapsed >= 300_000 { return .failed }
        if begun { return .installing }
        return nil
    }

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
            if clockNow + Self.migrationClockSkewLimitMs < lastBeat
                || clockNow - lastBeat >= Self.migrationStallLimitMs
            {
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
