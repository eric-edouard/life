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
    /// An absent or failed target can be replaced only after the installer has gone quiet.
    /// A different release may be a newer manual installation. Leave it alone.
    public func nextPhase(
        elapsed: Int64, quiet: Bool, installed: String?, cancelled: Bool,
        running: Bool, stable: Bool
    ) -> Phase {
        let expired = elapsed >= 600000
        guard !phase.terminal else { return phase }
        guard elapsed >= 0 else { return .manual }
        if phase == .prepared { return cancelled || elapsed >= 300000 ? .failed : .prepared }
        guard quiet else { return expired ? .manual : phase }
        guard installed == nil || installed == old || installed == target else { return .manual }
        switch phase {
        case .installing:
            if installed == target { return .validating }
            if installed == nil { return expired ? .restoring : .installing }
            if expired || cancelled { return running ? .failed : .restarting }
        case .validating:
            if installed == target && stable { return .updated }
            if expired { return .restoring }
        case .restoring:
            if installed == old { return .restored }
            if elapsed >= 120000 { return .manual }
        case .restarting, .restored:
            if installed == old && stable { return phase == .restored ? .rolledBack : .failed }
            if expired { return .manual }
        default: break
        }
        return phase
    }
}
