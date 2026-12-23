import Foundation
import Wire

/// One bridge sign-in step, as Life sends it to both apps: the Mac's `POST /network/sign-in` and the phone's
/// `reconnect_messaging_network` (which never sends `app_keys`).
public struct BridgeSignInStep: Decodable, Sendable, Equatable {
    /// What the step asks for.
    public enum Kind: String, UnknownTolerant, Sendable {
        /// The network's own app keys: a step of the Mac alone.
        case appKeys = "app_keys"
        case cookies = "cookies"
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

    /// One input field requested by a `user_input` or `app_keys` step.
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

    /// Browser session capture spec for a `cookies` step (Instagram, Messenger, LinkedIn).
    public struct Cookies: Decodable, Sendable, Equatable {
        /// Sign-in URL loaded in an isolated, non-persistent web view.
        public let url: URL
        /// Browser User-Agent the bridge expects for the captured session.
        public let userAgent: String?
        /// URL regex that must match before reading cookies/storage/script values (past 2FA).
        public let waitForUrlPattern: String?
        /// Optional async JavaScript expression returning extracted field values.
        public let extractJs: String?
        /// Fields to capture from cookies, local storage, network requests, or `extractJs`.
        @DefaultEmpty public var fields: [CookieField] = []

        /// Creates a cookies step descriptor (primarily for tests).
        public init(
            url: URL,
            userAgent: String? = nil,
            waitForUrlPattern: String? = nil,
            extractJs: String? = nil,
            fields: [CookieField] = []
        ) {
            self.url = url
            self.userAgent = userAgent
            self.waitForUrlPattern = waitForUrlPattern
            self.extractJs = extractJs
            self.fields = fields
        }
    }

    /// One field extracted during a `cookies` step.
    public struct CookieField: Decodable, Sendable, Equatable {
        /// Wire field key expected by the bridge.
        public let id: String
        /// Whether all required fields must be present before completing the step.
        public let required: Bool
        /// Candidate sources checked in order for this field.
        @DefaultEmpty public var sources: [CookieSource] = []

        /// Creates a cookie field descriptor (primarily for tests).
        public init(id: String, required: Bool, sources: [CookieSource] = []) {
            self.id = id
            self.required = required
            self.sources = sources
        }
    }

    /// Where a cookie field's value is read from inside the non-persistent sign-in web view.
    public enum CookieSourceKind: String, UnknownTolerant, Sendable {
        case cookie = "cookie"
        case localStorage = "local_storage"
        case requestBody = "request_body"
        case requestHeader = "request_header"
        case special = "special"
        case unknown = "unknown"
    }

    /// One candidate source for a `CookieField`.
    public struct CookieSource: Decodable, Sendable, Equatable {
        /// Source kind.
        public let type: CookieSourceKind
        /// Cookie, storage key, header, or body field name.
        public let name: String
        /// Optional cookie domain filter.
        public let cookieDomain: String?
        /// Optional request URL regex for `request_header` / `request_body`.
        public let requestUrlRegex: String?

        /// Creates a cookie source descriptor (primarily for tests).
        public init(
            type: CookieSourceKind,
            name: String,
            cookieDomain: String? = nil,
            requestUrlRegex: String? = nil
        ) {
            self.type = type
            self.name = name
            self.cookieDomain = cookieDomain
            self.requestUrlRegex = requestUrlRegex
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
    /// Kind of step.
    public let type: Kind
    /// Optional bridge instructions for this step.
    public let instructions: String?
    /// The page an `app_keys` step takes its keys from.
    public let opens: URL?
    /// Alternate supported flow (`"qr"` or `"phone"`) when available.
    public let fallbackFlow: String?
    /// Fields for `user_input` and `app_keys` steps; empty otherwise.
    @DefaultEmpty public var fields: [Field] = []
    /// Browser capture descriptor for `cookies` steps.
    public let cookies: Cookies?
    /// Display payload for `display_and_wait` steps.
    public let display: Display?
}
