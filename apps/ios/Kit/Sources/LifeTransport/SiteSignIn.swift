import LifeWire
import Wire
import Foundation

/// His card's sign-in form (his ruling D1 of 17 Dec 2026): `POST /sign-in` with the card, the version his form showed,
/// the account and his password; `POST /sign-in/code` with a one-use code when the site asks one. When the site shows
/// a CAPTCHA, the card hands off to the shared `BrowserTurn` flow (`POST /browser-turn`). All go to his computer alone,
/// which signs in on the card's site and keeps nothing. The answer is what the site showed; Life answers the card itself
/// once it shows him signed in.
public enum SiteSignIn {
    /// The form as he sends it. Never logged, never kept: it lives only for the one request.
    public struct Form: Encodable, Sendable {
        public let ref: String
        public let cardVersion: String
        public let account: String?
        public let password: String
        public let staySignedIn: Bool?

        public init(
            ref: String, cardVersion: String, account: String?, password: String, staySignedIn: Bool? = nil
        ) {
            (self.ref, self.cardVersion, self.account, self.password, self.staySignedIn) = (
                ref, cardVersion, account, password, staySignedIn
            )
        }
    }

    /// A one-use code for a sign-in waiting on one.
    public struct Code: Encodable, Sendable {
        public let ref: String
        public let code: String

        public init(ref: String, code: String) { (self.ref, self.code) = (ref, code) }
    }

    /// Explicit owner-confirmed request for a bound 1Password OTP on the active challenge (`POST /sign-in/code/1password`).
    public struct OnePasswordCodeRequest: Encodable, Sendable {
        public let ref: String
        public let cardVersion: String
        public let vaultId: String
        public let itemId: String
        public let itemVersion: String
        public let challengeOrigin: String

        public init(
            ref: String, cardVersion: String, vaultId: String, itemId: String, itemVersion: String,
            challengeOrigin: String
        ) {
            (self.ref, self.cardVersion, self.vaultId, self.itemId, self.itemVersion, self.challengeOrigin) = (
                ref, cardVersion, vaultId, itemId, itemVersion, challengeOrigin
            )
        }
    }

    /// What explicit one-attempt approval the sign-in pauses for.
    public enum ApprovalKind: String, UnknownTolerant, Encodable, Sendable {
        case redirect, uncertainAccount
        case unknown
    }

    /// Pending one-attempt approval metadata returned with `.approvalNeeded`.
    public struct Approval: Decodable, Sendable, Equatable {
        public let kind: ApprovalKind
        public let targetOrigin: String
        public let targetHost: String

        public init(kind: ApprovalKind, targetOrigin: String, targetHost: String) {
            (self.kind, self.targetOrigin, self.targetHost) = (kind, targetOrigin, targetHost)
        }
    }

    /// Non-secret 1Password binding metadata enabling an owner-confirmed OTP button on the active code challenge.
    public struct OnePasswordOtp: Decodable, Sendable, Equatable {
        public let vaultId: String
        public let itemId: String
        public let itemVersion: String
        public let challengeOrigin: String

        public init(vaultId: String, itemId: String, itemVersion: String, challengeOrigin: String) {
            (self.vaultId, self.itemId, self.itemVersion, self.challengeOrigin) = (
                vaultId, itemId, itemVersion, challengeOrigin
            )
        }
    }

    /// Explicit one-attempt approval payload (`POST /sign-in/approve`).
    public struct ApproveRequest: Encodable, Sendable {
        public let ref: String
        public let cardVersion: String
        public let approvalKind: ApprovalKind
        public let targetOrigin: String

        public init(ref: String, cardVersion: String, approvalKind: ApprovalKind, targetOrigin: String) {
            (self.ref, self.cardVersion, self.approvalKind, self.targetOrigin) = (
                ref, cardVersion, approvalKind, targetOrigin
            )
        }
    }

    /// What the site showed after a sign-in or code step: signed in, an approval, a code or a CAPTCHA asked, refused, or unknown.
    public enum Outcome: String, UnknownTolerant, Sendable {
        case signedIn, approvalNeeded, captchaNeeded, codeNeeded, failed
        case unknown
    }

    /// The computer's answer: the outcome and why, in Life's words with no secret in them.
    public struct Answer: Decodable, Sendable, Equatable {
        public let outcome: Outcome
        public let why: String
        public let approval: Approval?
        public let onePasswordOtp: OnePasswordOtp?

        public init(
            outcome: Outcome, why: String, approval: Approval? = nil, onePasswordOtp: OnePasswordOtp? = nil
        ) {
            (self.outcome, self.why, self.approval, self.onePasswordOtp) = (outcome, why, approval, onePasswordOtp)
        }
    }

    /// Request to list saved logins matching an open sign-in card (`POST /sign-in/matches`).
    public struct MatchesRequest: Encodable, Sendable {
        public let ref: String
        public let refresh: Bool?

        public init(ref: String, refresh: Bool? = nil) { (self.ref, self.refresh) = (ref, refresh) }
    }

    /// Which Vault source holds a matched login.
    public enum MatchSource: String, UnknownTolerant, Sendable {
        case onePassword = "1password"
        case unknown
    }

    /// One saved login matching the sign-in card's exact origin. Never cached on disk.
    public struct Match: Decodable, Sendable, Equatable, Identifiable {
        public let source: MatchSource
        public let vaultId: String
        public let itemId: String
        public let itemVersion: String
        public let title: String
        public let username: String?

        public var id: String { "\(source.rawValue):\(vaultId):\(itemId)" }

        /// Label shown on the sign-in card: "Sign in with 1Password · <item> · <username>".
        public var buttonLabel: String {
            let trimmedUser = username?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let trimmedUser, !trimmedUser.isEmpty {
                return "Sign in with 1Password · \(title) · \(trimmedUser)"
            }
            return "Sign in with 1Password · \(title)"
        }

        public init(
            source: MatchSource, vaultId: String, itemId: String, itemVersion: String, title: String,
            username: String?
        ) {
            (self.source, self.vaultId, self.itemId, self.itemVersion, self.title, self.username) = (
                source, vaultId, itemId, itemVersion, title, username
            )
        }
    }

    /// Matching logins for a sign-in card, plus any named provider failure so the form stays offered, and any
    /// already-waiting code/CAPTCHA step from an automatic sign-in on this card.
    public struct MatchesAnswer: Decodable, Sendable, Equatable {
        public let matches: [Match]
        public let error: String?
        public let waiting: Answer?

        public init(matches: [Match], error: String? = nil, waiting: Answer? = nil) {
            (self.matches, self.error, self.waiting) = (matches, error, waiting)
        }
    }

    /// His tap on one matched 1Password login (`POST /sign-in/1password`).
    public struct OnePasswordSignIn: Encodable, Sendable {
        public let ref: String
        public let cardVersion: String
        public let vaultId: String
        public let itemId: String
        public let itemVersion: String
        public let staySignedIn: Bool?

        public init(
            ref: String, cardVersion: String, vaultId: String, itemId: String, itemVersion: String,
            staySignedIn: Bool? = nil
        ) {
            (self.ref, self.cardVersion, self.vaultId, self.itemId, self.itemVersion, self.staySignedIn) = (
                ref, cardVersion, vaultId, itemId, itemVersion, staySignedIn
            )
        }
    }

    /// One explicitly opted-in retained browser session kept on his computer (`GET /sign-in/sessions`).
    public struct RetainedSession: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let origin: String
        public let account: String
        public let state: String
        /// ISO-8601 timestamp string (possibly with fractional seconds), decoded raw because `JSONDecoder.json()` uses
        /// `.deferredToDate`.
        public let lastUsedAt: String?

        public var host: String {
            guard let parsed = URL(string: origin)?.host, !parsed.isEmpty else { return origin }
            return parsed
        }

        public var siteLabel: String {
            host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        }

        /// Parsed date of `lastUsedAt` (supports ISO-8601 with and without fractional seconds).
        public var lastUsedDate: Date? {
            guard let lastUsedAt, !lastUsedAt.isEmpty else { return nil }
            for fractional in [true, false] {
                do {
                    return try Date.ISO8601FormatStyle(includingFractionalSeconds: fractional).parse(lastUsedAt)
                } catch { continue }
            }
            return nil
        }

        public init(id: String, origin: String, account: String, state: String, lastUsedAt: String? = nil) {
            (self.id, self.origin, self.account, self.state, self.lastUsedAt) = (
                id, origin, account, state, lastUsedAt
            )
        }
    }

    /// Response from `GET /sign-in/sessions`.
    public struct RetainedSessionsAnswer: Decodable, Sendable, Equatable {
        public let sessions: [RetainedSession]

        public init(sessions: [RetainedSession]) { self.sessions = sessions }
    }

    /// Request body for `POST /sign-in/sessions/revoke`.
    public struct RevokeSessionRequest: Encodable, Sendable {
        public let id: String

        public init(id: String) { self.id = id }
    }

    /// Wire outcome of revoking a retained browser session (`POST /sign-in/sessions/revoke`).
    public enum RevokeSessionOutcome: String, UnknownTolerant, Sendable {
        case revoked, pending
        case unknown
    }

    /// Response envelope from `POST /sign-in/sessions/revoke`.
    public struct RevokeSessionAnswer: Decodable, Sendable, Equatable {
        public let outcome: RevokeSessionOutcome

        public init(outcome: RevokeSessionOutcome) { self.outcome = outcome }
    }

    /// Visual emphasis for saved-login and manual-submit pills on a sign-in card (`life-ui-ux-design`).
    public enum ChoiceEmphasis: Equatable, Sendable {
        case primary
        case secondary
    }

    /// Which step of the sign-in form is active.
    public enum FlowStep: Equatable, Sendable {
        case approval
        case captcha
        case code
        case login
    }

    /// Pure interaction state for a sign-in card's saved logins and manual form. Shared by `AskActionsSection` and
    /// `SignInForm` so hierarchy, single-shot initial matching, Face ID cancellation, 1Password refresh failure, and
    /// explicit manual selection stay consistent and directly testable.
    public struct Flow: Equatable, Sendable {
        public var step: FlowStep = .login
        public var isBusy: Bool = false
        public var busyMatchID: String?
        public var didRunInitialMatch: Bool = false
        public var isManualEntry: Bool = false
        public var said: String?
        public var approval: Approval?
        public var onePasswordOtp: OnePasswordOtp?
        /// Signed in on the card's site.
        public var isDone: Bool = false

        public init(step: FlowStep = .login) {
            self.step = step
        }

        /// Suppresses the collapsed card's cream recommendation on `Sign in` when saved logins sit above it.
        public static func suppressesCardRecommendation(pickCount: Int) -> Bool {
            pickCount > 0
        }

        /// Saved-login pill emphasis: primary only when unambiguous (1 saved login) and the user is not entering
        /// manually. Multiple saved logins stay equal secondary choices.
        public func savedPickEmphasis(pickCount: Int, hasTypedPassword: Bool = false) -> ChoiceEmphasis {
            pickCount == 1 && !isManualEntry && !hasTypedPassword ? .primary : .secondary
        }

        /// Manual `Sign in` submit emphasis inside the form: primary when no saved logins exist or while typing a
        /// password manually.
        public func manualSubmitEmphasis(pickCount: Int, hasTypedPassword: Bool) -> ChoiceEmphasis {
            pickCount == 0 || hasTypedPassword ? .primary : .secondary
        }

        /// Runs on form appear. Returns `initialMatchID` once when a saved login was tapped from the card (never
        /// re-triggering on re-appear or refresh); marks manual entry when `initialMatchID == nil`.
        public mutating func beginOnAppear(initialMatchID: String?) -> String? {
            if let initialMatchID {
                guard !didRunInitialMatch else { return nil }
                didRunInitialMatch = true
                isManualEntry = false
                return initialMatchID
            }
            isManualEntry = true
            return nil
        }

        /// Starts a saved-login attempt (Face ID or 1Password). Returns `false` if another attempt is running.
        public mutating func startMatch(_ matchID: String) -> Bool {
            guard !isBusy else { return false }
            isBusy = true
            busyMatchID = matchID
            isManualEntry = false
            said = nil
            return true
        }

        /// Starts a manual password submission. Returns `false` if another attempt is running.
        public mutating func startManualSignIn() -> Bool {
            guard !isBusy else { return false }
            isBusy = true
            busyMatchID = nil
            isManualEntry = true
            said = nil
            return true
        }

        /// Starts a one-use code verification. Returns `false` if another attempt is running.
        public mutating func startVerifyCode() -> Bool {
            guard !isBusy else { return false }
            isBusy = true
            busyMatchID = nil
            said = nil
            return true
        }

        /// Face ID cancelled or the saved login was deleted before submission: sends nothing, triggers no auto-retry,
        /// and keeps saved choices reachable.
        public mutating func finishSavedPasswordMissing(stillExists: Bool) {
            isBusy = false
            busyMatchID = nil
            if !stillExists {
                said = "That saved login is no longer on this phone."
            }
        }

        /// Applies the server's sign-in or verification answer.
        public mutating func finish(answer: Answer, from: FlowStep) {
            isBusy = false
            busyMatchID = nil
            switch answer.outcome {
            case .signedIn:
                approval = nil
                onePasswordOtp = nil
                isDone = true
            case .approvalNeeded:
                awaitApproval(answer.approval, why: answer.why)
            case .codeNeeded:
                step = .code
                approval = nil
                onePasswordOtp = answer.onePasswordOtp
                if from == .code { said = answer.why }
            case .captchaNeeded:
                step = .captcha
                approval = nil
                said = nil
            case .failed, .unknown:
                step = .login
                approval = nil
                onePasswordOtp = nil
                said = answer.why
            }
        }

        /// Starts an owner-confirmed one-attempt approval. Returns `false` if another attempt is running.
        public mutating func startApproval() -> Bool {
            guard !isBusy, approval != nil else { return false }
            isBusy = true
            busyMatchID = nil
            said = nil
            return true
        }

        /// Clears the bound 1Password OTP option so manual entry remains unobstructed.
        public mutating func clearOnePasswordOtp() {
            onePasswordOtp = nil
        }

        /// Applies the terminal outcome of the shared `BrowserTurn` step once the sign-in's CAPTCHA finishes.
        public mutating func finishBrowserTurn(
            outcome: BrowserTurn.Outcome, why: String?, challenge: BrowserTurn.Answer? = nil
        ) {
            guard step == .captcha else { return }
            isBusy = false
            busyMatchID = nil
            switch outcome {
            case .signedIn, .solved:
                approval = nil
                onePasswordOtp = nil
                isDone = true
                said = nil
            case .approvalNeeded:
                awaitApproval(challenge?.approval, why: nil)
            case .codeNeeded:
                onePasswordOtp = challenge?.onePasswordOtp
                step = .code
                said = nil
            case .waiting:
                break
            case .failed, .closed, .timedOut, .unknown:
                step = .login
                approval = nil
                onePasswordOtp = nil
                said = why
            }
        }

        private mutating func awaitApproval(_ request: Approval?, why: String?) {
            approval = request
            onePasswordOtp = nil
            step = request == nil ? .login : .approval
            said = request == nil ? "The approval details are missing. Start again." : why
        }

        /// Applies a transport or server refusal. Returns whether the caller should refresh 1Password matches once.
        public mutating func finish(
            errorReason: String, from: FlowStep, isFailed: Bool, refreshesMatches: Bool
        ) -> Bool {
            isBusy = false
            busyMatchID = nil
            if from == .code || from == .approval, isFailed {
                step = .login
                approval = nil
                onePasswordOtp = nil
            }
            said = errorReason
            return refreshesMatches
        }

        /// Returns from the code, approval or CAPTCHA step back to login.
        public mutating func startOver() {
            step = .login
            approval = nil
            onePasswordOtp = nil
            said = nil
        }
    }
}

/// Settings → Privacy → Saved logins 1Password connection status and connect payload (`GET /vault/1password`,
/// `POST /vault/1password/connect`, `POST /vault/1password/disconnect`). Never in `read_settings`.
public enum VaultOnePassword {
    public struct Status: Decodable, Sendable, Equatable {
        public let connected: Bool
        public let opFound: Bool
        public let opSupported: Bool
        public let opVersion: String?
        public let vaultName: String?
        /// "Sign in without asking"; false from a computer that doesn't say.
        public let autoSignIn: Bool

        public init(
            connected: Bool, opFound: Bool, opSupported: Bool, opVersion: String? = nil, vaultName: String? = nil,
            autoSignIn: Bool = false
        ) {
            (self.connected, self.opFound, self.opSupported, self.opVersion, self.vaultName) = (
                connected, opFound, opSupported, opVersion, vaultName
            )
            self.autoSignIn = autoSignIn
        }

        private enum CodingKeys: String, CodingKey {
            case connected, opFound, opSupported, opVersion, vaultName, autoSignIn
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            try self.init(
                connected: c.decode(Bool.self, forKey: .connected), opFound: c.decode(Bool.self, forKey: .opFound),
                opSupported: c.decode(Bool.self, forKey: .opSupported),
                opVersion: c.decodeIfPresent(String.self, forKey: .opVersion),
                vaultName: c.decodeIfPresent(String.self, forKey: .vaultName),
                autoSignIn: c.decodeIfPresent(Bool.self, forKey: .autoSignIn) ?? false)
        }
    }

    /// `POST /vault/1password/auto-sign-in`.
    public struct AutoSignIn: Encodable, Sendable {
        public let enabled: Bool

        public init(enabled: Bool) { self.enabled = enabled }
    }

    /// Service account token sent once over the Mac link on Connect (his ruling D4). Never logged or cached.
    public struct Connect: Encodable, Sendable {
        public let token: String

        public init(token: String) { self.token = token }
    }
}
