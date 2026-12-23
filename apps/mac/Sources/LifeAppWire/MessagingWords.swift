import Foundation

/// Setup's Messaging step and its sign-in as the server words them (`MESSAGING_WORDS`, in `life app`'s setup catalog).
public struct MessagingWords: Codable, Equatable, Sendable {
    public struct States: Codable, Equatable, Sendable {
        public let connect, connecting, ready, restart, restarting, signBackIn: String
    }

    /// One of setup's stages as the gateway reports them, in order.
    public struct Stage: Codable, Equatable, Sendable { public let id, words: String }

    public struct SignIn: Codable, Equatable, Sendable {
        public let title, settingUp, firstTime, installed, elapsed: String
        public let stages: [Stage]
        /// Where each network's phone app scans a QR code, by the network's name.
        public let scan: [String: String]
        public let open, copyCode, waiting, byPhone, anotherWay, connected, cancelled, sending: String
        public let next, cancel, finishLater, close, tryAgain: String
        public let notAnswering, needsUpdate, unreadable: String
    }

    public let title, lead, restartFailed: String
    /// How each network signs in, by its name; `other` for one not listed.
    public let methods: [String: String]
    public let states: States
    public let signIn: SignIn

    /// The words on this Mac, about `app`.
    public static func on(_ words: String, app: String = "") -> String {
        words.replacingOccurrences(of: "{computer}", with: "Mac").replacingOccurrences(of: "{app}", with: app)
    }
}
