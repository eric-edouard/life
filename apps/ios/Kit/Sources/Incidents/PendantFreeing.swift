import PendantProtocol

/// Freeing a pendant that another phone holds, a page at a time, before it is paired here. A Limitless answers only the
/// phone it was paired with until its button resets it, which erases what it hasn't sent: so its recordings are saved
/// first, and the cost is said before the gesture. An Omi keeps no such tie: letting go of it is enough.
public enum PendantFreeing: Equatable, Sendable, CaseIterable {
    case save, warn, press, staysRed

    /// What opens it, where pairing failed or found nothing.
    public static let offer = "It’s paired with another phone"
    public static let lostPhone = "I no longer have that phone"
    public static let anotherPendant = "Pair another pendant"
    /// Forgetting it in iOS drops the phone's bond, not the pendant's: nothing else can copy it from then on.
    public static let forgetWarning =
        "On a Limitless Pendant, don’t tap Forget This Device in Bluetooth settings. It doesn’t free the pendant, only cuts the phone off. Then only its button can, and that erases unsent recordings."
    /// Where pairing failed or found nothing: the way out of both traps, without the guide.
    public static let stuckHelp =
        "Steady red off the charger? Hold its button for 10 seconds, until it goes off.\n\n" + forgetWarning

    /// The page his main button opens; nil: it is free, so pairing starts.
    public func next(kind: DeviceKind) -> PendantFreeing? {
        switch self {
        case .save: kind == .omi ? nil : .warn
        case .warn, .staysRed: .press
        case .press: nil
        }
    }

    public var title: String {
        switch self {
        case .save: "Save its recordings first"
        case .warn: "Free it with its button"
        case .press: "Press once, then press and hold"
        case .staysRed: "It stays red"
        }
    }

    /// `holder`: how the phone that holds it is named here.
    public func lead(holder: String) -> String {
        switch self {
        case .save:
            "On \(holder), open Life’s Pendant page. Keep the pendant close until nothing is waiting. Then turn off Bluetooth there."
        case .warn:
            "It answers only the phone it was paired with. This erases what it hasn’t sent, and Life can’t tell how much that is."
        case .press:
            "Unplug it. Already steady red? First hold until it goes dark. Then be quick: keep holding through red and purple, and let go once the purple goes out. Blue means it’s free."
        case .staysRed:
            "The two presses were too far apart. Hold for 10 seconds, until the red goes. Then try again, faster."
        }
    }

    public var button: String {
        switch self {
        case .save: "It’s done"
        case .warn: "Show me how"
        case .press: "It’s blue"
        case .staysRed: "Try again"
        }
    }

    /// The drawn pendant's light; nil: dark.
    public var light: PendantLight.Colour? {
        switch self {
        case .save: .white
        case .warn: nil
        case .press: .purple
        case .staysRed: .red
        }
    }

    /// Whether another look at a pendant that failed this way may need it freed first.
    public static func mayHelp(_ failure: PendantPairing.Failure?, kind: DeviceKind?) -> Bool {
        guard kind != .omi else { return false }
        switch failure {
        case .scanTimedOut, .nothingAnswered, .didNotPair, .busyElsewhere: return true
        case .bluetoothOff, .bluetoothUnauthorized, .bluetoothRestricted, .bluetoothUnsupported, .firmwareTooOld, nil:
            return false
        }
    }
}
