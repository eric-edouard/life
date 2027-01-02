import Glance
import LifeCache
import Wire
import LifeReadState
import LifeTransport
import LifeWire
import Foundation
import Observation

/// One exchange. The phone holds pending asks until Life’s record adopts them.
public struct ThreadEntry: Identifiable, Equatable, Sendable, Codable {
    public enum Phase: String, Sendable, Codable {
        /// A disconnected ask stays sending during reattachment. Waiting means queued offline.
        case sending, waiting, answered, failed, stopped
    }

    public let id: UUID
    public let at: Date
    public var timeZone: String?
    public let words: String
    public var spoken: ThreadWireEntry.Spoken?
    public var pressId: String?
    public var isPendantPaused: Bool?
    public var files: [ThreadFile]?
    /// The key that makes a retry ask once.
    public var key: String
    public var phase: Phase
    public var entry: Int?
    /// A confirmed steer shares the response on this earlier entry, until Life answers it on its own.
    public var replyEntry: Int?
    /// Life's answer: Markdown, with its blocks fenced (`AnswerPart.parts`), every one checked by Life before it is sent.
    public var answer: String?
    /// When Life answered; nil on an ask with no answer yet.
    public var answeredAt: Date?
    /// Saved lines confirmed by this phone’s reply.
    public var memoryReceipt: MemoryReceipt?
    public var refs: [String] = []
    public var lifeReaction, ownerReaction: String?
    /// His words were a tap on a quick edit (a draft's chip): `edit:tap`, not `edit:words`.
    public var tap: Bool?
    /// How he entered his words in Ask Life's composer (`typed` or `dictated`), preserved across retries.
    public var input: MainSessionRequest.Input?
    public var matter: String?
    public var why: String?
    public var code: MainSessionErrorCode?
    public var failureAction: MainSessionFailureAction?
    /// Life refused it for his voice (`ThreadWireEntry.isVoiceUnverified`).
    public var isVoiceUnverified: Bool?
    /// Life replied that it does not take this ask, so its key is spent (his other phone answered that question first).
    public var isRefused: Bool?
    /// A try under its key may have reached Life, which has not said how it ended: set before a call leaves and on
    /// any cut, timeout, or line heard, cleared only by Life's own result. Retries reuse its key and it cannot be
    /// withdrawn as waiting.
    public var mayHaveGone: Bool?
    /// Consumed on restore for asks stopped before Stops were saved separately.
    var isStopping: Bool?
    /// The interrupted entry these words take up (`LifeThread.continueAsk`).
    public var continues: Int?
    /// The "Hey Life" wake whose live words these are, sent by his tap on its bubble's Send (`sendHeyLifeWords`).
    public var wakeStart: Date?
    /// Actual captured audio start of a tapped or verified "Hey Life" send (may precede `wakeStart` by pre-roll).
    public var speechStart: Date?
    /// He explicitly tapped Send on the "Hey Life" preview, so Life skips intent screening.
    public var byTap: Bool?
    /// That request ended for good because he turned to something else: Life leaves its message card for his Send.
    public var closed: Bool?
    /// Some kept words after his confirmed "Hey Life" greeting were not in a turn confirmed as his voice: Life leaves its message card for his Send.
    public var isPartlyUnconfirmed: Bool?
    /// Its answer names a card: what he asked for is on its way to the page that shows it.
    public var hasCard: Bool { refs.contains { $0.hasPrefix("dec_") } || answer?.contains("life:dec_") == true }
    /// Interrupted while Life worked on it: Continue takes it up, and its words are never sent again.
    public var isInterrupted: Bool { phase == .failed && code == .interrupted && entry != nil }
    /// Interrupted during an active provider block with no alternative: never raw-retried as a fresh ask.
    public var isBlocked: Bool { phase == .failed && code == .blocked && entry != nil }
    /// Whether tapping a failed question bubble may re-send its raw words as a brand-new ask.
    public var canAskAgain: Bool { pressId == nil && !isInterrupted && !isBlocked }
    /// Screen at submission, preserved for retries and the setup tab.
    public var screen: MainSessionScreen?
    public var failure: String {
        switch code {
        case .agentServiceOff: return "Automatic work is off, so Life can’t answer."
        case .agentServiceUnreachable: return "Life’s agents did not answer. Try again in a moment."
        case .interrupted, .blocked, .questionClosed, .wakeAlreadyAsked, .wakeDismissed, .unknown, nil:
            return why.flatMap { $0.isEmpty ? nil : $0 } ?? "I couldn’t answer that."
        }
    }
    public var follows: Int?
    public var handed: [ThreadWireEntry.Handed]?
    public var reactions: [ThreadWireEntry.Reaction]?
    public var progress: ThreadWireEntry.Progress?
    public var reminder: ThreadWireEntry.Reminder?
    public var reminders: [ThreadWireEntry.Reminder]?
    /// What his words were about: the header over them in his bubble.
    public var about: ThreadWireEntry.About?
    public var peerDirect: ThreadWireEntry.PeerDirect?
    public var voiceExchange: ThreadWireEntry.VoiceExchange?
    public var hostUpdate: ThreadWireEntry.HostUpdateNotice?
    /// The entry whose questions these words answer (`QuestionReply`).
    public var answersQuestionsOf: Int?
    /// His answer tapped in a notification, until Life has it: every attempt says on that notification how it went.
    public var tapped: ThreadNotification.TappedAnswer?
    /// Sent to Life as a notification's tap. Only the first reply to a question is one: Life refuses a later one.
    var isFromNotification: Bool { tapped != nil && QuestionReply.parse(key)?.reply == 0 }
}

/// Ordered pieces of an in-flight streamed answer so visuals and trailing prose stay in their final positions.
public enum LivePart: Equatable, Sendable {
    case words(String)
    case visualLoading(String)
    case block(LifeBlock)

    public var isVisualLoading: Bool {
        if case .visualLoading = self { true } else { false }
    }
    /// A visual, drawn or still loading: it keeps its own actions' room.
    public var isVisual: Bool {
        if case .block(.visual) = self { true } else { isVisualLoading }
    }
}

/// Streaming progress observed by one row.
@preconcurrency
@MainActor @Observable
public final class LiveAnswer {
    public struct Step: Equatable, Sendable {
        public let verb, what: String
    }
    /// Where his ask stands, as Life said it: never "thinking" before something thinks (his word of 4 Dec 2026).
    public enum Stage: Equatable, Sendable { case sending, received, reconnecting, offline, queued, thinking }
    public var stage: Stage { connection ?? progress }
    internal var progress: Stage = .sending
    internal var connection: Stage?
    @ObservationIgnored internal var lineCount: Int = 0
    @ObservationIgnored internal var attempt: Int = 0
    public var step: Step?
    /// Ordered provisional answer parts (prose runs, in-place visual loading slots, and server-validated blocks).
    public var parts: [LivePart] = []
    /// Start index in `parts` of the current answer generation (advanced when a new tool step begins, matching
    /// the server's `parts = []` reset so current-generation visuals keep stable `"visual-0"` IDs on settlement).
    public var currentGenerationStart = 0
    /// Provisional text runs (kept alongside `parts` for trace/test compatibility).
    public var words: [String] = []
    /// The next words begin a separate run, leaving earlier public updates in place.
    public var isPastStep = false
    /// True while any `life:visual` slot is actively streaming before its closing fence lands.
    public var isVisualLoading: Bool { parts.contains(where: \.isVisualLoading) }
    /// True once any prose, visual slot, or block has streamed on screen (suppresses duplicate arrival animations).
    public var hasStreamedContent: Bool { !parts.isEmpty }
    /// Its first words came (counted in `answersBegun`). It changes once, where `parts` changes with every word.
    internal var hasBegun = false
    /// Something of it shows besides the working line. Never reads `parts`, so the thread can ask it as words stream.
    public var isShown: Bool { hasBegun || connection != nil || faceID != nil }
    /// A Face ID check this answer confirms in place, once Life asked one.
    public var faceID: InlineFaceID?
    public init() {}

    /// Computes stable SwiftUI slot IDs across `.loading` → `.ready` → settled: current-generation visuals receive
    /// `"visual-0"`, `"visual-1"`, ... while superseded pre-tool-call visuals receive `"prior-visual-<offset>"`.
    public static func slotID(
        offset: Int,
        isVisual: Bool,
        isCurrentGeneration: Bool,
        currentVisualOrdinal: inout Int
    ) -> String {
        guard isVisual else { return "part-\(offset)" }
        guard isCurrentGeneration else { return "prior-visual-\(offset)" }
        defer { currentVisualOrdinal += 1 }
        return "visual-\(currentVisualOrdinal)"
    }
}
