import LifeWire
import Wire
import Foundation

/// His card's sign-in form (his ruling D1 of 17 Dec 2026): `POST /sign-in` with the card, the version his form showed,
/// the account and his password; `POST /sign-in/code` with a one-use code when the site asks one; `POST /sign-in/captcha`
/// with his presses when it shows a CAPTCHA, or when a public page does on a card of its own. All go to his Mac alone, which hands them to Life's sign-in browser for the card's site and keeps nothing. The answer is what the site
/// showed; Life answers the card itself once it shows him signed in.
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

    /// A look at the CAPTCHA a sign-in waits on, with his press on its last picture if he made one.
    public struct CaptchaLook: Encodable, Sendable {
        public let ref: String
        public let cardVersion: String
        public let press: CaptchaPress?

        public init(ref: String, cardVersion: String, press: CaptchaPress?) {
            (self.ref, self.cardVersion, self.press) = (ref, cardVersion, press)
        }
    }

    /// Where he pressed, in the picture's own points. One on a picture since replaced does nothing on his Mac.
    public struct CaptchaPress: Encodable, Sendable, Equatable {
        public let generation: String
        public let x: Double
        public let y: Double

        public init(generation: String, x: Double, y: Double) {
            (self.generation, self.x, self.y) = (generation, x, y)
        }
    }

    /// The site's CAPTCHA as his Mac's browser shows it now: a JPEG, and its size in points. In memory alone.
    public struct Captcha: Decodable, Sendable, Equatable {
        public let generation: String
        public let width: Double
        public let height: Double
        public let picture: Data

        public init(generation: String, width: Double, height: Double, picture: Data) {
            (self.generation, self.width, self.height, self.picture) = (generation, width, height, picture)
        }
    }

    /// What the site showed after it: signed in, a code or a CAPTCHA asked, a public page's CAPTCHA solved, refused, or a
    /// page Life can't read.
    public enum Outcome: String, UnknownTolerant, Sendable {
        case signedIn, captchaNeeded, codeNeeded, solved, failed
        case unknown
    }

    /// The Mac's answer: the outcome and why, in Life's words with no secret in them.
    public struct Answer: Decodable, Sendable, Equatable {
        public let outcome: Outcome
        public let why: String
        /// Its picture, in the answer to a `CaptchaLook` while the CAPTCHA stands.
        public let captcha: Captcha?

        public init(outcome: Outcome, why: String, captcha: Captcha? = nil) {
            (self.outcome, self.why, self.captcha) = (outcome, why, captcha)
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

    /// Matching logins for a sign-in card, plus any named provider failure so the form stays offered.
    public struct MatchesAnswer: Decodable, Sendable, Equatable {
        public let matches: [Match]
        public let error: String?

        public init(matches: [Match], error: String? = nil) { (self.matches, self.error) = (matches, error) }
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

        public var host: String {
            guard let parsed = URL(string: origin)?.host, !parsed.isEmpty else { return origin }
            return parsed
        }

        public var siteLabel: String {
            host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        }

        public init(id: String, origin: String, account: String, state: String) {
            (self.id, self.origin, self.account, self.state) = (id, origin, account, state)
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
        case captcha
        case code
        case login
    }

    /// Whether a failed look means his Mac no longer holds the CAPTCHA: a connection that dropped says nothing of it.
    public static func endsCaptcha(_ error: MCPError) -> Bool {
        switch error {
        case .unreachable, .offline, .timedOut, .streamDropped, .cancelled: false
        default: true
        }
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
        /// Signed in, or a public page's CAPTCHA solved.
        public var isDone: Bool = false
        /// The CAPTCHA's last picture; none until the first look comes back.
        public private(set) var captcha: Captcha?
        /// His presses not answered yet, the first one on its way: squares tapped fast all count, in order.
        public private(set) var presses: [CaptchaPress] = []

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
            case .signedIn, .solved:
                isDone = true
            case .codeNeeded:
                step = .code
                if from == .code { said = answer.why }
            case .captchaNeeded:
                step = .captcha
                captcha = answer.captcha ?? captcha
                presses.removeAll { $0.generation != captcha?.generation }
                return
            case .failed, .unknown:
                step = .login
                said = answer.why
            }
            (captcha, presses) = (nil, [])
        }

        /// His press on the picture shown, at `x`, `y` of its own points.
        public mutating func press(x: Double, y: Double) {
            guard step == .captcha, let captcha else { return }
            presses.append(CaptchaPress(generation: captcha.generation, x: x, y: y))
        }

        /// A look at the CAPTCHA came back, after `press` if it carried one. Nothing once he started over.
        public mutating func finishLook(answer: Answer, after press: CaptchaPress?) {
            guard step == .captcha else { return }
            if press != nil, !presses.isEmpty { presses.removeFirst() }
            said = nil
            finish(answer: answer, from: .captcha)
        }

        /// A look failed. His Mac only out of reach still holds the CAPTCHA: the next look asks again, never the press.
        public mutating func failLook(_ error: MCPError, after press: CaptchaPress?) {
            guard step == .captcha else { return }
            if press != nil, !presses.isEmpty { presses.removeFirst() }
            said = error.reason
            guard SiteSignIn.endsCaptcha(error) else { return }
            (step, captcha, presses) = (.login, nil, [])
        }

        /// Applies a transport or server refusal. Returns whether the caller should refresh 1Password matches once.
        public mutating func finish(
            errorReason: String, from: FlowStep, isFailed: Bool, refreshesMatches: Bool
        ) -> Bool {
            isBusy = false
            busyMatchID = nil
            if from == .code, isFailed {
                step = .login
            }
            said = errorReason
            return refreshesMatches
        }

        /// Returns from the code or CAPTCHA step back to login.
        public mutating func startOver() {
            (step, captcha, presses) = (.login, nil, [])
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

        public init(
            connected: Bool, opFound: Bool, opSupported: Bool, opVersion: String? = nil, vaultName: String? = nil
        ) {
            (self.connected, self.opFound, self.opSupported, self.opVersion, self.vaultName) = (
                connected, opFound, opSupported, opVersion, vaultName
            )
        }
    }

    /// Service account token sent once over the Mac link on Connect (his ruling D4). Never logged or cached.
    public struct Connect: Encodable, Sendable {
        public let token: String

        public init(token: String) { self.token = token }
    }
}
