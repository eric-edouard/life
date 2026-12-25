import LifeWire

/// Why reading `SettingsView` failed.
public enum SettingsReadError: Error, Equatable, Sendable {
    case unreachable(String)
    case failed(String)

    public var reason: String {
        switch self {
        case .unreachable(let message), .failed(let message):
            return message
        }
    }
}

/// Platform-supplied transport for reading and writing Life settings.
public protocol SettingsTransport: Sendable {
    func readSettings() async -> Result<SettingsView, SettingsReadError>
    /// Writes `changes` to Life; returns `nil` on success or a human-readable refusal/error message.
    func changeSettings(_ changes: [SettingChangeRequest.Change], confirmed: Bool) async -> String?
}
