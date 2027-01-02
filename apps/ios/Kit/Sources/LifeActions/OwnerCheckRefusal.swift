import LocalAuthentication

/// Why this device's check (Face ID, Touch ID or its passcode) did not say it is him. Only `noPasscode` is something to
/// set up, and only when the system itself says so.
public enum OwnerCheckRefusal: String, Equatable, Sendable {
    case cancelled, closed, noPasscode, lockedOut, unavailable

    /// Any other error, one the system adds later included, proves nothing missing.
    public init(_ error: (any Error)?) {
        self =
            switch (error as? LAError)?.code {
            case .userCancel: .cancelled
            case .appCancel, .systemCancel: .closed
            case .passcodeNotSet: .noPasscode
            case .biometryLockout: .lockedOut
            default: .unavailable
            }
    }

    /// He can do something about it before he tries again.
    public var hasRemedy: Bool { self == .noPasscode || self == .lockedOut }

    /// The line where he tapped. `setPasscode`: where this device's passcode is set.
    public func line(setPasscode: String) -> String {
        let why =
            switch self {
            case .cancelled: "You cancelled."
            case .closed: "The check was closed."
            case .noPasscode: setPasscode
            case .lockedOut: "Too many tries. Lock this device, open it with its passcode, then try again."
            case .unavailable: "Could not confirm it’s you."
            }
        return "\(why) Nothing was sent."
    }
}
