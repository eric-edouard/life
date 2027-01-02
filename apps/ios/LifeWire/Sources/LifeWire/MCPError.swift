import Foundation

/// Why a call to Life did not give its answer. Nothing retries inside the client: the caller decides.
public enum MCPError: Error, Equatable, Sendable {
    /// The Mac cannot be reached from here: no internet, host not found or refusing, timed out, connection lost, TLS.
    case unreachable
    /// No pairing here, or the pairing changed under this call.
    case notPaired
    /// The computer refused this phone's pairing (refused refresh, refused Mac link, or a second 401).
    case unknownPhone
    /// The pairing code was wrong or expired.
    case wrongCode
    /// Life answered `isError`: the text is why.
    case refused(String)
    /// Life refused the call's arguments (`_meta` `life/refusal` `invalid_arguments`): the text is its technical why.
    case invalidArguments(String)
    /// What he asked to remove is gone already (`life/refusal` `already_removed`).
    case alreadyRemoved
    /// One side is proven too old for this, and nothing ran: the words say which, Updates is the way on.
    case needsUpdate(String)
    /// A 5xx, a JSON-RPC error, an answer that is not what was asked.
    case failed(String)
    /// No internet from here at all: nothing was sent, and trying again at once cannot help.
    case offline
    /// A call that acts (an answer, a change) got no byte in time: it may have run. Never repeated by itself.
    case timedOut
    /// The stream ended with no result: the call may or may not have run.
    case streamDropped
    /// A file Life knows but whose bytes are not on the Mac (410): an iMessage file kept in iCloud.
    case gone
    /// The task that asked was cancelled (its screen left): not a failure of Life's or of the connection.
    case cancelled

    /// Life answered in a shape this app can't read: nothing says which side is at fault, so neither do the words.
    public static let unreadable = MCPError.failed("This app couldn’t read Life’s answer. Try again.")

    private static func thisDevice(_ phone: String) -> String {
        ProcessInfo.processInfo.isMacCatalystApp ? "device" : phone
    }

    /// In words, for a screen.
    public var reason: String {
        switch self {
        case .unreachable: "Your computer cannot be reached."
        case .offline: "This \(Self.thisDevice("iPhone")) has no internet connection."
        case .timedOut: "Life did not answer in time. It may not have gone: check before answering again."
        case .notPaired: "This \(Self.thisDevice("iPhone")) is not paired with Life."
        case .unknownPhone: "Your computer doesn’t know this \(Self.thisDevice("phone")) right now."
        case .wrongCode: "That pairing code did not match, or it expired."
        case .refused(let why), .failed(let why), .invalidArguments(let why), .needsUpdate(let why): why
        case .alreadyRemoved: "Already removed from memory"
        case .streamDropped: "The connection dropped before Life answered."
        case .cancelled: "Cancelled."
        case .gone: "Not on your computer."
        }
    }

    /// In words, for a page whose read failed: Life's own refusal as it said it, never a 5xx's or a malformed answer's
    /// text. The page's title already says it couldn't open, so this says why.
    public var readReason: String {
        switch self {
        case .failed where self != .unreadable: "Life ran into a problem."
        default: reason
        }
    }

    /// The error as the phone's log names it (`ActionFailure.kind`, the one vocabulary for `life.action` and
    /// `life.call.failed`): its kind, never its words (which may be Life's own text).
    public var kind: String {
        switch self {
        case .refused, .invalidArguments, .alreadyRemoved, .needsUpdate, .notPaired, .unknownPhone, .wrongCode:
            "refused"
        case .timedOut: "timedOut"
        case .streamDropped: "dropped"
        case .unreachable: "unreachable"
        case .offline: "offline"
        case .failed, .cancelled, .gone: "failed"
        }
    }

    /// Whether Life said no (any refusal, its arguments' included): what it refused is final, nothing ran.
    public var isRefusal: Bool {
        switch self {
        case .refused, .invalidArguments, .alreadyRemoved, .needsUpdate: true
        default: false
        }
    }

    /// Whether this error is a transient connection drop worth retrying (`LifeActions`, `NotificationService`).
    public var isTransient: Bool { self == .unreachable || self == .streamDropped }

    /// The error as this module names it: a `URLError` that means "cannot reach", else the error in words.
    public static func of(_ error: any Error) -> MCPError {
        if let known = error as? MCPError { return known }
        if error is CancellationError { return .cancelled }
        guard let url = error as? URLError else { return .failed("\(error)") }
        switch url.code {
        case .cancelled: return .cancelled
        // The Mac refused this phone's connection (`MacLinkDialer`): it doesn't know this phone right now.
        case .userAuthenticationRequired: return .unknownPhone
        case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff: return .offline
        case .cannotFindHost, .cannotConnectToHost, .timedOut, .networkConnectionLost,
            .dnsLookupFailed,
            .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate,
            .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid, .clientCertificateRejected,
            .clientCertificateRequired, .cannotLoadFromNetwork:
            return .unreachable
        default: return .failed(url.localizedDescription)
        }
    }
}
