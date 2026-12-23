import Foundation

/// What he fixed from Settings, and when: a problem back within a week says the last fix didn't hold. Kept on this
/// phone, beside `SettingsReminders`; it changes no setting.
public struct SettingsRepairs: Hashable, Sendable {
    private struct Repair: Hashable, Codable {
        /// He opened its fix, and nothing has read it solved since.
        var opened: Date?
        /// It was last read solved after a fix he opened.
        var solved: Date?
    }

    /// Where the phone keeps it.
    public static let key = "settings.repairs"
    private static let recently: TimeInterval = 7 * 24 * 60 * 60

    private var repairs: [String: Repair] = [:]

    public init() { /* nothing fixed yet */  }

    /// His tap on `alert`'s fix.
    public mutating func open(_ alert: SettingsAlert, now: Date) {
        guard alert.isFixedForGood else { return }
        repairs[alert.id, default: Repair()].opened = now
    }

    /// What a read says is solved now, of what he opened a fix for.
    public mutating func settle(now: Date, _ isSolved: (String) -> Bool) {
        for (id, repair) in repairs {
            if repair.opened != nil, isSolved(id) {
                repairs[id] = Repair(solved: now)
            } else if repair.opened == nil, let solved = repair.solved, !Self.isRecent(solved, now) {
                repairs[id] = nil
            }
        }
    }

    /// `alert` is back within a week of its last fix.
    public func didNotHold(_ alert: SettingsAlert, now: Date) -> Bool {
        guard alert.isFixedForGood, let solved = repairs[alert.id]?.solved else { return false }
        return Self.isRecent(solved, now)
    }

    private static func isRecent(_ solved: Date, _ now: Date) -> Bool {
        solved <= now && now.timeIntervalSince(solved) < recently
    }
}

extension SettingsAlert {
    /// Before what is wrong, when it is back within a week of its fix.
    public static let didNotHold = "The last fix didn’t hold. "

    /// A repair should end it. What comes and goes by itself (a network, a limit, a full pendant) was never "fixed".
    var isFixedForGood: Bool {
        switch self {
        case .offline, .outOfReach, .pendantFull, .memoryAIStopped(.usedUp): false
        case .memoryAIStopped, .accessGone, .backupStopped, .signedOut, .stepStopped: true
        }
    }
}

extension SettingsRepairs: RawRepresentable {
    private struct Stored: Codable { let repairs: [String: Repair] }

    /// As the phone's own store keeps it; what can't be read remembers no fix.
    public init?(rawValue: String) {
        do { repairs = try JSONDecoder().decode(Stored.self, from: Data(rawValue.utf8)).repairs } catch { return nil }
    }

    public var rawValue: String {
        do {
            return String(bytes: try JSONEncoder().encode(Stored(repairs: repairs)), encoding: .utf8) ?? ""
        } catch {
            return ""
        }
    }
}
