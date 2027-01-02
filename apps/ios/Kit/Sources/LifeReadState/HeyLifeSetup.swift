import LifeTransport
import LifeWire

/// Where "Hey Life" stands, and the one thing still missing: read the same by first setup, the Pendant screen and
/// Settings, so each opens at that step.
///
/// A fact that wasn't read, or whose read failed, is nil: it never makes a step of its own, and never says Ready.
/// A pendant he paused is no problem of Hey Life's, so nothing here says so.
public struct HeyLifeSetup: Sendable, Equatable {
    /// One sample is enough to answer him: only his computer turning him down asks for more, never a count of samples.
    public enum Voice: Sendable, Equatable { case unknown, known }

    /// The next thing to do, or where it stands once nothing is missing.
    public enum Step: String, Sendable, CaseIterable {
        /// A fact is missing: nothing is claimed.
        case unread
        /// His computer has nothing yet that turns speech into words.
        case words
        case computerAway
        case voice
        /// His voice is taught, and there is no pendant to hear "Hey Life".
        case needsPendant
        case off
        case pendantAway
        case moreVoice
        case aiSignedOut
        case tryIt
        case ready

        /// Its line under "Hey Life", on the Pendant screen and in Settings.
        public var line: String {
            switch self {
            case .unread: "Unknown right now"
            case .words: "Your computer can’t turn speech into words yet."
            case .computerAway: "Computer offline. Reconnecting…"
            case .voice: "It doesn’t know your voice yet."
            case .needsPendant: "Needs a pendant"
            case .off: "Off. Life still hears you, and answers later."
            case .pendantAway: "Pendant out of range. Move it closer."
            case .moreVoice: "Voice needs more clips."
            case .aiSignedOut: "AI account signed out."
            case .tryIt: "Say it once to try it."
            case .ready: "Ready. It answers only you."
            }
        }

        /// Hey Life can't work as it stands, and he can help.
        public var needsHim: Bool {
            switch self {
            case .words, .computerAway, .voice, .pendantAway, .moreVoice, .aiSignedOut: true
            case .unread, .needsPendant, .off, .tryIt, .ready: false
            }
        }
    }

    /// His computer's own step for speech into words is still to do.
    public var needsWords: Bool
    public var voice: Voice?
    public var hasPendant: Bool
    /// The Hey Life switch.
    public var isOn: Bool?
    public var readiness: HeyLifeReadiness?
    /// This iPhone can't reach his computer.
    public var isComputerAway: Bool
    public var isPendantAway: Bool
    public var isAISignedOut: Bool
    /// This iPhone heard a "Hey Life" since it was opened.
    public var hasHeard: Bool

    public init(
        needsWords: Bool = false, voice: Voice? = nil, hasPendant: Bool, isOn: Bool? = nil,
        readiness: HeyLifeReadiness? = nil, isComputerAway: Bool = false, isPendantAway: Bool = false,
        isAISignedOut: Bool = false, hasHeard: Bool = false
    ) {
        self.needsWords = needsWords
        self.voice = voice
        self.hasPendant = hasPendant
        self.isOn = isOn
        self.readiness = readiness
        self.isComputerAway = isComputerAway
        self.isPendantAway = isPendantAway
        self.isAISignedOut = isAISignedOut
        self.hasHeard = hasHeard
    }

    /// Its line on a row. `isReading`: the first answer is still on its way, so nothing is unknown yet.
    public func line(isReading: Bool) -> String {
        let step = next
        return step == .unread && isReading ? "Checking" : step.line
    }

    public var next: Step {
        // First: until speech becomes words there is no voice service on his computer to reach.
        if needsWords { return .words }
        if isComputerAway || readiness?.voiceServerReachable == false { return .computerAway }
        guard let voice else { return .unread }
        if voice == .unknown { return .voice }
        guard hasPendant else { return .needsPendant }
        if isOn == false { return .off }
        if isPendantAway { return .pendantAway }
        if isOftenRefused { return .moreVoice }
        if isAISignedOut { return .aiSignedOut }
        guard isOn != nil, let readiness else { return .unread }
        return readiness.wakes.verified > 0 || hasHeard ? .ready : .tryIt
    }

    /// This week Life turned down his "Hey Life" for its voice at least as often as it took it.
    private var isOftenRefused: Bool {
        guard let wakes = readiness?.wakes else { return false }
        return wakes.refusedForVoice > 0 && wakes.refusedForVoice >= wakes.verified
    }

    /// Nil when his computer didn't answer: nothing is claimed from it.
    public static func readReadiness(using api: any HeyLifeReadAPI) async -> HeyLifeReadiness? {
        do { return try await api.readHeyLifeReadiness() } catch { return nil }
    }

    /// Only when his computer says the sign-in is gone now, never from an answer that failed once.
    public static func isAISignedOut(_ integrations: IntegrationList?) -> Bool {
        guard let ai = integrations?.integration("ai") else { return false }
        if ai.needsSignIn == true { return true }
        guard ai.state == .waitingOnUser || ai.state == .broken else { return false }
        return ai.requirements.contains { ($0.kind == "sign_in" || $0.kind == "key") && $0.done == false }
    }
}

/// What his computer made of the "Hey Life" he just said, told only from its own counts: they come a minute or more
/// later, so nobody waits for them.
public enum HeyLifeVoiceCheck: Sendable, Equatable {
    case himself, notSure

    /// Nil while the counts haven't moved, or one of the two couldn't be read.
    public init?(before: HeyLifeReadiness?, now: HeyLifeReadiness?) {
        guard let before = before?.wakes, let now = now?.wakes else { return nil }
        if now.verified > before.verified {
            self = .himself
        } else if now.refusedForVoice > before.refusedForVoice {
            self = .notSure
        } else {
            return nil
        }
    }
}
