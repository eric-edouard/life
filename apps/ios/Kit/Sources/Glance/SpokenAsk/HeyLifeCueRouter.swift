import Foundation

/// Pure decision and deduplication logic for eyes-free Hey Life cues (`HeyLifeCue`).
/// Maps real `SpokenAskState` transitions to at most one cue per `(askID, kind)`, prevents repeat cues on fallback
/// notifications, respects quiet/recording states, and limits main-thread feedback to haptics.
public struct HeyLifeCueRouter: Equatable, Sendable {
    public enum Kind: String, Hashable, CaseIterable, Sendable {
        case wake = "hey-life-wake"
        case sent = "hey-life-sent"
        case answered = "hey-life-answered"
        case failure = "hey-life-failure"

        public var filename: String { "\(rawValue).caf" }
    }

    public enum Haptic: Equatable, Sendable {
        case light, error
    }

    public enum Output: Equatable, Sendable {
        case silent
        case sound(Kind)
        case haptic(Haptic)
    }

    public struct Context: Equatable, Sendable {
        public var isOnMainThread: Bool
        public var isQuiet: Bool
        public var isRecording: Bool

        public init(isOnMainThread: Bool = false, isQuiet: Bool = false, isRecording: Bool = false) {
            self.isOnMainThread = isOnMainThread
            self.isQuiet = isQuiet
            self.isRecording = isRecording
        }
    }

    private struct Key: Hashable, Sendable {
        let askID: UUID
        let kind: Kind
    }

    private var played: Set<Key> = []

    public init() {}

    /// Marks `(askID, kind)` as already played so later transitions or fallback notifications do not replay it.
    public mutating func markPlayed(askID: UUID, kind: Kind) {
        let key = Key(askID: askID, kind: kind)
        played.insert(key)
        pruneIfNeeded(keeping: askID)
    }

    /// Whether a fallback local notification should attach the wake cue sound (and claim `(ask.id, .wake)`).
    /// Returns `false` in foreground (where `willPresent` suppresses local wake notifications), when not the first
    /// notice, when the ask is not in a wake-eligible state, when quiet/recording is active, or when `.wake` was
    /// already played for this ask.
    public mutating func shouldAttachWakeSound(
        for ask: SpokenAskState, isFirst: Bool, isInForeground: Bool, context: Context
    ) -> Bool {
        guard isFirst, !isInForeground, Self.kind(for: ask) == .wake, !context.isQuiet, !context.isRecording else {
            return false
        }
        let key = Key(askID: ask.id, kind: .wake)
        guard played.insert(key).inserted else { return false }
        pruneIfNeeded(keeping: ask.id)
        return true
    }

    /// Evaluates one `SpokenAskState` change and returns the cue to emit (sound, main-thread haptic, or silent).
    public mutating func follow(_ ask: SpokenAskState?, context: Context) -> Output {
        guard let ask, let kind = Self.kind(for: ask) else { return .silent }
        let key = Key(askID: ask.id, kind: kind)
        guard played.insert(key).inserted else { return .silent }
        pruneIfNeeded(keeping: ask.id)

        if context.isOnMainThread {
            // Main thread uses haptics only; answers and local send failures are already tapped by `ThreadView`.
            switch kind {
            case .wake, .sent: return .haptic(.light)
            case .answered: return .silent
            case .failure: return ask.sent != nil ? .silent : .haptic(.error)
            }
        }
        guard !context.isQuiet, !context.isRecording else { return .silent }
        return .sound(kind)
    }

    /// Maps a `SpokenAskState` to its cue kind, or `nil` when no cue should fire (continuations, stopped asks, guest/voice
    /// refusals, and temporary delays).
    public static func kind(for ask: SpokenAskState) -> Kind? {
        switch ask.phase {
        case .listening where ask.sent == nil && ask.isContinuation != true:
            return .wake
        case .listening where ask.sent != nil, .transcribing where ask.sent != nil:
            guard let held = ask.sendHeld else { return .sent }
            return isDefinitiveSendFailure(held) ? .failure : nil
        case .answering:
            return .sent
        case .answered:
            return .answered
        case .ended(let end):
            return isDefinitiveFailure(end) ? .failure : nil
        case .entryEnded(_, let line, _):
            return isDefinitiveEntryFailure(line) ? .failure : nil
        case .listening, .transcribing:
            return nil
        }
    }

    /// Only definitive, meaningful phone-local failures produce a failure cue; temporary delays and wake refusals stay silent.
    private static func isDefinitiveFailure(_ end: HeyLifeEnd) -> Bool {
        switch end {
        case .transcriptionOff, .noNews: true
        case .wakeRefused, .pendantDropped, .liveLost, .offline, .macNotAnswering, .unknownPhone, .uploadFailed,
            .spokenCancelled:
            false
        }
    }

    /// Held local send states: offline wait and user stop are never failures.
    private static func isDefinitiveSendFailure(_ held: String) -> Bool {
        let normalized = normalize(held)
        guard !normalized.isEmpty else { return false }
        return !nonFailureSendHeldLines.contains(normalized)
    }

    /// Server-ended entries: user stop and guest/voice/non-request refusals stay silent.
    private static func isDefinitiveEntryFailure(_ line: String) -> Bool {
        let normalized = normalize(line)
        guard !normalized.isEmpty else { return false }
        return !nonFailureEntryLines.contains(normalized)
    }

    private static func normalize(_ text: String) -> String {
        text
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "'", with: "\u{2019}")
            .replacingOccurrences(of: "\u{2018}", with: "\u{2019}")
            .replacingOccurrences(of: "\u{201C}", with: "\"")
            .replacingOccurrences(of: "\u{201D}", with: "\"")
            .lowercased()
    }

    private static let nonFailureSendHeldLines: Set<String> = [
        "waiting for a connection",
        "stopped",
        "you stopped this.",
    ]

    private static let nonFailureEntryLines: Set<String> = [
        "stopped",
        "you stopped this.",
        "that wasn’t your voice, so life did nothing.",
        "life didn’t recognize your voice. say \"hey life\" to try again.",
        "life doesn’t know your voice yet. teach it in life’s setup on your computer, or in settings › pendant › voices and words › voice recognition on iphone.",
        "life didn’t know your voice yet, so it did nothing.",
        "life couldn’t check your voice. say \"hey life\" to try again.",
        "someone else was talking when you pressed. say it again if you meant life.",
        "life wasn’t sure that was for it. say it again.",
        "life didn’t hear \"hey life\", so it did nothing.",
        "that request was too old. say it again if you still want it.",
        "life couldn’t tell what you said before the press. say it again.",
        "hey life was heard, but you cancelled it.",
        "hey life was heard, with no request for life.",
    ]

    private mutating func pruneIfNeeded(keeping askID: UUID) {
        if played.count > 48 {
            played = played.filter { $0.askID == askID }
        }
    }
}
