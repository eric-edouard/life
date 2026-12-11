/// A streamed action's canonical `step` value, including a new server step this client only displays.
public struct ActionStepKind: RawRepresentable, Sendable, Hashable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let handed = Self(rawValue: "handed")
    public static let confirmed = Self(rawValue: "confirmed")
}
