/// The owner's choice for one message; automatic follows the language rule until the owner toggles it.
public enum MessageTranslationVisibility: Equatable, Sendable {
    case automatic, original, translated

    public func isShown(automatically: Bool) -> Bool {
        switch self {
        case .automatic: automatically
        case .original: false
        case .translated: true
        }
    }

    public mutating func toggle(automatically: Bool) {
        self = isShown(automatically: automatically) ? .original : .translated
    }
}
