import Foundation

/// What he fixed from Settings, and when: a problem back within a week says the last fix didn't hold. Kept on this
/// phone, beside `SettingsReminders`; it changes no setting.
public struct SettingsRepairs: Hashable, Sendable {
    /// When he opened a fix, never when a read noticed it: that can be days later.
    private struct Repair: Hashable, Codable {
        /// The last one, while nothing has read it working since.
        var opened: Date?
        /// The last one that then worked.
        var worked: Date?
    }

    /// Where the phone keeps it.
    public static let key = "settings.repairs"
    private static let recently: TimeInterval = 7 * 24 * 60 * 60

    private var repairs: [String: Repair] = [:]

    public init() { /* nothing fixed yet */  }

    /// Another computer, or none: what he fixed there says nothing of the next.
    public static func startOver(in defaults: UserDefaults) { defaults.removeObject(forKey: key) }

    /// His tap on `alert`'s fix.
    public mutating func open(_ alert: SettingsAlert, now: Date) {
        guard alert.isFixedForGood else { return }
        repairs[alert.id, default: Repair()].opened = now
    }

    /// What a read says of each now. Only working proves a fix; what he turned off or skipped is forgotten, and so is
    /// what is a week old.
    public mutating func settle(now: Date, _ standing: (String) -> SolvedNow.Standing?) {
        for (id, repair) in repairs {
            let opened = repair.opened.flatMap { Self.isRecent($0, now) ? $0 : nil }
            let worked = repair.worked.flatMap { Self.isRecent($0, now) ? $0 : nil }
            let next: Repair =
                switch standing(id) {
                case .off: Repair()
                case .working: Repair(worked: opened ?? worked)
                case nil: Repair(opened: opened, worked: worked)
                }
            repairs[id] = next == Repair() ? nil : next
        }
    }

    /// `alert` is back within a week of the fix he opened, which had worked.
    public func didNotHold(_ alert: SettingsAlert, now: Date) -> Bool {
        guard alert.isFixedForGood, let worked = repairs[alert.id]?.worked else { return false }
        return Self.isRecent(worked, now)
    }

    private static func isRecent(_ opened: Date, _ now: Date) -> Bool {
        opened <= now && now.timeIntervalSince(opened) < recently
    }
}

extension SettingsAlert {
    /// Before what is wrong, when it is back within a week of its fix.
    public static let didNotHold = "The last fix didn’t hold. "

    /// A repair should end it. What comes and goes by itself (a network, a limit, a full pendant) was never "fixed".
    var isFixedForGood: Bool {
        switch self {
        case .leftTyped, .offline, .outOfReach, .unknownPhone, .pendantFull, .memoryAIStopped(.usedUp): false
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
