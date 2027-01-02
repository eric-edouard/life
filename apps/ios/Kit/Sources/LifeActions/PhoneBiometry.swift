import LocalAuthentication

/// Hardware determines the words. Enrollment and lockout are checked afresh on each visit.
public struct PhoneBiometry: Equatable, Sendable {
    public enum Sensor: String, Sendable {
        case touch = "Touch ID"
        case face = "Face ID"
        case unavailable = "biometrics"
    }

    public let sensor: Sensor
    let error: LAError.Code?
    public let available: Bool

    init(type: LABiometryType, canEvaluate: Bool, error: LAError.Code?) {
        sensor =
            switch type {
            case .faceID: .face
            case .touchID: .touch
            default: .unavailable
            }
        self.error = error
        available = sensor != .unavailable && canEvaluate
    }

    public static var current: Self {
        let context = LAContext()
        var error: NSError?
        let can = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
        return Self(type: context.biometryType, canEvaluate: can, error: (error as? LAError)?.code)
    }

    public var name: String { sensor.rawValue }
    public var prompt: String { "Confirm with \(name)" }
    /// This iPhone's own page for its passcode. iOS gives apps no link to it.
    public var passcodePage: String { sensor == .unavailable ? "Settings → Passcode" : "Settings → \(name) & Passcode" }
    public var help: String {
        if error == .biometryLockout {
            return "Unlock your iPhone with your passcode, then try \(name) again."
        }
        if error == .passcodeNotSet { return "Set a passcode and \(name) in \(passcodePage), then try again." }
        switch sensor {
        case .touch: return "Check your fingerprints in Settings → Touch ID & Passcode, then try again."
        case .face where error == .biometryNotEnrolled: return "Set up Face ID in Settings → Face ID & Passcode."
        case .face: return "Check Settings → Face ID & Passcode → Other Apps. If Life is listed, allow Face ID."
        case .unavailable: return "Unlock from iPhone requires Touch ID or Face ID."
        }
    }
}
