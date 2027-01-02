import Foundation

/// Whether a pendant remembered in the app's settings was paired by another iPhone. A backup or a transfer carries the
/// settings to a new iPhone but never the Keychain's this-device-only items, so the phone that paired it keeps one
/// stamp in both.
public enum PendantStamp {
    /// Only proof drops a pendant: a Keychain that can't be read keeps it.
    public static func isFromAnotherPhone(saved: String, here: Keychain.Lookup) -> Bool {
        switch here {
        case .found(let stamp): stamp != saved
        case .missing: true
        case .unreadable: false
        }
    }
}

/// The remembered pendant's Bluetooth identifier and model raw value, mirrored in this-device-only Keychain so a
/// same-phone reinstall keeps the bonded pendant while a backup restored to another iPhone never inherits it.
public struct RememberedPendant: Equatable, Sendable {
    public static let account = "pendant-peripheral"

    public let id: UUID
    public let kind: String?

    public init(id: UUID, kind: String?) {
        self.id = id
        self.kind = kind
    }

    public var encoded: String {
        kind.map { "\(id.uuidString)|\($0)" } ?? id.uuidString
    }

    public static func parse(_ raw: String) -> Self? {
        let parts = raw.split(separator: "|", maxSplits: 1, omittingEmptySubsequences: false)
        guard let first = parts.first, let id = UUID(uuidString: String(first)) else { return nil }
        let kind = parts.count == 2 && !parts[1].isEmpty ? String(parts[1]) : nil
        return Self(id: id, kind: kind)
    }
}
