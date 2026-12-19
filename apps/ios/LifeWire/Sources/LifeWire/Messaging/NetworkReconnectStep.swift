import Foundation
import Wire

/// One bridge sign-in step returned by `reconnect_messaging_network` (never cookies or app keys).
public struct NetworkReconnectStep: Decodable, Sendable, Equatable {
    /// Step type returned by the server for a phone reconnect.
    public enum Kind: String, UnknownTolerant, Sendable {
        case displayAndWait = "display_and_wait"
        case unknown = "unknown"
        case userInput = "user_input"
    }

    /// Display payload kind for a `display_and_wait` step.
    public enum DisplayKind: String, UnknownTolerant, Sendable {
        case code = "code"
        case emoji = "emoji"
        case nothing = "nothing"
        case qrCode = "qr"
        case unknown = "unknown"
    }

    /// One input field requested by a `user_input` step.
    public struct Field: Decodable, Sendable, Equatable, Identifiable {
        /// Wire field key.
        public let id: String
        /// Human-readable label shown above the input.
        public let name: String
        /// Optional bridge field type hint (for example `"password"`, `"email"`, `"phone_number"`).
        public let type: String?
        /// Optional helper text shown under the input.
        public let description: String?

        /// Whether this field carries a secret credential and must use a masked input without dictation.
        public var isSecret: Bool {
            let kind: String = (type ?? "").lowercased()
            let key: String = id.lowercased()
            return kind == "password" || kind == "passcode" || kind == "token" || kind == "secret"
                || key == "password" || key == "passcode" || key == "token" || key == "secret"
        }
    }

    /// Code, QR payload, or emoji shown during a `display_and_wait` step.
    public struct Display: Decodable, Sendable, Equatable {
        /// Kind of payload in `data`.
        public let type: DisplayKind
        /// Copyable code or QR string when present.
        public let data: String?
    }

    /// Bridge login identifier.
    public let loginId: String
    /// Bridge step identifier.
    public let stepId: String
    /// Kind of step (`user_input` or `display_and_wait`).
    public let type: Kind
    /// Optional bridge instructions for this step.
    public let instructions: String?
    /// Alternate supported flow on the phone (`"qr"` or `"phone"`) when available.
    public let fallbackFlow: String?
    /// Non-secret fields for `user_input` steps; empty otherwise.
    @DefaultEmpty public var fields: [Field] = []
    /// Display payload for `display_and_wait` steps.
    public let display: Display?
}
