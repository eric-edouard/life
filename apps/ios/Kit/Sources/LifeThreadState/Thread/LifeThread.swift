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

/// Life’s main conversation. Live and replayed replies apply settings once. Reactions start no turn.
@preconcurrency
@MainActor @Observable
public final class LifeThread {
    /// His Stop on a row, owed to Life until it says the ask is over.
    fileprivate struct OwedStop: Codable, Sendable {
        var key: String
        /// When he tapped it.
        var at: Date
        /// Life took it: only the row's end is still to be read.
        var isConfirmed = false
    }
    /// Exact error line the server stores when an owner Stop ended the turn (`main-turn-end.ts` `STOPPED`).
    private static let serverStoppedMessage = "You stopped this."
    /// The Stops he tapped, by row, on disk until each ask ends: a row here is never sent again, and never shown stopped
    /// before Life says so.
    /// A notification names its push before a paired read can supply the ask key.
    fileprivate struct NotificationStop: Codable, Hashable, Sendable {
        let push: String
        let shown: Int?
        let origin: URL
        let client: String?
    }
    private var notificationStops: Set<NotificationStop> = []
    private var owedStops: [UUID: OwedStop] = [:]

    /// Whether he stopped this ask and Life has not ended it yet.
    public func isStopping(_ id: UUID) -> Bool { owedStops[id] != nil }

    /// Whether the user is actively viewing the main Life thread on screen: closes un-woken Hey Life continuations
    /// once the initial utterance submits so the phone stays under their direct control.
    @ObservationIgnored public var isOnMainThread = false
    /// True when scrolled more than one viewport height above the bottom of the thread; drives the jump-to-bottom chip.
    public var showsScrollToBottom = false
    /// True while an open inline card's answers sit under the floating jump button.
    public var hidesFloatingPills = false
    /// Up to when he has read Life's words on this phone; nil until the thread first showed.
    public private(set) var readThrough: Date?
    /// Life's words he hasn't read, while they start above what he sees; drives the pill that takes him there.
    public var unreadAbove: ThreadTimeline.Unread?
    /// The same, while they start below what he sees.
    public var unreadBelow: ThreadTimeline.Unread?
    fileprivate struct PendingWakeCancel: Codable, Sendable {
        var cancel: HeyLifeCancel
        var at: Date
    }

    fileprivate struct Kept: Codable, Sendable {
        var pending: [ThreadEntry]
        var wire: [ThreadWireEntry]
        var changes: [PhoneChange]?
        var known: [PhoneChange.Key: PhoneChange.Value]?
        var read: String?
        var readAt: Date?
        var rowIDs: [Int: UUID]?
        var rowInputs: [Int: MainSessionRequest.Input]?
        /// What Life's reads said he deleted: kept so a kept notification exchange never brings one back after a relaunch.
        var deletedIDs: [Int]?
        var deletedKeys: [String]?
        /// Wake cancellations waiting to reach the host so offline/reconnecting cancels survive app restart.
        var pendingWakeCancels: [PendingWakeCancel]?
        var readThrough: Date?
        var notificationStops: Set<NotificationStop>?
        var owedStops: [UUID: OwedStop]?
        /// Follow-up messages queued behind an active turn, persisted so closing the app never drops them.
        var queuedAsks: [QueuedAsk]?
    }
    /// Cursor for loading older pages of this conversation (`read_life_conversation`).
    public struct HistoryCursor: Equatable, Sendable {
        public let before: String
        public let beforeId: Int?

        public init(before: String, beforeId: Int? = nil) {
            self.before = before
            self.beforeId = beforeId
        }

        public static func of(_ read: ThreadRead) -> Self? {
            if let next = read.nextEntries {
                return Self(before: next.before, beforeId: next.beforeId)
            }
            return read.earlier.map { Self(before: $0, beforeId: nil) }
        }
    }
    private enum ExchangeReveal { case entry(Int), latest }
    private static let key = "thread"
    private static let kept = 300
    private static let retryLimitSeconds: Int = 30
    private var deletedIDs: Set<Int> = []
    private var deletedKeys: Set<String> = []
    @ObservationIgnored public var evictFile: (ThreadFile) -> Void = { _ in }

    /// His "Hey Life" asks, from each on-device wake to Life's answer or why none came (`SpokenAsks`).
    public private(set) var heyLife = SpokenAsks() {
        didSet {
            let (was, isNow) = (oldValue.shown.flatMap(Self.beforeEntry), heyLifeBeforeEntry)
            if was?.id != isNow?.id || oldValue.shown?.hasEntry != heyLife.shown?.hasEntry
                || oldValue.shown?.sent != heyLife.shown?.sent
                || oldValue.shown?.activeStartedAt != heyLife.shown?.activeStartedAt
            {
                invalidateTimeline()
            }
            if let was, was.id != isNow?.id { onSpokenWakeSettled?() }
            if oldValue.shown != heyLife.shown { onHeyLifeChange?(heyLife.shown) }
            if hasNewSpokenAnswer(since: oldValue.shown) { answersBegun += 1 }
            if let onWakeEnded, oldValue.endings != heyLife.endings {
                heyLife.endings.filter { !oldValue.endings.contains($0) }.forEach(onWakeEnded)
            }
            scheduleHeyLifeChange()
        }
    }
    /// The newest ask changed: the Live Activity (or its notification) follows it.
    @ObservationIgnored public var onHeyLifeChange: ((SpokenAskState?) -> Void)?
    /// Whether what entry `entry` handed over is still to be done, by an agent at work or one yet to begin; nil when no
    /// read has shown that entry (the thread is read only in front).
    public func isWorkRunning(on entry: Int?) -> Bool? {
        wire.first { $0.id == entry }?.handed.contains { $0.activity == nil }
    }

    /// The newest ask he typed on this phone moved, for what shows it outside Life (`AskedOutside`); nil once the thread
    /// starts over.
    @ObservationIgnored public var onAskedChange: ((AskedAsk?) -> Void)?
    /// What stands between this phone and Life, as the store last found it.
    @ObservationIgnored public var reach = AskedAsk.Reach.here {
        didSet { if reach != oldValue { tellAsked() } }
    }
    /// The key of the newest ask he typed since launch, and what was last told of it.
    @ObservationIgnored private var askedKey: String?
    @ObservationIgnored private var toldAsked: AskedAsk?

    private func tellAsked() {
        // Between two writes the ask can be in neither list: nothing is told until it is in one again.
        guard let onAskedChange, let askedKey, let ask = asked(askedKey), ask != toldAsked else { return }
        toldAsked = ask
        onAskedChange(ask)
    }

    private func asked(_ key: String) -> AskedAsk? {
        guard let id = UUID(uuidString: key) else { return nil }
        let row = pending.first { $0.key == key }
        let saved = wire.last { record in
            record.pressId == key || (row.map { Self.isSameAsk($0, record) } ?? (record.askKey == key))
        }
        let isPress = row?.pressId != nil || saved?.pressId != nil
        guard let words = isPress ? PressCopy.pressed : row?.words ?? saved?.words else { return nil }
        // Life's own record says the most: whether it settled, and what it handed over. One sharing an earlier ask's
        // answer has an empty one of its own.
        if let saved {
            let reply = saved.replyEntry.flatMap { number in wire.first { $0.id == number } } ?? saved
            let isSettled = saved.error != nil || reply.error != nil || reply.answer?.isEmpty == false
            // Work it started hangs on its own entry, not on the one whose answer it shares.
            let isWorkRunning = [saved.id, reply.id].contains { self.isWorkRunning(on: $0) == true }
            return AskedAsk(
                id: id, words: words,
                standing: isSettled ? .settled(isWorkRunning: isWorkRunning) : .taken(entry: saved.id))
        }
        guard let row else { return nil }
        let standing: AskedAsk.Standing =
            switch (row.phase, row.entry) {
            case (.stopped, _), (.failed, .some): .settled(isWorkRunning: false)
            case (.failed, nil): .notSent(line: row.failure)
            case (_, let entry?): .taken(entry: entry)
            case (.waiting, nil):
                .waiting(count: unsentCount, reach: reach == .here ? .offline : reach)
            case (_, nil):
                reach == .here ? .sending : .waiting(count: unsentCount, reach: reach)
            }
        return AskedAsk(id: id, words: words, standing: standing)
    }

    /// His asks that wait for Life to be back.
    private var unsentCount: Int {
        pending.count { $0.entry == nil && ($0.phase == .waiting || $0.phase == .sending) }
    }

    /// The newest ask while no entry of Life's shows it: listening, transcribing, or ended for a reason only the phone
    /// knows, which stays until anything newer lands in the thread. What the thread's bubble and the toast draw.
    public var heyLifeBubble: SpokenAskState? {
        // Once his tap sent the words, his question row stands for them (until newer uncovered speech arrives).
        guard let ask = heyLife.shown, !ask.hasEntry, ask.sent == nil else { return nil }
        // Never surface an empty ambient-noise continuation placeholder until real follow-up words arrive.
        if ask.isContinuation == true, ask.words == nil, ask.phase == .listening || ask.phase == .transcribing {
            return nil
        }
        guard case .ended = ask.phase, let anchor = ask.activeStartedAt ?? ask.wakes.last?.start else { return ask }
        let isSuperseded = wire.contains { $0.at > anchor } || pending.contains { $0.at > anchor }
        return isSuperseded ? nil : ask
    }
    /// Whether `row` is one of this phone's "Hey Life" asks: its working line then keeps room for "Still listening".
    public func isHeyLifeRow(_ row: ThreadEntry) -> Bool { heyLife.holds(key: row.key, entry: row.entry) }

    /// Whether what he says now, with no "Hey Life", still goes with the ask in `row`: his words went, and the reducer
    /// takes more until its own window closes. Not once he tapped Stop, the pendant was lost or Hey Life went off
    /// (`stopSayingStillListening`), nor while new words of his show in the composer.
    public func isStillListening(on row: ThreadEntry) -> Bool {
        guard let ask = heyLife.shown, heyLifeBubble == nil, ask.id != notStillListening else { return false }
        return ask.isHearing(at: now()) && heyLife.holds(key: row.key, entry: row.entry, in: ask.id)
    }

    /// The pendant's level while a voice is heard in that window, before its words show; nil at rest.
    public var stillListeningLevel: Double? { heyLife.shown?.phase == .listening ? heyLife.shown?.level : nil }

    /// The ask that no longer says "Still listening", whatever its window says.
    private var notStillListening: UUID?
    public func stopSayingStillListening() { notStillListening = heyLife.shown?.id }

    /// The newest "Hey Life" ask while Life has no entry for it: what the thread's bubble and the listening toast
    /// stand in for. Once its entry lands, the entry's own row shows it.
    public var heyLifeBeforeEntry: SpokenAskState? { heyLife.shown.flatMap(Self.beforeEntry) }
    private static func beforeEntry(_ ask: SpokenAskState) -> SpokenAskState? { ask.isBeforeEntry ? ask : nil }
    /// Life's join gap for a spoken ask (`askJoinGapMs` on its thread read): speech within it joins the same ask.
    public var askJoinGap: TimeInterval = 15
    /// The newest ask no longer waits to be picked up after a relaunch: he sent or cancelled it, its entry landed or it ended.
    @ObservationIgnored public var onSpokenWakeSettled: (() -> Void)?
    /// Called when Life's reply carries a `liveVoice` act so a foreground app can start live voice with `greets=1`.
    /// Entry `entry` asks for a live conversation here: this app's own ask.
    @ObservationIgnored public var onLiveVoiceAct: (@MainActor (_ entry: Int) -> Void)?
    /// The same for a "Hey Life" ask that landed another way (`spokenLiveVoiceAsk`), told at every read that holds it.
    @ObservationIgnored public var onSpokenLiveVoiceAsk: (@MainActor (_ entry: Int) -> Void)?
    /// One wake ended, once a wake (`SpokenAsks.endings`).
    @ObservationIgnored public var onWakeEnded: ((HeyLifeWakeEnding) -> Void)?
    /// A new entry that could be the waiting ask's but carries no wake start: counts wakes Life never matched.
    @ObservationIgnored public var traceHeyLife: (([String: String]) -> Void)?
    @ObservationIgnored private var heyLifeChange: Task<Void, Never>?

    public var scroll = ThreadScroll()
    /// Whether `ThreadView` is currently scrolled to the bottom of the conversation.
    public var isAtBottom = true
    /// Whether `ThreadView` anchors `.sizeChanges` to `.bottom` (true at the bottom or while prepending earlier
    /// history above; false when new bottom content arrives while scrolled up).
    public var keepsBottomOnGrowth = true
    /// Independent backward pagination cursor, seeded from live reads and advanced by matching-pairing history page
    /// fetches (never derived from `wire.first`).
    public private(set) var historyCursor: HistoryCursor?
    private var seededHeadCursor: HistoryCursor?
    private var contiguousHistoryIDs: Set<Int> = []
    private var historyCursorGeneration: UInt64 = 0
    public private(set) var hasAdvancedHistoryCursor = false
    public var hasEarlier: Bool { historyCursor != nil }
    public private(set) var isLoadingEarlier = false
    /// Whether a tapped thread notification still awaits reveal.
    public var hasPendingExchangeReveal: Bool { exchangeReveal != nil }
    private var exchangeReveal: ExchangeReveal?
    private var pinnedEntryID: Int?
    /// The rings a newer entry took the place of, with their reminder: a notification of one opens where its row is now.
    @ObservationIgnored private var movedRings: [Int: String] = [:]

    /// The answer just received on this phone. Restoring history never sets it.
    public private(set) var latestLandedAnswer: UUID?
    /// How many asks he sent from this phone, asking again included. A "Hey Life" one isn't here: its own cue plays.
    public private(set) var asksSent = 0
    /// How many answers to his asks began to show, each counted once: its first words, visual or block, or the whole of
    /// one that didn't stream (a "Hey Life" ask's, or one a read brought). A follow-up sharing an earlier ask's answer
    /// isn't one, nor is history.
    public private(set) var answersBegun = 0
    /// How many of his asks from this phone failed; one he stopped isn't one.
    public private(set) var asksFailed = 0
    /// Ephemeral predicted follow-up for the latest completed main-session reply.
    public private(set) var promptSuggestion: ThreadRead.PromptSuggestion?
    /// Latest main-session status from `read_life_conversation` (provider, model, effort, context, cache, compaction).
    public private(set) var mainSession: MainSessionStatus?
    /// Live compaction status streamed from an active turn (`MainSessionLine.compacting`).
    public private(set) var isLiveCompacting = false
    /// Confirmed compaction in progress on the main session.
    public var isCompacting: Bool { isLiveCompacting || mainSession?.compacting == true }
    /// The predicted follow-up offered to the composer while idle on the matching settled reply entry.
    public var offeredPromptSuggestion: String? {
        guard !isWorking,
            !pending.contains(where: { $0.phase == .sending || $0.phase == .waiting }),
            let suggestion = promptSuggestion
        else { return nil }
        guard let latest = entries.last, latest.phase == .answered, latest.entry == suggestion.entry else { return nil }
        return suggestion.text
    }
    /// The entries whose question still waits, as Life's last whole read said.
    private var openQuestions: Set<Int> = []
    /// Takes `read_life_conversation`'s open questions, from a read of the newest page.
    public func setOpenQuestions(_ entries: Set<Int>?) {
        if let entries { openQuestions = entries }
    }
    /// The key of any other tap on words Life wrote: its start says so to Life, which takes such words as what he picked,
    /// never as his ask to send or delete (`isQuestionAskKey` on the server). No entry's key.
    public static func tapKey() -> String { QuestionReply.tapKey() }
    /// The key for asking `entry`'s words again: a tap stays a tap, an answer the next reply to its questions.
    private func keyAgain(for entry: ThreadEntry) -> String {
        let key = pending.first { $0.id == entry.id }?.key ?? wire.first { $0.id == entry.entry }?.askKey
        if let answered = QuestionReply.parse(key)?.entry { return nextReplyKey(to: answered) }
        return QuestionReply.isTap(key) ? Self.tapKey() : UUID().uuidString
    }
    /// Whether `record` holds this very ask. Two phones may give one reply number other words: those are the other
    /// phone's answer. A record with no words was deleted.
    private static func isSameAsk(_ ask: ThreadEntry, _ record: ThreadWireEntry) -> Bool {
        if ask.pressId != nil || record.pressId != nil { return ask.pressId == record.pressId }
        return record.askKey == ask.key
            && (!QuestionReply.isTap(ask.key) || record.words?.isEmpty != false || record.words == ask.words)
    }

    /// The newest ask on its way.
    @ObservationIgnored private var delivery: Task<Void, Never>?
    /// Replaces the notification a tapped answer came from with where it stands. Set by the app.
    @ObservationIgnored public var sayOfTappedAnswer:
        (@MainActor (ThreadNotification.TappedAnswer, ThreadNotification.Standing) async -> Void)?
    /// Who waits, on a tapped answer, for Life to have it or for the attempt to end.
    @ObservationIgnored private var tappedWaits: [UUID: [CheckedContinuation<Void, Never>]] = [:]
    /// The tap each ask carries for as long as this launch runs: an attempt already on its way took its row before the
    /// tap, and one Life confirmed no longer keeps it.
    @ObservationIgnored private var tapsAsked: [UUID: ThreadNotification.TappedAnswer] = [:]
    /// The longest a tap waits: inside the background time iOS gives it.
    @ObservationIgnored var tappedLimit: Duration = .seconds(20)
    /// The answered or settled questions he opened again.
    private var reopenedQuestions: [Int: Set<Int>] = [:]

    /// The questions of `entry`'s answer as they stand, however much was said since. One stays open until he answers it or
    /// a later answer of Life's settles it. One closed with nothing to show for it is left out.
    public func questions(in entry: ThreadEntry) -> [AskedQuestion] {
        guard entry.phase == .answered, let number = entry.entry else { return [] }
        let asked = askedQuestions(in: entry)
        guard !asked.isEmpty else { return [] }
        let answered = answersGiven(to: number, asked: asked)
        let settled = entries.filter { ($0.entry ?? 0) > number }
            .flatMap { LifeBlock.settledQuestions(in: $0.answer ?? "") }.filter { $0.entry == number }
        // Life still holds it open, or its answer landed here and no read holds it yet.
        let mayWait = openQuestions.contains(number) || pending.contains { $0.entry == number }
        return asked.enumerated().compactMap { at, question in
            let given = answered[at]
            let state: AskedQuestion.State
            let delivery: AskedQuestion.Delivery
            if reopenedQuestions[number]?.contains(at) == true {
                (state, delivery) = (.open, .settled)
            } else if let given {
                (state, delivery) = (.answered(given.words), given.delivery)
            } else if let how = settled.last(where: { settled in
                asked.count == 1 || settled.name.map { $0.lowercased() == question.name?.lowercased() } ?? true
            }) {
                (state, delivery) = (.settled(how: how.how), .settled)
            } else if mayWait {
                (state, delivery) = (.open, .settled)
            } else {
                return nil
            }
            return AskedQuestion(
                id: at, question: question, state: state, delivery: delivery,
                picked: given?.words, isAlone: asked.count == 1)
        }
    }

    private struct QuestionReplyRecord {
        let reply: Int
        let words: String
        let delivery: AskedQuestion.Delivery
    }

    /// His answers to entry `number`'s questions that went to Life, the last to each with its delivery standing.
    private func answersGiven(
        to number: Int, asked: [LifeBlock.Question]
    ) -> [Int: (words: String, delivery: AskedQuestion.Delivery)] {
        questionReplies(to: number).reduce(into: [:]) { answers, reply in
            for (at, words) in QuestionReply.answers(in: reply.words, to: asked) {
                answers[at] = (words, reply.delivery)
            }
        }
    }

    private func askedQuestions(in entry: ThreadEntry) -> [LifeBlock.Question] {
        for case .block(.questions(let asked)) in parts(of: entry) { return asked }
        return []
    }

    private func delivery(forSharedReply shared: Int?, own: AskedQuestion.Delivery) -> AskedQuestion.Delivery {
        guard let shared, let owner = entries.first(where: { $0.entry == shared }) else { return own }
        return switch owner.phase {
        case .sending: .working(owner.id)
        case .waiting: .waiting
        case .answered: .settled
        case .failed, .stopped: .failed
        }
    }

    /// His replies to entry `number`'s questions, first to last; not one he let go of before Life got it.
    private func questionReplies(to number: Int) -> [QuestionReplyRecord] {
        let activePending = pending.filter { $0.phase != .stopped || $0.entry != nil }
        let heldIDs = Set(activePending.compactMap(\.entry))
        let wireRecords: [QuestionReplyRecord] = wire.compactMap { w in
            guard !heldIDs.contains(w.id), !retried.contains(w.id),
                !activePending.contains(where: { isTheAsk($0, w) }),
                let parsed = QuestionReply.parse(w.askKey), parsed.entry == number
            else { return nil }
            let delivery: AskedQuestion.Delivery =
                if w.error != nil {
                    .failed
                } else {
                    self.delivery(
                        forSharedReply: w.replyEntry,
                        own: w.answer == nil ? .working(stableRowID(for: w.id)) : .settled)
                }
            return QuestionReplyRecord(reply: parsed.reply, words: w.words ?? "", delivery: delivery)
        }
        let pendingRecords: [QuestionReplyRecord] = activePending.compactMap { p in
            guard let parsed = QuestionReply.parse(p.key), parsed.entry == number else { return nil }
            let own: AskedQuestion.Delivery =
                switch p.phase {
                case .sending: .working(p.id)
                case .waiting: .waiting
                case .answered: .settled
                case .failed, .stopped: .failed
                }
            let delivery =
                own == .failed ? .failed : self.delivery(forSharedReply: p.replyEntry, own: own)
            return QuestionReplyRecord(reply: parsed.reply, words: p.words, delivery: delivery)
        }
        return (wireRecords + pendingRecords).sorted { $0.reply < $1.reply }
    }

    /// His answer to question `at` of `entry`'s answer, tapped or in his own words: sent to Life immediately so Life
    /// begins working even while other questions in the same block remain open (later answers steer the active turn).
    /// False when the question no longer waits: nothing was taken.
    @discardableResult public func answerOpenQuestion(
        _ at: Int, in entry: ThreadEntry, with words: String, screen: MainSessionScreen,
        input: MainSessionRequest.Input? = nil
    ) -> Bool {
        let words = words.split(whereSeparator: \.isNewline).joined(separator: " ")
            .trimmingCharacters(in: .whitespaces)
        guard !words.isEmpty, let number = entry.entry,
            questions(in: entry).contains(where: { $0.id == at && $0.state == .open })
        else { return false }
        let asked = askedQuestions(in: entry)
        // The answer Life already holds (and that didn't fail): he only closes the question again.
        let previous = answersGiven(to: number, asked: asked)[at]
        let isGiven = previous?.words == words && previous?.delivery != .failed
        reopenedQuestions[number]?.remove(at)
        // A tap answers what the bar over the field was for.
        if replyTarget?.entry.entry == number, replyTarget?.question == at { replyTarget = nil }
        guard !isGiven else { return true }
        var screen = screen
        // These answers are not about a reminder he changes next.
        if screen.open?.hasPrefix("rem_") == true { screen.open = nil }
        screen.title = ThreadNotification.replyTitle(
            entry: number, words: entry.words, result: wordsBeforeQuestions(in: entry).map { String($0.suffix(200)) })
        ask(
            QuestionReply.words([at: words], to: asked), screen: screen,
            input: input, key: nextReplyKey(to: number))
        return true
    }

    /// He taps an answered line, or "Not right?" on a settled one: the question opens again. Life hears of it once he
    /// answers.
    public func reopenQuestion(_ at: Int, in entry: ThreadEntry) {
        if let number = entry.entry { reopenedQuestions[number, default: []].insert(at) }
    }

    /// He leaves the thread: any answered question he opened again and left closes cleanly.
    public func closeReopenedQuestions() {
        reopenedQuestions = [:]
    }

    /// The key of his next reply to entry `number`'s questions.
    private func nextReplyKey(to number: Int) -> String {
        let used = (pending.map(\.key) + wire.compactMap(\.askKey) + deletedKeys).compactMap(QuestionReply.parse)
            .filter { $0.entry == number }.map(\.reply).max()
        return QuestionReply.key(entry: number, reply: used.map { $0 + 1 } ?? 0)
    }

    private func wordsBeforeQuestions(in entry: ThreadEntry) -> String? {
        var before: String?
        for part in parts(of: entry) {
            if case .block(.questions) = part { break }
            if case .markdown(let text) = part { before = text }
        }
        return before
    }

    /// What `reply` answers, over its bubble once the chat has moved on: the one question, else the words that led in. As
    /// Life wrote it, Markdown and all.
    public func questionAnswered(by reply: ThreadEntry) -> String? {
        guard let number = reply.answersQuestionsOf, let entry = entries.first(where: { $0.entry == number }) else {
            return nil
        }
        let asked = askedQuestions(in: entry)
        let answered = QuestionReply.answers(in: reply.words, to: asked)
        if answered.count == 1, let at = answered.keys.first { return questionText(at, in: entry) }
        return wordsBeforeQuestions(in: entry)
    }

    /// Question `at`'s own words, else the last paragraph before it, which asks it, Markdown and all.
    public func questionText(_ at: Int, in entry: ThreadEntry) -> String? {
        let asked = askedQuestions(in: entry)
        if asked.indices.contains(at), let question = asked[at].question { return question }
        return wordsBeforeQuestions(in: entry)?.components(separatedBy: "\n\n").last
    }
    /// The answer his next words reply to, shown in the bar over the field until he sends or drops it.
    /// A follow-up message queued behind an active turn (long-press Send → Queue), auto-sent once Life finishes
    /// or steered immediately via Send now.
    public struct QueuedAsk: Identifiable, Equatable, Sendable, Codable {
        public let id: UUID
        public let words: String
        public let files: [ThreadFile]
        public let screen: MainSessionScreen
        public let input: MainSessionRequest.Input?
        public let askKey: String
        /// When he wrote it: Life hears that time, however long it waits.
        public let at: Date?

        public init(
            id: UUID = UUID(), words: String, files: [ThreadFile] = [], screen: MainSessionScreen,
            input: MainSessionRequest.Input? = nil, askKey: String = UUID().uuidString, at: Date? = nil
        ) {
            self.id = id
            self.words = words
            self.files = files
            self.screen = screen
            self.input = input
            self.askKey = askKey
            self.at = at
        }
    }

    public private(set) var queuedAsks: [QueuedAsk] = []

    /// True while an ask is actively running or waiting offline ahead of queued follow-ups.
    /// One he stopped that has no call out is never sent again, so nothing waits for it.
    private var hasBlockingAsk: Bool {
        entries.contains { entry in
            switch entry.phase {
            case .waiting: true
            case .sending:
                owedStops[entry.id] == nil || flying.contains(entry.id) || !pending.contains { $0.id == entry.id }
            case .answered, .failed, .stopped: false
            }
        }
    }

    /// Queues a message to send automatically once the active turn settles; sends immediately if Life is already idle.
    @discardableResult
    public func queueAsk(
        _ words: String, files: [ThreadFile] = [], screen: MainSessionScreen,
        input: MainSessionRequest.Input? = nil
    ) -> UUID? {
        restoreIfNeeded()
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !files.isEmpty else { return nil }
        if !hasBlockingAsk {
            return ask(words, files: files, screen: screen, input: input)
        }
        let item = QueuedAsk(words: trimmed, files: files, screen: screen, input: input, at: now())
        queuedAsks.append(item)
        save()
        return item.id
    }

    public func cancelQueuedAsk(_ id: UUID) {
        restoreIfNeeded()
        let before = queuedAsks.count
        queuedAsks.removeAll { $0.id == id }
        if queuedAsks.count != before { save() }
    }

    public func takeQueuedAskForEdit(_ id: UUID) -> QueuedAsk? {
        restoreIfNeeded()
        guard let index = queuedAsks.firstIndex(where: { $0.id == id }) else { return nil }
        let item = queuedAsks.remove(at: index)
        save()
        return item
    }

    public func sendQueuedAskNow(_ id: UUID) {
        restoreIfNeeded()
        guard let index = queuedAsks.firstIndex(where: { $0.id == id }) else { return }
        let item = queuedAsks.remove(at: index)
        send(item)
    }

    public func drainNextQueuedAskIfIdle() {
        restoreIfNeeded()
        guard !hasBlockingAsk, let next = queuedAsks.first else { return }
        queuedAsks.removeFirst()
        send(next)
    }

    private func send(_ item: QueuedAsk) {
        let id = ask(
            item.words, files: item.files, screen: item.screen, input: item.input, at: item.at, key: item.askKey)
        if id == nil { save() }
    }

    public var replyTarget: ReplyTarget? { didSet { if replyTarget != nil { changedReminder = nil } } }
    /// The reminder his next words are about.
    public var changedReminder: ChangedReminder? { didSet { if changedReminder != nil { replyTarget = nil } } }
    public struct ChangedReminder: Equatable, Sendable {
        /// What the field asks: what to change in it, or when it comes back (Later's own time).
        public enum Question: Sendable { case change, when }
        public let reminder: ThreadWireEntry.Reminder
        public let asks: Question
        public init(_ reminder: ThreadWireEntry.Reminder, asks: Question) {
            (self.reminder, self.asks) = (reminder, asks)
        }
    }
    public struct ReplyTarget: Equatable, Sendable {
        public let entry: ThreadEntry
        /// The answer's words as the bar shows them, read once.
        public let quote: String
        /// The question of that answer his words answer ("Something else").
        public let question: Int?
        public init(entry: ThreadEntry, quote: String, question: Int? = nil) {
            (self.entry, self.quote, self.question) = (entry, quote, question)
        }
    }
    /// `screen` naming the answer he replies to, as a notification's Reply does, or the reminder he changes.
    public func replying(on screen: MainSessionScreen) -> MainSessionScreen {
        if let changedReminder {
            let reminder = changedReminder.reminder
            var screen = screen
            screen.open = reminder.id
            // The screen's title holds 500 UTF-16 units.
            let title = String(decoding: reminder.title.utf16.prefix(400), as: UTF16.self)
            screen.title = changedReminder.asks == .when ? "Later for “\(title)”, until when" : title
            return screen
        }
        guard let target = replyTarget, let entry = target.entry.entry else { return screen }
        var screen = screen
        screen.title = ThreadNotification.replyTitle(entry: entry, words: target.entry.words, result: target.quote)
        return screen
    }
    /// Stream state per local row.
    public private(set) var live: [UUID: LiveAnswer] = [:]
    /// Every completed local ask, including one recovered by key. Unrelated history never triggers this.
    @ObservationIgnored public var completedReply: () -> Void = {}
    /// One ask ended, with what the phone saw of it (`AskTrace.fields`): the app's `life.ask` event. Once for each ask's key.
    @ObservationIgnored public var traceAsk: ([String: String]) -> Void = { _ in }
    /// The asks under way, by key: Ask again keeps the row and takes a new key.
    @ObservationIgnored private var traces: [String: AskTrace] = [:]

    /// The app is active with a network path. Foreground and network changes resume paused asks.
    public var canReconnect: Bool = true
    /// Read the conversation through the store before opening another stream.
    @ObservationIgnored public var refreshConversation: (@MainActor () async -> Void)?
    /// Keeps his Done and Later until Life has them, on a phone that rings reminders itself.
    @ObservationIgnored public var reminderRinger: ReminderRinger?
    /// His tap moved a reminder.
    @ObservationIgnored public var remindersMoved: (@MainActor () -> Void)?
    /// While temporary reveal is active, thread history stays in memory only and never writes to disk.
    @ObservationIgnored public var suppressesDiskCache: () -> Bool = { false }

    private let api: any LifeAPI
    private let cache: ReadCache?
    private let generation: PairingGeneration
    private let now: @Sendable () -> Date
    /// Bumped on `startOver()` alongside `generation` so standalone thread resets fence in-flight replies too.
    private var epoch = 0
    private var currentPairing: (Int, Int) { (generation.current, epoch) }
    /// Wakes, or the rest of them, cancelled locally while offline/unreachable (`-> original cancel time`), retried on
    /// reconnect with the original cancellation timestamp so retries never widen the cancelled span.
    private var pendingWakeCancels: [HeyLifeCancel: Date] = [:]
    /// Stops with a call under way, and the one task that tries again those that did not get through.
    private var stopsFlying: Set<UUID> = []
    @ObservationIgnored private var stopRetry: Task<Void, Never>?
    /// Entries with a call under way: one call each, so a repeat never sends the same ask twice.
    private var flying: Set<UUID> = []
    /// Spoken answers' entries already counted in `answersBegun`.
    @ObservationIgnored private var countedSpokenAnswers: Set<Int> = []
    /// Pairing running `sendWaiting`, so overlapping foreground and reconnect flushes stay strictly in order.
    private var sendingWaitingPairing: (Int, Int)?
    private var pending: [ThreadEntry] {
        didSet {
            invalidateTimeline()
            tellAsked()
        }
    }
    @ObservationIgnored public var onPressReset: (() -> Void)?
    /// Nothing came of this press within the limit.
    @ObservationIgnored public var onPressUnanswered: ((String) -> Void)?
    @ObservationIgnored public var onPressHistory: (([ThreadWireEntry]) -> Void)? {
        didSet { onPressHistory?(wire) }
    }
    public func reconcilePresses() { onPressHistory?(wire) }

    /// The newest "Hey Life" ask that wants a live conversation now, whichever device heard it: the phone in his hand
    /// takes it over from the pendant.
    public var spokenLiveVoiceAsk: Int? {
        wire.suffix(4).last { $0.wakeStart != nil && $0.asksForLiveVoice(at: now()) }?.id
    }

    /// Retained history, reconciled by entry id.
    private var wire: [ThreadWireEntry] {
        didSet {
            // History replacement, deletion and pairing reset release cached answers. A pending
            // send leaves history alone, and parts(of:) also checks the exact answer before reuse.
            answerParts.removeAll()
            historyFileIDs = nil
            invalidateTimeline()
            traceUnmatchedSpokenEntries(new: wire, old: oldValue)
            if let entry = spokenLiveVoiceAsk { onSpokenLiveVoiceAsk?(entry) }
            heyLife.received(wire)
            onPressHistory?(wire)
            tellAsked()
        }
    }
    /// His reactions given since the last read, by entry: shown until Life's record says them.
    private var reacted: [Int: String] = [:] { didSet { invalidateTimeline() } }
    /// Failed entries of Life's record asked again as new asks: the old one is no longer shown.
    private var retried: Set<Int> = [] { didSet { invalidateTimeline() } }
    /// Stable local row IDs preserve scroll and edits when the server adopts an answer.
    private var rowIDs: [Int: UUID] { didSet { invalidateTimeline() } }
    private var rowInputs: [Int: MainSessionRequest.Input] = [:]
    /// What changed on his phone since his last ask answered: one per key, the latest, sent with his next words.
    private var changes: [PhoneChange]
    /// The last state seen of each permission: a change is noted only when it differs; never shown.
    private var known: [PhoneChange.Key: PhoneChange.Value]
    /// Last raw conversation and request time, so offline launches retain the original asks.
    public private(set) var keptRead: (text: String, at: Date)?
    @ObservationIgnored private var restored = false
    /// The latest save on its way to disk; each waits for the one before.
    @ObservationIgnored private var writing: Task<Void, Never>?

    @preconcurrency
    public init(
        api: any LifeAPI, cache: ReadCache? = nil, generation: PairingGeneration = PairingGeneration(),
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        (self.api, self.cache, self.generation, self.now) = (api, cache, generation, now)
        (pending, wire, changes, known, rowIDs, rowInputs) = ([], [], [], [:], [:], [:])
        restoreIfNeeded()
    }

    /// A file still locked stays authoritative until unlock; one that no longer decodes counts as none.
    public func restoreIfNeeded() {
        guard !restored, let cache else { return }
        guard var saved: Kept = cache.loadJSON(Self.key, restored: &restored) else { return }
        // Keep changes made during a locked launch. Interrupted sends that never left go back to waiting;
        // ones that may have reached Life stay sending so they cannot be withdrawn as waiting and rejoin with the same key.
        for idx in saved.pending.indices {
            let wasStopping = saved.pending[idx].isStopping
            saved.pending[idx].isStopping = nil
            guard saved.pending[idx].phase == .sending else { continue }
            if wasStopping == true {
                saved.pending[idx].phase = .stopped
            } else if let stop = saved.owedStops?[saved.pending[idx].id] {
                if stop.isConfirmed { saved.pending[idx].phase = .stopped }
            } else if saved.pending[idx].mayHaveGone != true {
                saved.pending[idx].phase = .waiting
            }
        }
        notificationStops.formUnion(saved.notificationStops ?? [])
        owedStops.merge(saved.owedStops ?? [:]) { current, _ in current }
        pending = saved.pending + pending
        if wire.isEmpty { wire = saved.wire }
        changes = (saved.changes ?? []).filter { prior in !changes.contains { $0.key == prior.key } } + changes
        known.merge(saved.known ?? [:]) { current, _ in current }
        rowIDs.merge(saved.rowIDs ?? [:]) { current, _ in current }
        rowInputs.merge(saved.rowInputs ?? [:]) { current, _ in current }
        if keptRead == nil, let read = saved.read, let at = saved.readAt { keptRead = (read, at) }
        deletedIDs.formUnion(saved.deletedIDs ?? [])
        deletedKeys.formUnion(saved.deletedKeys ?? [])
        for item in saved.pendingWakeCancels ?? [] where pendingWakeCancels[item.cancel] == nil {
            pendingWakeCancels[item.cancel] = item.at
        }
        if readThrough == nil { readThrough = saved.readThrough }
        if let savedQueued = saved.queuedAsks, !savedQueued.isEmpty {
            let existing = Set(queuedAsks.map(\.id))
            queuedAsks = savedQueued.filter { !existing.contains($0.id) } + queuedAsks
        }
        restored = true
        clearEndedStops()
        forgetDeleted()
    }

    /// Whether everything Life said since he last read is here: after days away the newest page alone leaves a gap
    /// above it, which `loadEarlier` fills. Pages end by when he asked, and he reads by when Life answered: a day more
    /// covers an ask still being answered when he last read.
    public var holdsAllUnread: Bool {
        guard let readThrough, let before = historyCursor?.before else { return true }
        return Date(wire: before).map { $0 <= readThrough - 86_400 } ?? false
    }

    /// He has read Life's words up to `at`: never past words this phone has not even loaded.
    public func hasRead(through at: Date) {
        guard at > readThrough ?? .distantPast, holdsAllUnread else { return }
        readThrough = at
        save()
    }

    /// Forget the previous pairing.
    public func startOver() {
        if let reminderRinger { Task { await reminderRinger.forget() } }
        restored = true
        epoch += 1
        deletedIDs.removeAll()
        deletedKeys.removeAll()
        pendingWakeCancels.removeAll()
        queuedAsks.removeAll()
        onPressReset?()
        notificationStops.removeAll()
        owedStops.removeAll()
        stopsFlying.removeAll()
        stopRetry?.cancel()
        stopRetry = nil
        awaitedWake = nil
        heyLifeScreen = nil
        (askedKey, toldAsked) = (nil, nil)
        onAskedChange?(nil)
        heyLife.startOver()
        for key in traces.keys { endTrace(key, .reset) }
        (
            pending, wire, reacted, live, retried, changes, known, rowIDs, rowInputs, exchangeReveal,
            pinnedEntryID,
            latestLandedAnswer, promptSuggestion, mainSession, isLiveCompacting, keptRead
        ) = ([], [], [:], [:], [], [], [:], [:], [:], nil, nil, nil, nil, nil, false, nil)
        (
            historyCursor, seededHeadCursor, contiguousHistoryIDs, hasAdvancedHistoryCursor, isLoadingEarlier,
            isAtBottom,
            keepsBottomOnGrowth
        ) = (nil, nil, [], false, false, true, true)
        historyCursorGeneration &+= 1
        (openQuestions, reopenedQuestions) = ([], [:])
        scroll = ThreadScroll()
        (readThrough, unreadAbove, unreadBelow) = (nil, nil, nil)
        (replyTarget, changedReminder) = (nil, nil)
        cache?.clear()
    }

    /// Clears server-read thread history from memory and `lifelog/life-thread` disk while keeping durable unsent asks
    /// and local phone changes; bumps cursor generation and clears the cache fence so in-flight loads/writes cannot recache.
    public func clearRevealedHistory() {
        restored = true
        historyCursorGeneration &+= 1
        writing?.cancel()
        writing = nil
        movedRings.removeAll()
        (wire, exchangeReveal, pinnedEntryID, promptSuggestion, mainSession, keptRead) = (
            [], nil, nil, nil, nil, nil
        )
        (historyCursor, seededHeadCursor, contiguousHistoryIDs, hasAdvancedHistoryCursor, isLoadingEarlier) = (
            nil, nil, [], false, false
        )
        openQuestions = []
        cache?.clear()
    }

    /// Seeds the backward cursor from cached data on launch only when no cursor is held yet, without locking out the
    /// first live read (so returning after a multi-day gap never leaves intervening days unreachable).
    public func seedCachedHistoryCursor(from read: ThreadRead) {
        guard historyCursor == nil, !hasAdvancedHistoryCursor else { return }
        historyCursor = HistoryCursor.of(read)
    }

    /// Updates the backward cursor from a fresh live latest-page read: always seeds before any scroll-back, and
    /// preserves an already-advanced cursor only when the fresh read still overlaps previously loaded contiguous
    /// history (ignoring isolated notification exchanges) or matches the same empty head window.
    public func seedHistoryCursor(from read: ThreadRead) {
        let incoming = HistoryCursor.of(read)
        let incomingIDs = read.entries.map(\.id)
        let hasContinuity: Bool =
            if read.entries.isEmpty || contiguousHistoryIDs.isEmpty {
                seededHeadCursor == incoming
            } else {
                incomingIDs.contains { contiguousHistoryIDs.contains($0) }
            }
        if !hasAdvancedHistoryCursor || !hasContinuity {
            let cursorChanged = historyCursor != incoming
            historyCursor = incoming
            seededHeadCursor = incoming
            contiguousHistoryIDs = Set(incomingIDs)
            hasAdvancedHistoryCursor = false
            if cursorChanged { historyCursorGeneration &+= 1 }
        } else {
            contiguousHistoryIDs.formUnion(incomingIDs)
        }
    }

    /// Loads older conversation pages backward using the independent `historyCursor`, omitting `ifNot` and skipping
    /// empty 3-day windows (up to `maxEmptyPages` per pull so a multi-day quiet gap still delivers older turns, while
    /// preserving `historyCursor` if more history remains beyond that bound). Discards stale responses if the cursor
    /// was reseeded or reset while the request was in flight.
    public func loadEarlier(maxEmptyPages: Int = 10) async {
        guard !isLoadingEarlier, historyCursor != nil else { return }
        let pairing = currentPairing
        isLoadingEarlier = true
        defer { if currentPairing == pairing { isLoadingEarlier = false } }
        var emptyPages = 0
        while let cursor = historyCursor, emptyPages < maxEmptyPages {
            let generation = historyCursorGeneration
            let response: VersionedReadResponse<ThreadRead>
            do {
                response = try await api.readLifeConversation(
                    before: cursor.before, beforeId: cursor.beforeId, ifNot: nil)
            } catch {
                return
            }
            guard currentPairing == pairing, historyCursorGeneration == generation, historyCursor == cursor else {
                return
            }
            guard case .value(let page, _) = response else { return }
            let added = adoptEarlier(page.entries)
            historyCursor = HistoryCursor.of(page)
            hasAdvancedHistoryCursor = true
            if added > 0 { return }
            emptyPages += 1
        }
    }

    /// Adopts older paginated entries while keeping `.bottom` anchored on size changes so prepending above never moves
    /// the visible viewport. Returns the count of newly added entries.
    private func adoptEarlier(_ page: [ThreadWireEntry]) -> Int {
        restoreIfNeeded()
        let read = page.filter { !deletedIDs.contains($0.id) }
        contiguousHistoryIDs.formUnion(read.map(\.id))
        let existingIDs = Set(wire.map(\.id))
        let newCount = read.filter { !existingIDs.contains($0.id) }.count
        guard !read.isEmpty else { return 0 }
        let numbers = Set(read.map(\.id))
        var receipts: [String: MemoryReceipt] = [:]
        for item in wire { if let key = item.askKey, let receipt = item.memoryReceipt { receipts[key] = receipt } }
        let refreshed: [ThreadWireEntry] = read.map { record in
            var item = record
            item.memoryReceipt = record.memoryReceipt ?? item.askKey.flatMap { receipts[$0] }
            return item
        }
        wire = newestRings(wire.filter { !numbers.contains($0.id) } + refreshed).sorted { $0.at < $1.at }
        return newCount
    }

    private(set) var threadRevision: UInt64 = 0
    @ObservationIgnored private var entriesCache: [ThreadEntry]?
    @ObservationIgnored var timelineCache: (Calendar, Set<UUID>, [RequestThreadItem], ThreadTimeline)?
    @ObservationIgnored private var timelineCacheDismissed: Set<String> = []
    @ObservationIgnored private var timelineCacheReplaced: Set<String> = []
    @ObservationIgnored private var lateCache: [ThreadEntry]?
    @ObservationIgnored private var answerParts: [UUID: (String, [AnswerPart])] = [:]
    @ObservationIgnored private var historyFileIDs: Set<String>?
    @ObservationIgnored private var shownFilesCache: Set<String>?

    private func invalidateTimeline() {
        threadRevision &+= 1
        (entriesCache, timelineCache, lateCache) = (nil, nil, nil)
        (timelineCacheDismissed, timelineCacheReplaced) = ([], [])
        shownFilesCache = nil
    }

    public func timeline(
        calendar: Calendar, hiding hiddenIDs: Set<UUID> = [], requests: [RequestThreadItem] = [],
        dismissedIndependent: Set<String> = [], replacedHere: Set<String> = []
    ) -> ThreadTimeline {
        _ = threadRevision
        if let (heldCalendar, heldHiddenIDs, heldRequests, timeline) = timelineCache,
            heldCalendar == calendar, heldHiddenIDs == hiddenIDs, heldRequests == requests,
            timelineCacheDismissed == dismissedIndependent, timelineCacheReplaced == replacedHere
        {
            return timeline
        }
        let visibleEntries = hiddenIDs.isEmpty ? entries : entries.filter { !hiddenIDs.contains($0.id) }
        let timeline = ThreadTimeline(
            entries: visibleEntries, lateReplies: lateReplies, calendar: calendar,
            requests: requests, pendingSpokenWakeID: heyLifeBubble?.id,
            dismissedIndependent: dismissedIndependent, replacedHere: replacedHere)
        timelineCache = (calendar, hiddenIDs, requests, timeline)
        (timelineCacheDismissed, timelineCacheReplaced) = (dismissedIndependent, replacedHere)
        return timeline
    }

    public func parts(of entry: ThreadEntry) -> [AnswerPart] {
        guard let answer = entry.answer else { return [] }
        if let (text, parts) = answerParts[entry.id], text == answer { return parts }
        let parts = AnswerPart.parts(of: answer)
        answerParts[entry.id] = (answer, parts)
        return parts
    }

    /// Oldest first, then local pending asks. Late agent replies live separately.
    public var entries: [ThreadEntry] {
        _ = threadRevision
        if let cached = entriesCache { return cached }
        let held = Set(pending.compactMap(\.entry))
        let at = now()
        let record = wire.filter { w in
            w.follows == nil && w.reminder?.isOver(at: at) != true && !held.contains(w.id) && !retried.contains(w.id)
                && !pending.contains { isTheAsk($0, w) }
        }
        let timelineEntries = (record.map(entry(of:)) + pending).enumerated()
            .sorted { ($0.element.at, $0.offset) < ($1.element.at, $1.offset) }.map(\.element)
        entriesCache = timelineEntries
        return timelineEntries
    }

    /// When time alone changes what the thread says: an unanswered ring stops mattering, or a new day makes "Tomorrow"
    /// today. It is drawn again then (`drawAgain`), with no read.
    public func nextRedraw(calendar: Calendar) -> Date? {
        _ = threadRevision
        let at = now()
        let ends = wire.lazy.flatMap { [$0.reminder].compactMap(\.self) + ($0.reminders ?? []) }
            .compactMap { $0.state == .waiting ? $0.until : nil }
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: at))
        return (Array(ends) + [tomorrow].compactMap(\.self)).filter { $0 > at }.min()
    }

    public func drawAgain() { invalidateTimeline() }

    /// The turn `id` of the thread as drawn: his ask, or an agent's late reply.
    public func entry(id: UUID) -> ThreadEntry? {
        entries.first { $0.id == id } ?? lateReplies.first { $0.id == id }
    }

    /// The same by Life's number.
    public func entry(number: Int) -> ThreadEntry? {
        entries.first { $0.entry == number } ?? lateReplies.first { $0.entry == number }
    }

    /// Agents' late replies, oldest first, whether or not the ask each answers is loaded; one to an ask he deleted goes
    /// with it.
    public var lateReplies: [ThreadEntry] {
        _ = threadRevision
        if let lateCache { return lateCache }
        let replies = wire.filter { $0.follows.map { !deletedIDs.contains($0) } ?? false }.map(entry(of:))
        lateCache = replies
        return replies
    }

    private func forgetDeleted() {
        guard !deletedIDs.isEmpty else { return }
        var files = wire.filter { deletedIDs.contains($0.id) }.flatMap { Self.files($0.files, answer: $0.answer) }
        wire.removeAll { deletedIDs.contains($0.id) }
        for item in pending where deletedKeys.contains(item.key) || item.entry.map(deletedIDs.contains) == true {
            files += Self.files(item.files, answer: item.answer, live: live[item.id]?.parts ?? [])
            live[item.id] = nil
            owedStops[item.id] = nil
            traces[item.key] = nil
        }
        pending.removeAll { deletedKeys.contains($0.key) || $0.entry.map(deletedIDs.contains) == true }
        for file in files where !holdsFile(file) { evictFile(file) }
    }

    public func holdsFile(_ file: ThreadFile) -> Bool {
        func matches(_ f: ThreadFile) -> Bool { f.id == file.id && f.name == file.name }
        return wire.contains { Self.files($0.files, answer: $0.answer).contains(where: matches) }
            || pending.contains {
                Self.files($0.files, answer: $0.answer, live: live[$0.id]?.parts ?? []).contains(where: matches)
            }
    }

    /// The ids of every file and made picture the thread shows, late replies' too: the phone keeps their copies. A
    /// picture still streaming is left out, so reading this never follows each word of an answer.
    public var shownFileIDs: Set<String> {
        _ = threadRevision
        if let cached = shownFilesCache { return cached }
        // A send changes pending only. Avoid parsing every picture block in the loaded
        // conversation again while the new bubble is appearing.
        let history = historyFileIDs ?? Set(wire.flatMap { Self.files($0.files, answer: $0.answer) }.map(\.id))
        historyFileIDs = history
        let ids = history.union(pending.flatMap { Self.files($0.files, answer: $0.answer) }.map(\.id))
        shownFilesCache = ids
        return ids
    }

    /// An entry's files: his own, and the files and pictures its answer's blocks show, those still streaming too.
    private static func files(_ his: [ThreadFile]?, answer: String?, live: [LivePart] = []) -> [ThreadFile] {
        var blocks: [LifeBlock] = []
        for case .block(let block) in live { blocks.append(block) }
        // Most answers show none: only one that names a kept file is read into its parts.
        if let answer, answer.contains("file_") {
            for case .block(let block) in AnswerPart.parts(of: answer) { blocks.append(block) }
        }
        return (his ?? [])
            + blocks.flatMap { block in
                switch block {
                case .files(let files): files
                case .pictures(let refs): refs.compactMap(ThreadFile.madePicture)
                default: [ThreadFile]()
                }
            }
    }

    /// Absence from a page never proves deletion. Keys also cover sends whose first response was lost.
    public func adopt(_ page: [ThreadWireEntry]) {
        restoreIfNeeded()
        let read = page.filter { !deletedIDs.contains($0.id) }
        // A read can tell first that Life has a tapped answer.
        for at in pending.indices where !flying.contains(pending[at].id) {
            guard let tap = pending[at].tapped,
                read.contains(where: { Self.isSameAsk(pending[at], $0) && $0.error == nil })
            else {
                continue
            }
            pending[at].tapped = nil
            Task { await sayOfTappedAnswer?(tap, .received) }
        }
        // A refresh replaces the answer. Life's stored receipt wins; else carry this phone's across the same ask.
        var receipts: [String: MemoryReceipt] = [:]
        for item in wire { if let key = item.askKey, let receipt = item.memoryReceipt { receipts[key] = receipt } }
        for item in pending where item.phase == .answered || item.phase == .failed || item.phase == .stopped {
            if let receipt = item.memoryReceipt { receipts[item.key] = receipt }
        }
        // A read asked before Life answered can land after the answer came another way (a notification's kept
        // exchange): an entry settled here stays settled until a read says so too.
        let current = Dictionary(uniqueKeysWithValues: wire.map { ($0.id, $0) })
        let refreshed: [ThreadWireEntry] = read.map { record in
            if let settled = current[record.id], Self.isSettled(settled), !Self.isSettled(record) { return settled }
            var item: ThreadWireEntry = record
            if let held = current[record.id] { Self.keepNewerReminders(of: held, in: &item) }
            item.memoryReceipt = record.memoryReceipt ?? item.askKey.flatMap { receipts[$0] }
            return item
        }
        let existingIDs = Set(wire.map(\.id))
        let pendingKeys = Set(pending.map(\.key))
        let numbers = Set(read.map(\.id))
        let previousNewest = wire.last?.at ?? .distantPast
        let newSpokenEntry: ThreadWireEntry? =
            existingIDs.isEmpty
            ? nil
            : refreshed.filter {
                !existingIDs.contains($0.id)
                    && $0.at >= previousNewest
                    && $0.follows == nil
                    && ($0.spoken != nil || $0.wakeStart != nil)
                    && !($0.words ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    && $0.askKey.map { !pendingKeys.contains($0) } ?? true
            }.max { $0.at < $1.at }
        wire = newestRings(wire.filter { !numbers.contains($0.id) } + refreshed)
            .sorted { $0.at < $1.at }
        if let spoken = newSpokenEntry {
            scroll.go(.sent(stableRowID(for: spoken.id)))
        } else if let last = wire.last, !existingIDs.contains(last.id), (last.words ?? "").isEmpty,
            last.follows == nil, movesAtFirstMessage == scroll.moves, isAtBottom, !isWorking, !hasPendingExchangeReveal
        {
            // With the entry itself, so the thread moves once.
            scroll.go(.firstMessage)
        }
        // A completed record can win the race with a disconnected stream. Never settle by words or time.
        for ask in pending where !flying.contains(ask.id) && (ask.phase == .sending || ask.phase == .waiting) {
            guard let record = read.first(where: { Self.isSameAsk(ask, $0) && ($0.answer != nil || $0.error != nil) })
            else { continue }
            rowIDs[record.id] = ask.id
            if let input = ask.input { rowInputs[record.id] = input }
            let hadBegun = live[ask.id]?.hasBegun == true
            live[ask.id] = nil
            // Tried by this launch: what ends it here is news to him, not history.
            if traces[ask.key] != nil {
                if record.error != nil && record.error != Self.serverStoppedMessage {
                    asksFailed += 1
                } else if !hadBegun, record.replyEntry == nil, record.answer?.isEmpty == false {
                    answersBegun += 1
                }
            }
            // Life answered an ask of an earlier launch before this one tried it.
            if traces[ask.key] == nil { traces[ask.key] = AskTrace(began: now(), isRestored: true) }
            if record.error == Self.serverStoppedMessage {
                endTrace(ask.key, .stopped)
            } else if record.error != nil {
                endTrace(ask.key, .failed, reason: .adopted)
            } else {
                endTrace(ask.key, record.replyEntry == nil ? .replied : .steered)
            }
            // A tapped answer that failed stops saying it is on its way, or that Life has it.
            if record.error != nil, let tap = tapsAsked.removeValue(forKey: ask.id) ?? ask.tapped {
                Task { await sayOfTappedAnswer?(tap, .failed) }
            }
            pending.removeAll { $0.id == ask.id }
            if record.answer != nil, record.replyEntry == nil {
                latestLandedAnswer = ask.id
                completedReply()
            }
        }
        // Failed or stopped turns stay local, unless Life actually has a settled record for a lost Stop or cut ask.
        var adoptedIDs: [UUID] = []
        for index in pending.indices where pending[index].phase == .failed || pending[index].phase == .stopped {
            let entryNumber = pending[index].entry
            let (askKey, ask) = (pending[index].key, pending[index])
            guard
                let record = refreshed.first(where: { record in
                    record.follows == nil
                        && ((entryNumber != nil && record.id == entryNumber
                            && (record.askKey == nil || record.askKey == askKey))
                            || (!askKey.isEmpty && Self.isSameAsk(ask, record)))
                })
            else { continue }
            if Self.isSettled(record),
                (ask.phase == .failed && ask.mayHaveGone == true)
                    || (ask.phase == .stopped && record.error == nil)
            {
                rowIDs[record.id] = ask.id
                if let input = ask.input { rowInputs[record.id] = input }
                adoptedIDs.append(ask.id)
                continue
            }
            // The same failed ask can become resumable after a reset, or blocked again.
            // Keep its local identity and never turn it into a fresh send.
            if pending[index].phase == .failed, let error = record.error,
                record.isBlocked == true || record.canContinue == true || record.failureAction != nil
                    || record.isVoiceUnverified == true
            {
                pending[index].entry = record.id
                pending[index].why = error
                pending[index].code =
                    record.isBlocked == true ? .blocked : record.canContinue == true ? .interrupted : nil
                pending[index].failureAction = record.failureAction
                pending[index].isVoiceUnverified = record.isVoiceUnverified
            }
            pending[index].handed = record.handed
            if let receipt = record.memoryReceipt { pending[index].memoryReceipt = receipt }
        }
        if !adoptedIDs.isEmpty {
            let adoptedSet = Set(adoptedIDs)
            pending.removeAll { adoptedSet.contains($0.id) }
        }
        for e in pending where e.phase == .answered {
            if let number = e.entry, numbers.contains(number) {
                rowIDs[number] = e.id
                if let input = e.input { rowInputs[number] = input }
            }
        }
        // A read asked before Life answered can land after its answer: this phone's copy goes only once a read has it too.
        let settled = Set(refreshed.filter(Self.isSettled).map(\.id))
        pending.removeAll { $0.phase == .answered && $0.entry.map(settled.contains) == true }
        for (number, emoji) in reacted
        where read.first(where: { $0.id == number }).flatMap(Self.ownerReaction) == emoji { reacted[number] = nil }
        clearEndedStops()
        save()
        drainNextQueuedAskIfIdle()
    }

    /// Updates the ephemeral prompt suggestion from a first-page `read_life_conversation` read.
    public func setPromptSuggestion(_ suggestion: ThreadRead.PromptSuggestion?) {
        promptSuggestion = suggestion
    }

    /// Updates the main-session status from a first-page `read_life_conversation` read.
    public func setMainSession(_ status: MainSessionStatus?) {
        mainSession = status
        if status?.compacting == false && !isWorking { isLiveCompacting = false }
    }

    /// Keeps `read_life_conversation`'s text as Life sent it, asked at `at`.
    public func keep(read text: String, at: Date, deleted: [ThreadRead.Deleted] = []) {
        deletedIDs.formUnion(deleted.map(\.id))
        deletedKeys.formUnion(deleted.compactMap(\.askKey))
        forgetDeleted()
        keptRead = (text, at)
        save()
    }

    private func stableRowID(for number: Int) -> UUID {
        let tail = String(format: "%012d", number)
        return rowIDs[number] ?? UUID(uuidString: "00000000-0000-0000-0000-\(tail)") ?? UUID()
    }

    private func entry(of w: ThreadWireEntry) -> ThreadEntry {
        let phase: ThreadEntry.Phase =
            if w.error == Self.serverStoppedMessage {
                .stopped
            } else if w.error != nil {
                .failed
            } else if w.answer == nil {
                .sending
            } else {
                .answered
            }
        return ThreadEntry(
            id: stableRowID(for: w.id), at: w.at,
            timeZone: w.timeZone, words: w.words ?? "", spoken: w.spoken, pressId: w.pressId,
            isPendantPaused: w.isPendantPaused, files: w.files, key: "",
            phase: phase,
            entry: w.id, replyEntry: w.replyEntry, answer: w.answer, answeredAt: w.answeredAt,
            memoryReceipt: w.memoryReceipt, refs: w.refs,
            lifeReaction: w.reactions.last { $0.by == "life" }?.with,
            ownerReaction: reacted[w.id] ?? Self.ownerReaction(w), input: rowInputs[w.id], why: w.error,
            code: w.canContinue == true ? .interrupted : w.isBlocked == true ? .blocked : nil,
            failureAction: w.failureAction, isVoiceUnverified: w.isVoiceUnverified,
            wakeStart: w.wakeStart, follows: w.follows, handed: w.handed,
            reactions: w.reactions, progress: w.progress, reminder: w.reminder,
            reminders: w.reminders?.compactMap { $0.row(at: now()) },
            about: w.about, peerDirect: w.peerDirect,
            voiceExchange: w.voiceExchange,
            hostUpdate: w.hostUpdate,
            answersQuestionsOf: QuestionReply.parse(w.askKey)?.entry)
    }

    /// A reminder is drawn once, on the newest entry that names it: a ring's whole entry goes when a newer one does, and an
    /// answer only its row. Life deletes the ring a new one replaces, and a page never says so.
    private func newestRings(_ entries: [ThreadWireEntry]) -> [ThreadWireEntry] {
        let newest = entries.reduce(into: [String: Int]()) { newest, entry in
            for id in [entry.reminder?.id].compactMap(\.self) + (entry.reminders ?? []).map(\.id) {
                newest[id] = max(newest[id] ?? 0, entry.id)
            }
        }
        return entries.compactMap { entry in
            if let id = entry.reminder?.id, newest[id] != entry.id {
                movedRings[entry.id] = id
                return nil
            }
            guard let reminders = entry.reminders else { return entry }
            var entry = entry
            entry.reminders = reminders.filter { newest[$0.id] == entry.id }
            return entry
        }
    }

    /// A reminder read again: his tap stands until Life's own record has moved past it, since a read begun before it can
    /// land after.
    private static func newer(
        _ read: ThreadWireEntry.Reminder, than held: ThreadWireEntry.Reminder?
    ) -> ThreadWireEntry.Reminder {
        guard let held else { return read }
        let isStale =
            read.revision < held.revision
            || (read.revision == held.revision
                && (read.ring, read.answeredAt ?? .distantPast) < (held.ring, held.answeredAt ?? .distantPast))
        return isStale ? held : read
    }
    private static func keepNewerReminders(of held: ThreadWireEntry, in entry: inout ThreadWireEntry) {
        entry.reminder = entry.reminder.map { newer($0, than: held.reminder) }
        entry.reminders = entry.reminders?.map { read in newer(read, than: held.reminders?.first { $0.id == read.id }) }
    }

    private static func isSettled(_ w: ThreadWireEntry) -> Bool {
        w.answeredAt != nil || w.answer != nil || w.error != nil
    }

    private static func ownerReaction(_ w: ThreadWireEntry) -> String? { w.reactions.last { $0.by == "owner" }?.with }

    private func isTheAsk(_ e: ThreadEntry, _ w: ThreadWireEntry) -> Bool {
        if w.askKey != nil || w.pressId != nil || e.pressId != nil {
            return e.entry == nil && Self.isSameAsk(e, w)
        }
        if e.wakeStart != nil { return false }
        return e.entry == nil && (w.words ?? "") == e.words && (w.files ?? []).map(\.id) == (e.files ?? []).map(\.id)
            && abs(w.at.timeIntervalSince(e.at)) < 60
    }

    /// Whether an ask is active or reconnecting.
    public var isWorking: Bool { entries.contains { $0.phase == .sending } }

    private func isStoppableWireEntry(_ w: ThreadWireEntry) -> Bool {
        w.answer == nil && w.error == nil && w.answeredAt == nil
            && !(w.askKey ?? "").isEmpty
            && !pending.contains {
                ($0.phase != .sending || isStopping($0.id)) && ($0.entry == w.id || isTheAsk($0, w))
            }
    }

    /// Exact stoppable `askKey` for a specific row, or nil if that row is already settled or has no server key.
    private func stoppableKey(for id: UUID) -> String? {
        if let row = pending.first(where: { $0.id == id }) {
            return row.pressId == nil && row.phase == .sending && !row.key.isEmpty ? row.key : nil
        }
        return wire.first(where: { stableRowID(for: $0.id) == id && isStoppableWireEntry($0) })?.askKey
    }

    /// Forgets the Stop of each row that ended. One of an ask this phone does not hold waits for Life's word.
    private func clearEndedStops() {
        guard !owedStops.isEmpty else { return }
        for (id, stop) in owedStops {
            let row = pending.first { $0.id == id }
            let record = wire.first { stableRowID(for: $0.id) == id }
            let hasEnded =
                row.map { $0.phase != .sending } ?? record.map(Self.isSettled) ?? stop.isConfirmed
            if hasEnded { owedStops[id] = nil }
        }
    }

    /// Not one this phone already saw end, or whose Stop it owes, for that record is only older.
    private var stoppableWireEntry: ThreadWireEntry? {
        wire.last { isStoppableWireEntry($0) && !isStopping(stableRowID(for: $0.id)) }
    }

    /// Whether a specific ask can currently be stopped (active with a known key and not already stopping).
    public func canStop(entryID id: UUID) -> Bool {
        !isStopping(id) && stoppableKey(for: id) != nil
    }

    /// Whether the active turn has a stoppable key (`pending` or the latest running `wire` turn carrying an `askKey`).
    public var canStop: Bool {
        pending.contains {
            $0.pressId == nil && $0.phase == .sending && !isStopping($0.id)
        }
            || stoppableWireEntry != nil
    }

    /// The one message whose line says Life is at work: his newest still open, spoken ones included. Words Life already
    /// said stay with the message they followed.
    public var activityID: UUID? {
        let current = now()
        return entries.last {
            $0.phase == .sending
                && (live[$0.id] != nil || $0.progress != nil
                    || ($0.entry != nil && current.timeIntervalSince($0.at) < 600))
        }?.id
    }

    /// Targets an exact thread exchange from a tapped notification, revealing it at once if cached.
    public func focusExchange(entryId: Int?, calendar: Calendar = .current) {
        (exchangeReveal, pinnedEntryID) = (entryId.map(ExchangeReveal.entry) ?? .latest, entryId)
        _ = revealEntry(entryId, calendar: calendar)
    }

    /// The newest wake this phone posted. Kept apart from its ask, whose bubble he may dismiss.
    private var awaitedWake: Date?
    /// The screen in front of him at the first wake of the "Hey Life" ask shown now, kept for its words however late they
    /// go. In memory alone: after a relaunch its words name no screen, never the one in front by then.
    private var heyLifeScreen: (ask: UUID, screen: MainSessionScreen)?

    /// How often, in seconds, the open thread is read again for what Life says no other way; nil: no need. A wake the
    /// phone marked gets no push, so its entry is looked for until it lands, five minutes at most (a busy computer took
    /// two and a half); then an entry this phone doesn't stream is followed until ten minutes pass with no new step.
    public var rereadsEvery: TimeInterval? {
        if owedStops.values.contains(where: \.isConfirmed) { return 2 }
        if let wake = awaitedWake, now().timeIntervalSince(wake) < 300,
            !wire.contains(where: { $0.wakeStart.map { SpokenAsks.isSame($0, wake) } ?? false })
        {
            return 2
        }
        if let confirmed = confirmedWake, now().timeIntervalSince(confirmed.at) < 30,
            !wire.contains(where: { $0.id > confirmed.newest })
        {
            return 2
        }
        guard let id = activityID, live[id] == nil, let entry = entries.first(where: { $0.id == id }) else {
            return nil
        }
        return now().timeIntervalSince(entry.progress?.at ?? entry.at) < 600 ? 10 : nil
    }

    /// An on-device "Hey Life" wake this phone posted: listening at once, until Life's entry for it (by its `start`)
    /// or an end. `start` and `end` as posted. `screen`: what stood in front of him as he said it; none for a wake an
    /// earlier run of the app heard.
    public func noteSpokenWake(start: Date, end: Date, screen: MainSessionScreen = .init()) {
        awaitedWake = max(awaitedWake ?? start, start)
        heyLife.heard(.init(start: start, end: max(start, end)), joinGap: askJoinGap)
        if let id = heyLife.shown?.id, heyLifeScreen?.ask != id { heyLifeScreen = (id, screen) }
        // A restored wake whose entry is already cached settles at once.
        heyLife.received(wire)
        heyLife.advance(to: now())
    }

    /// Logs each newly landed top-level entry with no wake start, not one of this phone's own asks, from around the
    /// waiting ask's first wake on: a spoken ask Life heard without matching the phone's wake mark. Ids and seconds only.
    private func traceUnmatchedSpokenEntries(new: [ThreadWireEntry], old: [ThreadWireEntry]) {
        guard let ask = heyLifeBeforeEntry, let firstWake = ask.wakes.first?.start else { return }
        let known = Set(old.map(\.id))
        let mine = Set(pending.map(\.key))
        for entry in new
        where !known.contains(entry.id) && entry.follows == nil && entry.wakeStart == nil
            && !(entry.askKey.map(mine.contains) ?? false) && entry.at >= firstWake.addingTimeInterval(-10)
        {
            traceHeyLife?([
                "entry": "\(entry.id)", "sinceWakeS": String(format: "%.1f", entry.at.timeIntervalSince(firstWake)),
            ])
        }
    }

    /// The phone knows no answer will come of this wake (`wakeStart`), or of the newest ask when it has none.
    public func endSpokenWake(_ end: HeyLifeEnd, wakeStart: Date? = nil) {
        heyLife.ended(end, wakeStart: wakeStart)
    }

    /// The phone's uploads failing since `since` (`SpokenAsks.uploadsFailing`).
    public func uploadsFailing(sentThrough: Date?, since: Date, now: Date = .now) {
        heyLife.uploadsFailing(sentThrough: sentThrough, since: since, now: now)
    }

    /// The ask whose end the away-from-thread toast already said (`SpokenAskState.isToasted`).
    public private(set) var heyLifeEndToasted: UUID?

    /// The away-from-thread toast said this ask's end: leaving the thread again never repeats it.
    public func heyLifeEndWasToasted(_ id: UUID) { heyLifeEndToasted = id }

    /// Life out of reach since `since`, last tried at `triedAt` (`SpokenAsks.outOfReach`).
    public func outOfReach(reach: AskedAsk.Reach, since: Date, triedAt: Date, now: Date = .now) {
        heyLife.outOfReach(reach: reach, since: since, triedAt: triedAt, now: now)
    }

    /// What carried his words stopped while the newest ask listened (`SpokenAsks.interrupted`).
    public func interruptSpokenWake(_ end: HeyLifeEnd) {
        stopSayingStillListening()
        heyLife.interrupted(end)
    }

    /// His words so far in the ask `ask`, with the exact captured audio range of the preview snapshot.
    public func heardWords(_ words: String, start: Date, end: Date, ask: UUID) {
        heyLife.heard(words: words, start: start, end: end, ask: ask)
    }

    /// A silent preview re-hear found no uncovered speech past `since` (`SpokenAsks.rehearFoundNoSpeech`).
    public func rehearFoundNoSpeech(ask: UUID, since: Date?) {
        heyLife.rehearFoundNoSpeech(ask: ask, since: since)
    }

    /// His speech after the wake at `wakeStart` ended (`SpokenAsks.speechEnded`).
    public func speechEnded(wakeStart: Date, at end: Date? = nil, request: String? = nil) {
        heyLife.speechEnded(wakeStart: wakeStart, at: end, request: request)
    }

    /// The voice check of the ask `ask` began or ended (`SpokenAsks.checking`).
    public func checkingHeyLife(ask: UUID, _ wait: HeyLifeWait?, _ speechEnd: Date, _ reason: String? = nil) {
        heyLife.checking(ask: ask, wait, speechEnd, reason)
    }

    /// His computer says it is writing the ask's recording down (`SpokenAsks.computerTranscribing`).
    public func computerTranscribingHeyLife(ask: UUID) { heyLife.computerTranscribing(ask: ask) }

    /// The phone's uploads reached the computer through `sentThrough` (`SpokenAsks.uploaded`).
    public func uploadsReached(through sentThrough: Date) { heyLife.uploaded(through: sentThrough) }

    /// The pendant's live level (0 to 1) now, while an ask listens (`SpokenAsks.heard(level:at:joinGap:)`).
    public func heardLevel(_ level: Double, at: Date) {
        guard heyLife.shown?.isHearing(at: at) == true else { return }
        heyLife.heard(level: level, at: at, joinGap: askJoinGap)
    }

    /// One wake-up at the next instant the asks change by time alone (a join gap closing, a wake with no news).
    private func scheduleHeyLifeChange() {
        heyLifeChange?.cancel()
        guard let next = heyLife.nextChange else { return }
        let delay = max(0.05, next.timeIntervalSince(now()))
        heyLifeChange = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self else { return }
            self.heyLife.advance(to: self.now())
        }
    }

    /// Merges a cached notification snapshot onto an existing entry without ever losing a more-settled
    /// answer/error, a local `memoryReceipt`, or a newer grounded `progress` step.
    private static func mergeCachedEntry(_ incoming: ThreadWireEntry, over current: ThreadWireEntry) -> ThreadWireEntry
    {
        let currentSettled = current.answeredAt != nil || current.answer != nil || current.error != nil
        let incomingSettled = incoming.answeredAt != nil || incoming.answer != nil || incoming.error != nil
        if currentSettled && !incomingSettled {
            return current
        }
        var merged = incoming
        merged.memoryReceipt = incoming.memoryReceipt ?? current.memoryReceipt
        merged.peerDirect = incoming.peerDirect ?? current.peerDirect
        merged.voiceExchange = incoming.voiceExchange ?? current.voiceExchange
        merged.hostUpdate = incoming.hostUpdate ?? current.hostUpdate
        keepNewerReminders(of: current, in: &merged)
        if !currentSettled && !incomingSettled, let currentProgress = current.progress {
            let incomingAt = incoming.progress?.at ?? .distantPast
            let currentAt = currentProgress.at ?? .distantPast
            if incoming.progress == nil || currentAt > incomingAt {
                merged.progress = currentProgress
            }
        }
        return merged
    }

    /// Synchronously adopts a cached notification snapshot before the network refresh lands,
    /// without regressing richer existing state or dropping `exchangeReveal` before scene activation.
    public func adoptCachedExchange(
        entries incomingEntries: [ThreadWireEntry], matchedEntryId: Int?, calendar: Calendar = .current
    ) {
        restoreIfNeeded()
        let existingByID = Dictionary(uniqueKeysWithValues: wire.map { ($0.id, $0) })
        let merged = incomingEntries.compactMap { entry -> ThreadWireEntry? in
            guard !deletedIDs.contains(entry.id) else { return nil }
            if let current = existingByID[entry.id] {
                return Self.mergeCachedEntry(entry, over: current)
            }
            return entry
        }
        let pendingID: Int? = if case .entry(let id) = exchangeReveal { id } else { nil }
        let targetID: Int? = matchedEntryId ?? pendingID ?? merged.first { $0.follows == nil }?.id
        if let targetID {
            pinnedEntryID = targetID
            exchangeReveal = .entry(targetID)
        }
        if !merged.isEmpty {
            let incomingIDs = Set(merged.map(\.id))
            wire = newestRings(wire.filter { !incomingIDs.contains($0.id) } + merged).sorted { $0.at < $1.at }
            clearEndedStops()
            save()
        }
        _ = revealEntry(targetID, calendar: calendar)
    }

    /// Brings in what a thread notification read (`NotificationService`'s kept exchange) and the thread lacks, without
    /// revealing or scrolling: a push landing while the thread is open, or the app coming forward after one, shows Life's
    /// answer no later than its notification, before the app's own read. An entry already settled here stays as it is
    /// (only a read updates it); one missing or still working takes the kept one.
    public func mergeNotifiedEntries(_ incoming: [ThreadWireEntry]) {
        restoreIfNeeded()
        let existing = Dictionary(uniqueKeysWithValues: wire.map { ($0.id, $0) })
        let taken = incoming.compactMap { entry -> ThreadWireEntry? in
            guard !deletedIDs.contains(entry.id) else { return nil }
            guard let current = existing[entry.id] else { return entry }
            guard !Self.isSettled(current) else { return nil }
            let merged = Self.mergeCachedEntry(entry, over: current)
            return merged == current ? nil : merged
        }
        guard !taken.isEmpty else { return }
        let previousNewest = wire.last?.at ?? .distantPast
        if !isAtBottom, taken.contains(where: { existing[$0.id] == nil && $0.at >= previousNewest }) {
            keepsBottomOnGrowth = false
        }
        let ids = Set(taken.map(\.id))
        wire = newestRings(wire.filter { !ids.contains($0.id) } + taken).sorted { $0.at < $1.at }
        clearEndedStops()
        save()
    }

    /// Merges a targeted single-exchange read without discarding the cache, then reveals and scrolls to it.
    public func adoptFocusedExchange(_ read: ThreadRead, calendar: Calendar = .current) {
        let incoming = read.entries.filter { !deletedIDs.contains($0.id) }
        let pendingID: Int? = if case .entry(let id) = exchangeReveal { id } else { nil }
        let targetID: Int? = read.matchedEntryId ?? pendingID ?? incoming.first { $0.follows == nil }?.id
        if let targetID { pinnedEntryID = targetID }
        if !incoming.isEmpty {
            let incomingIDs: Set<Int> = Set(incoming.map(\.id))
            wire = newestRings(wire.filter { !incomingIDs.contains($0.id) } + incoming).sorted { $0.at < $1.at }
            clearEndedStops()
            save()
        }
        if revealEntry(targetID, calendar: calendar) || pendingID == nil { exchangeReveal = nil }
    }

    /// Resolves any pending exchange reveal after a full conversation read lands.
    public func resolvePendingExchangeReveal(calendar: Calendar = .current) {
        guard let target: ExchangeReveal = exchangeReveal else { return }
        let targetID: Int? = if case .entry(let id) = target { id } else { nil }
        exchangeReveal = nil
        _ = revealEntry(targetID, calendar: calendar, fallbackLatest: true)
    }

    private func revealEntry(_ id: Int?, calendar _: Calendar, fallbackLatest: Bool = false) -> Bool {
        let found: ThreadEntry? =
            id.flatMap { entry(number: $0) ?? movedRow(of: $0) }
            ?? (fallbackLatest ? entries.last : nil)
        guard let found else { return false }
        scroll.go(.entry(found.id))
        return true
    }

    /// The entry whose row now draws the reminder that `ring`, no longer on the thread, was a ring of.
    private func movedRow(of ring: Int) -> ThreadEntry? {
        guard let id = movedRings[ring] else { return nil }
        return entries.last { $0.reminder?.id == id || $0.reminders?.contains { $0.id == id } == true }
    }

    /// Only the recording retries a non-paused button. Its pending display carries neither audio nor heard words.
    public func showPress(id: String, at: Date, isPaused: Bool = false) {
        guard let uuid = UUID(uuidString: id), !wire.contains(where: { $0.pressId == id }),
            !pending.contains(where: { $0.pressId == id })
        else { return }
        askedKey = id
        pending.append(
            ThreadEntry(
                id: uuid, at: at, words: "", pressId: id, isPendantPaused: isPaused ? true : nil,
                key: id, phase: .sending))
        scroll.go(.sent(uuid))
        guard !isPaused else { return }
        Task { [weak self] in
            do { try await Task.sleep(for: .seconds(SpokenAskState.noNewsAfter)) } catch { return }
            self?.expirePress(id)
        }
    }

    /// Updates a pending press row once fresh mode evidence proves the pendant was paused.
    public func markPressPaused(id: String) {
        guard let index = pending.firstIndex(where: { $0.pressId == id && $0.entry == nil }) else { return }
        pending[index].isPendantPaused = true
        if pending[index].answer == PressCopy.heardNothing {
            pending[index].answer = nil
            pending[index].phase = .sending
        }
    }

    func expirePress(_ id: String) {
        guard let row = pending.first(where: { $0.pressId == id && $0.phase == .sending }) else { return }
        if let record = wire.first(where: { $0.pressId == id }) {
            rowIDs[record.id] = row.id
            pending.removeAll { $0.id == row.id }
            return
        }
        if askedKey == id {
            (askedKey, toldAsked) = (nil, nil)
            onAskedChange?(nil)
        }
        guard row.isPendantPaused != true else { return }
        update(row.id) { item in
            item.phase = .answered
            item.answer = PressCopy.heardNothing
        }
        onPressUnanswered?(id)
    }

    @discardableResult
    public func sendPress(
        _ press: MainSessionRequest.Press, at: Date? = nil, screen: MainSessionScreen
    ) async -> Bool {
        if wire.contains(where: { $0.pressId == press.id }) { return true }
        if !pending.contains(where: { $0.pressId == press.id }) {
            guard press.isPaused == true else { return false }
            showPress(id: press.id, at: at ?? now(), isPaused: true)
        }
        guard let row = pending.first(where: { $0.pressId == press.id }) else { return false }
        await deliver(row.id, screen: screen, in: currentPairing, press: press)
        return wire.contains(where: { $0.pressId == press.id })
            || pending.contains(where: { $0.pressId == press.id && ($0.entry != nil || $0.phase == .answered) })
    }

    /// Submit words or files and preserve the screen for retries.
    @discardableResult public func ask(
        _ text: String, files: [ThreadFile] = [], screen: MainSessionScreen, tap: Bool = false,
        input: MainSessionRequest.Input? = nil, matter: String? = nil, about: ThreadWireEntry.About? = nil,
        continues: Int? = nil, wakeStart: Date? = nil, speechStart: Date? = nil, byTap: Bool = false,
        closed: Bool = false,
        isPartlyUnconfirmed: Bool = false,
        at: Date? = nil, key: String? = nil, tapped: ThreadNotification.TappedAnswer? = nil
    ) -> UUID? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !files.isEmpty else { return nil }
        let answered = QuestionReply.parse(key)?.entry
        let entry = ThreadEntry(
            id: UUID(), at: at ?? now(), timeZone: TimeZone.current.identifier, words: text,
            files: files.isEmpty ? nil : files,
            key: key ?? UUID().uuidString, phase: .sending, tap: tap ? true : nil,
            input: wakeStart == nil && !tap ? input : nil, matter: matter, continues: continues,
            wakeStart: wakeStart, speechStart: speechStart, byTap: byTap ? true : nil, closed: closed ? true : nil,
            isPartlyUnconfirmed: isPartlyUnconfirmed ? true : nil, screen: screen, about: about,
            answersQuestionsOf: answered, tapped: tapped)
        promptSuggestion = nil
        if wakeStart == nil { askedKey = entry.key }
        pending.append(entry)
        // A follow-up sent late took no longer to answer.
        traces[entry.key] = AskTrace(began: wakeStart == nil ? now() : entry.at)
        if wakeStart == nil { asksSent += 1 }
        // An answer to a question stays where he reads it: hold position without scrolling.
        if answered == nil { scroll.go(.sent(entry.id)) } else { scroll.go(.hold) }
        save()
        // Speech past the sent words keeps the ask listening, so its state alone can't say he sent it.
        if wakeStart != nil { onSpokenWakeSettled?() }
        let pairing = currentPairing
        delivery = Task { await deliver(entry.id, screen: screen, in: pairing) }
        return entry.id
    }

    private func screen(ofSpokenAsk id: UUID) -> MainSessionScreen {
        heyLifeScreen.flatMap { $0.ask == id ? $0.screen : nil } ?? .init()
    }

    /// His tap on Send in the "Hey Life" bubble: the live words he sees, verbatim, go to Life as his ask now, keyed by
    /// the active wake and stamped with the actual submitted preview audio bounds (`speechStart = audioStart`, the wake
    /// at the latest: only a follow-up starts after its wake; `wroteAt = audioEnd`), so any speech after that snapshot remains uncovered and continues seamlessly.
    @discardableResult public func sendHeyLifeWords() -> UUID? {
        guard let shown = heyLife.shown, shown.canSend,
            let preview = heyLife.sendablePreviewBounds(for: shown.id)
        else { return nil }
        let key = UUID().uuidString
        guard let bounds = heyLife.sent(ask: shown.id, words: preview.words, localKey: key) else { return nil }
        return ask(
            preview.words, screen: screen(ofSpokenAsk: shown.id), wakeStart: bounds.wakeStart,
            speechStart: min(bounds.start, bounds.wakeStart), byTap: true, closed: heyLife.isClosed(ask: shown.id),
            at: bounds.end,
            key: key)
    }

    /// His speech for the ask `ask` ended at `speechEnd` and the paired computer verified `words` as his
    /// (`HeyLifeLiveWords.verifiedWords`): those words, never the bubble's live ones, go as his ask even if live
    /// preview words never arrived, keyed by the active wake and carrying the actual submitted audio bounds
    /// (`speechStart = audioStart`, the wake at the latest; `wroteAt = audioEnd`, defaulting to wake/speechEnd). Hearing stays armed through
    /// `joinsUntil` so follow-up speech opens a continuation without resubmitting or double-acting on this ask.
    @discardableResult public func sendHeyLifeWords(
        _ words: String, ask id: UUID, speechEnd: Date, audioStart: Date? = nil, audioEnd: Date? = nil,
        isPartlyUnconfirmed: Bool = false
    ) -> UUID? {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let shown = heyLife.shown, shown.id == id, !words.isEmpty else {
            return nil
        }
        if shown.isContinuation == true {
            guard let wake = heyLife.followedWake(of: id) else { return nil }
            let start = audioStart ?? shown.activeStartedAt ?? speechEnd
            let end = max(start, audioEnd ?? speechEnd)
            let key = UUID().uuidString
            guard
                heyLife.sentVerifiedContinuation(
                    ask: id, words: words, speechEnd: speechEnd, audioStart: start, audioEnd: end, localKey: key)
            else { return nil }
            // A follow-up: the wake it follows and its own `[start, end]`, which Life matches it by, so it steers the
            // turn without passing for that wake's first send and the recording's later span of it opens nothing.
            return ask(
                words, screen: screen(ofSpokenAsk: id), wakeStart: wake, speechStart: start, at: end, key: key)
        }
        guard let wake = shown.activeWakeStart else { return nil }
        let start = audioStart ?? wake
        let end = max(start, audioEnd ?? speechEnd)
        let key = UUID().uuidString
        guard
            heyLife.sentVerified(
                ask: id, words: words, speechEnd: speechEnd, audioStart: start, audioEnd: end,
                localKey: key)
        else { return nil }
        return ask(
            words, screen: screen(ofSpokenAsk: id), wakeStart: wake, speechStart: min(start, wake),
            closed: heyLife.isClosed(ask: id), isPartlyUnconfirmed: isPartlyUnconfirmed, at: end, key: key)
    }

    /// Called synchronously when the owner cancels an active "Hey Life" wake so the app can abort in-flight verification.
    public var onCancelHeyLife: (@MainActor () -> Void)?

    /// Quietly clears a wake that starts nothing (`SpokenAsks.dismiss`).
    public func dismissHeyLife(ask id: UUID, why: String) {
        heyLife.dismiss(ask: id, why: why)
    }

    /// Stops listening and cancels a local "Hey Life" ask before Life has an entry for it, propagating cancellation to
    /// the host for every uncovered wake (persisted and retried on reconnect if currently offline). Once the request
    /// shows as sent, by him or from the recording, only what he said after it is cancelled.
    public func cancelHeyLife(ask id: UUID) {
        onCancelHeyLife?()
        let cancels = heyLife.cancel(ask: id)
        enqueueWakeCancels(cancels)
    }

    /// Two consecutive live readings confirmed the speaker cancelled `ask` in speech: ends the ask calmly as
    /// `.spokenCancelled` and persists/flushes the spoken-cancelled notice to the host so batch upload drops it.
    public func spokenCancelHeyLife(ask id: UUID) {
        onCancelHeyLife?()
        let cancels = heyLife.spokenCancelled(ask: id)
        enqueueWakeCancels(cancels)
    }

    private func enqueueWakeCancels(_ cancels: [HeyLifeCancel], through end: Date? = nil) {
        guard !cancels.isEmpty else { return }
        let at = end ?? now()
        var added = false
        for cancel in cancels where pendingWakeCancels[cancel] == nil {
            pendingWakeCancels[cancel] = at
            added = true
        }
        if added { save() }
        Task { [weak self] in await self?.flushStops() }
    }

    private func flushWakeCancels() async {
        let pairing = currentPairing
        var changed = false
        for (cancel, cancelledAt) in Array(pendingWakeCancels) {
            guard pairing == currentPairing else { return }
            let reply = await askStop(
                .cancelWake(cancel.wakeStart, at: cancelledAt, speechStart: cancel.rest, reason: cancel.reason),
                key: nil)
            guard reply?.done == true, pairing == currentPairing else { continue }
            pendingWakeCancels.removeValue(forKey: cancel)
            changed = true
        }
        if changed, pairing == currentPairing { save() }
    }

    /// What Life answered to a Stop. An answer that is not one (its agent service is down) has no `done`.
    private struct StopReply: Decodable {
        let done: Bool?
        /// The ask had already ended.
        let ended: Bool?
        let what: String?
    }

    /// nil: Life could not be asked, or said nothing this phone understands. The Stop stays owed.
    private func askStop(_ request: MainSessionRequest, key: String?) async -> StopReply? {
        do {
            let text = try await api.askLife(request, answerKey: key) { _ in
                // A Stop streams no response body.
            }
            return try JSONDecoder().decode(StopReply.self, from: Data(text.utf8))
        } catch {
            return nil
        }
    }

    /// Sends Life every Stop it has not confirmed, the wakes' cancels first, and keeps trying while there are any.
    private func flushStops() async {
        let pairing = currentPairing
        await flushWakeCancels()
        for stop in notificationStops {
            guard pairing == currentPairing else { return }
            _ = await resolveNotificationStop(stop)
        }
        for id in Array(owedStops.keys) {
            guard pairing == currentPairing else { return }
            await sendStop(id, in: pairing)
            guard pairing == currentPairing else { return }
            sendAsksHeldByStops(in: pairing)
        }
        guard pairing == currentPairing else { return }
        retryStops()
    }

    private var owesLifeAStop: Bool {
        !notificationStops.isEmpty || !pendingWakeCancels.isEmpty || owedStops.values.contains { !$0.isConfirmed }
    }

    /// Coming back online starts it again (`sendWaiting`).
    private func retryStops() {
        guard stopRetry == nil, owesLifeAStop, canReconnect else { return }
        stopRetry = Task { [weak self] in
            var delay = 1
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                guard let self, canReconnect, owesLifeAStop else { break }
                await flushStops()
                delay = min(delay + delay, Self.retryLimitSeconds)
            }
            if !Task.isCancelled { self?.stopRetry = nil }
        }
    }

    private func sendStop(_ id: UUID, in pairing: (Int, Int)) async {
        guard let stop = owedStops[id], !stop.isConfirmed, stopsFlying.insert(id).inserted else { return }
        // Only a question's key is asked with again: its Stop says when, so it never holds back a later tap. A computer
        // from before that field refuses it.
        var reply: StopReply?
        if QuestionReply.isTap(stop.key) {
            reply = await askStop(.stop(at: stop.at), key: stop.key)
            if pairing == currentPairing, reply?.what?.hasSuffix("refused: 400") == true {
                reply = await askStop(.stop, key: stop.key)
            }
        } else {
            reply = await askStop(.stop, key: stop.key)
        }
        guard pairing == currentPairing else { return }
        stopsFlying.remove(id)
        guard let done = reply?.done, owedStops[id] != nil else { return }
        if done {
            owedStops[id]?.isConfirmed = true
            save()
            // Its stream says how it ended.
            if flying.contains(id) { return }
        }
        // Life's record may already say: an answer that won the race, or an older computer that no longer has the turn.
        await refreshConversation?()
        guard pairing == currentPairing else { return }
        clearEndedStops()
        guard owedStops[id] != nil else { return }
        let isHeld = pending.contains { $0.id == id && $0.phase == .sending } && !flying.contains(id)
        if done {
            if isHeld { endStopped(id) }
        } else if reply?.ended == true {
            owedStops[id] = nil
            save()
            // Its end is further back than the read: asked again under its key, Life only says it.
            if isHeld {
                let screen = pending.first { $0.id == id }?.screen
                Task { await deliver(id, screen: screen ?? MainSessionScreen(), in: pairing) }
            }
        }
    }

    /// His ask is over by his Stop, on this phone's word: it never left, or Life took the Stop and has no answer.
    private func endStopped(_ id: UUID, remove: Bool = false) {
        live[id] = nil
        owedStops[id] = nil
        update(id) { ($0.phase, $0.mayHaveGone) = (.stopped, nil) }
        if let key = pending.first(where: { $0.id == id })?.key { endTrace(key, .stopped) }
        if remove { pending.removeAll { $0.id == id } }
        save()
    }

    /// Whether an earlier ask under `ask`'s key still waits for its Stop, which would take this one too.
    private func isHeldByStop(_ ask: ThreadEntry) -> Bool {
        owedStops.contains { $0.key != ask.id && $0.value.key == ask.key && !$0.value.isConfirmed }
    }

    private func sendAsksHeldByStops(in pairing: (Int, Int)) {
        for ask in pending where ask.phase == .waiting && QuestionReply.isTap(ask.key) && !isHeldByStop(ask) {
            Task { await deliver(ask.id, screen: ask.screen ?? MainSessionScreen(), in: pairing) }
        }
        drainNextQueuedAskIfIdle()
    }

    private static func screen(on about: ThreadWireEntry.About) -> MainSessionScreen {
        MainSessionScreen(open: about.ref, tab: "thread", title: about.title)
    }

    /// Ask about the open item or matter.
    @discardableResult public func tell(
        about: ThreadWireEntry.About, matter: String? = nil, _ words: String, files: [ThreadFile] = [],
        input: MainSessionRequest.Input? = nil
    ) -> UUID? {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty || !files.isEmpty else { return nil }
        return ask(
            matter != nil ? words : about.told(words), files: files, screen: Self.screen(on: about),
            input: input, matter: matter, about: about)
    }

    /// A change on his phone (a permission, a screen opened), kept for his next words: one per key, the latest.
    public func note(_ key: PhoneChange.Key, _ value: PhoneChange.Value) {
        changes.removeAll { $0.key == key }
        changes.append(PhoneChange(at: now(), key: key, value: value))
        save()
    }

    /// Remember the first value silently and record only subsequent permission changes.
    public func noteState(_ key: PhoneChange.Key, _ value: PhoneChange.Value) {
        guard known[key] != value else { return }
        if known.updateValue(value, forKey: key) == nil { save(); return }
        note(key, value)
    }

    /// Resume offline and disconnected asks in order.
    public func sendWaiting(screen: MainSessionScreen) async {
        await flushStops()
        let pairing = currentPairing
        if !owedStops.isEmpty {
            await refreshConversation?()
            guard pairing == currentPairing else { return }
        }
        guard sendingWaitingPairing.map({ $0 == pairing }) != true else { return }
        sendingWaitingPairing = pairing
        defer { if sendingWaitingPairing.map({ $0 == pairing }) == true { sendingWaitingPairing = nil } }
        for e in pending where e.phase == .waiting || (e.phase == .sending && !flying.contains(e.id)) {
            guard pairing == currentPairing else { return }
            await deliver(e.id, screen: screen, in: pairing)
        }
        guard pairing == currentPairing else { return }
        drainNextQueuedAskIfIdle()
    }

    /// Takes up an ask that was interrupted while Life worked on it: new words naming it, so nothing it did runs twice.
    public func continueAsk(_ id: UUID, screen: MainSessionScreen) {
        guard let interrupted = entries.first(where: { $0.id == id }), interrupted.isInterrupted,
            !pending.contains(where: {
                $0.continues == interrupted.entry && ($0.phase == .sending || $0.phase == .waiting)
            })
        else { return }
        // "Continue" answers nothing, but it goes on with what he tapped.
        let key = keyAgain(for: interrupted)
        ask(
            "Continue", screen: screen, matter: interrupted.matter, continues: interrupted.entry,
            key: QuestionReply.isTap(key) ? Self.tapKey() : key)
    }

    /// A tap on his question when Life couldn't answer: the same words, as a new ask. Never an interrupted one.
    public func askAgain(_ id: UUID, screen: MainSessionScreen) {
        // A recording needs review in the composer. Never replay it as a typed instruction.
        guard let entry = entries.first(where: { $0.id == id }), entry.canAskAgain, entry.spoken == nil else {
            return
        }
        guard let at = pending.firstIndex(where: { $0.id == id && $0.phase == .failed }) else {
            guard let old = entries.first(where: { $0.id == id && $0.phase == .failed && $0.follows == nil }),
                let number = old.entry
            else { return }
            retried.insert(number)
            ask(
                old.words, files: old.files ?? [], screen: old.about.map(Self.screen(on:)) ?? screen, input: old.input,
                matter: old.matter, about: old.about, key: keyAgain(for: old))
            return
        }
        let pairing = currentPairing
        // A question's tap Life never replied to, or an ask that may have reached Life on an earlier try, keeps its key.
        let isUntakenTap =
            pending[at].entry == nil && pending[at].isRefused != true
            && QuestionReply.isTap(pending[at].key)
        let key = (pending[at].mayHaveGone == true || isUntakenTap) ? pending[at].key : keyAgain(for: pending[at])
        (pending[at].entry, pending[at].replyEntry, pending[at].memoryReceipt) = (nil, nil, nil)
        (pending[at].isRefused, pending[at].isVoiceUnverified) = (nil, nil)
        askedKey = key
        (pending[at].phase, pending[at].key, pending[at].why) = (.sending, key, nil)
        (pending[at].code, pending[at].failureAction) = (nil, nil)
        traces[pending[at].key] = AskTrace(began: now())
        asksSent += 1
        // An answer to a question stays where he reads it.
        if QuestionReply.parse(key) == nil { scroll.go(.sent(id)) } else { scroll.go(.hold) }
        save()
        Task { await deliver(id, screen: screen, in: pairing) }
    }

    private func resolveNotificationStop(_ stop: NotificationStop) async -> UUID? {
        let pairing = currentPairing
        let target = PairingTarget(origin: stop.origin, clientID: stop.client)
        let read: ThreadRead
        do {
            read = try await api.readLifeConversation(pushId: stop.push, for: target, timeout: 10)
        } catch { return nil }  // Keep the push for the next connection.
        guard pairing == currentPairing, notificationStops.remove(stop) != nil else { return nil }
        defer { save() }
        guard let match = read.matchedEntryId, stop.shown == nil || stop.shown == match,
            let entry = read.entries.first(where: { $0.id == match }),
            let key = entry.askKey, key.hasPrefix("entry_"),
            entry.answeredAt == nil, entry.answer == nil, entry.error == nil
        else { return nil }
        let id = stableRowID(for: match)
        if owedStops[id] == nil { owedStops[id] = OwedStop(key: key, at: now()) }
        return id
    }

    /// Only the paired connector's exact push match can supply the key. Never stop whichever ask is newest.
    public func actOnNotification(
        _ action: ThreadNotification.Action, route: NotificationRoute, paired: PairedLife?
    ) async -> Bool {
        let pairing = currentPairing
        guard case .thread(let push?, let shown, let origin, let client) = route,
            let paired, PairingStamp(life: origin, client: client).matches(paired)
        else { return false }
        if case .reminder(let answer) = action { return await answerReminder(answer, paired: paired) }
        // Queued before any read: the read's 10 s are background time the send needs.
        if case .answer(let tap) = action {
            await sendTapped(tap)
            return true
        }
        if case .stop = action {
            let stop = NotificationStop(push: push, shown: shown, origin: paired.origin, client: paired.clientID)
            notificationStops.insert(stop)
            save()
            await savesWritten()
            guard pairing == currentPairing else { return false }
            guard let id = await resolveNotificationStop(stop) else {
                retryStops()
                return false
            }
            await flushStops()
            return pairing == currentPairing && owedStops[id]?.isConfirmed != false
        }
        let read = try? await api.readLifeConversation(pushId: push, for: paired.target, timeout: 10)
        let entry = read?.matchedEntryId.flatMap { id in
            shown == nil || shown == id ? read?.entries.first(where: { $0.id == id }) : nil
        }
        guard pairing == currentPairing else { return false }
        // His words are never lost: with no entry to read, they wait in the chat's own queue all the same.
        if case let .reply(words, about) = action {
            let screen =
                entry.map(ThreadNotification.replyScreen(for:))
                ?? MainSessionScreen(tab: "thread", title: about.map { "Reply to the reminder: \($0)" })
            return ask(words, screen: screen) != nil
        }
        return false
    }

    /// His answer tapped on a notification, as the first reply to that question: queued and on disk, then sent. Returns
    /// once Life has it, or the attempt ended or took too long, with the notification saying which.
    private func sendTapped(_ tap: ThreadNotification.TappedAnswer) async {
        restoreIfNeeded()
        // He answered again in Life since: the old notification's answer is no longer his.
        guard !questionReplies(to: tap.holder).contains(where: { $0.reply > 0 }) else {
            await sayOfTappedAnswer?(tap, .alreadyAnswered)
            return
        }
        let key = QuestionReply.key(entry: tap.holder, reply: 0)
        let pairing = currentPairing
        let screen = MainSessionScreen(tab: "thread", title: tap.title)
        // One he stopped, or that failed before Life had it, never stands in this tap's way (`questionReplies`).
        pending.removeAll { $0.key == key && $0.entry == nil && ($0.phase == .stopped || $0.phase == .failed) }
        let id: UUID
        if let at = pending.firstIndex(where: { $0.key == key }) {
            let row = pending[at]
            guard row.words == tap.words else {
                await sayOfTappedAnswer?(tap, .alreadyAnswered)
                return
            }
            // Only an answer, or a call now hearing from Life, says it has the words: a row this phone left may have
            // failed there since. Anything else asks again under the same key.
            guard row.phase != .answered, !(flying.contains(row.id) && (live[row.id]?.lineCount ?? 0) > 0) else {
                // Still running: if it fails, its notification must stop saying Life has the answer.
                if row.phase != .answered { tapsAsked[row.id] = tap }
                await sayOfTappedAnswer?(tap, .received)
                return
            }
            if row.phase == .failed || row.phase == .stopped {
                (pending[at].entry, pending[at].replyEntry, pending[at].memoryReceipt) = (nil, nil, nil)
                (pending[at].why, pending[at].code) = (nil, nil)
            }
            if row.phase != .sending { pending[at].phase = .waiting }
            pending[at].tapped = tap
            id = row.id
            save()
        } else {
            let record = wire.first { $0.askKey == key }
            if let record, record.words != tap.words {
                await sayOfTappedAnswer?(tap, .alreadyAnswered)
                return
            }
            // A record that failed, or is not answered yet, is asked again: Life says how it went.
            if let record, record.answer != nil, record.error == nil {
                await sayOfTappedAnswer?(tap, .received)
                return
            }
            guard let asked = ask(tap.words, screen: screen, key: key, tapped: tap) else { return }
            id = asked
        }
        tapsAsked[id] = tap
        let limit = Task { [weak self, tappedLimit] in
            try? await Task.sleep(for: tappedLimit)
            if !Task.isCancelled { self?.endTappedWaits(id) }
        }
        await withCheckedContinuation { (waiting: CheckedContinuation<Void, Never>) in
            tappedWaits[id, default: []].append(waiting)
            Task { await deliver(id, screen: screen, in: pairing) }
        }
        limit.cancel()
        if pairing == currentPairing, pending.contains(where: { $0.id == id && $0.tapped != nil }) {
            await sayOfTappedAnswer?(tap, .notSent)
        }
        await savesWritten()
    }

    private func endTappedWaits(_ id: UUID) {
        tappedWaits.removeValue(forKey: id)?.forEach { $0.resume() }
    }

    /// Life has the ask: a tapped one says so, once.
    private func confirmTapped(_ id: UUID) async {
        guard let at = pending.firstIndex(where: { $0.id == id }), let tap = pending[at].tapped else { return }
        pending[at].tapped = nil
        save()
        await sayOfTappedAnswer?(tap, .received)
        endTappedWaits(id)
    }

    /// Whether this end of a call proves Life holds the words: an ask joined after it ended has no `received` line, only
    /// its stored answer. An error reply ends the tap as failed instead.
    private static func isHeld(_ result: Result<MainSessionResult, MCPError>) -> Bool {
        switch result {
        case .success(.reply), .success(.working): true
        case .success(.error), .failure: false
        }
    }

    /// His tap on a reminder, from the thread or its notification: shown once Life holds it. A Done or Later that can't
    /// reach Life stands here and is sent later; anything else changes nothing.
    public func answerReminder(_ answer: ReminderAnswer, paired: PairedLife?) async -> Bool {
        let pairing = currentPairing
        guard let paired else { return false }
        var told: ReminderAnswered?
        do {
            if let reminderRinger, answer.answer == .done || answer.answer == .later {
                told = try await reminderRinger.answer(answer, paired: paired)
                if told == nil, pairing == currentPairing {
                    standKept(answer)
                    return true
                }
            } else {
                told = try await api.answerReminder(answer, for: paired.target)
            }
        } catch {
            // Refused or lost: this phone's own rings, which his tap may have moved, are asked for again.
            remindersMoved?()
        }
        let isSaved = told?.done == true
        guard pairing == currentPairing else { return isSaved }
        if let told {
            stand(told.reminder, for: answer.id)
            save()
            remindersMoved?()
        }
        // Lost on the way: the read says how it stands.
        await refreshConversation?()
        return isSaved
    }

    /// Whether a ring of reminder `id` rung since `since` is on the thread.
    public func showsRing(of id: String, since: Date) -> Bool {
        wire.contains { $0.reminder?.id == id && $0.at >= since }
    }

    /// His Done or Later that Life has not heard yet, on its row. No Undo until it has.
    private func standKept(_ answer: ReminderAnswer) {
        let rows = wire.flatMap { ($0.reminders ?? []) + [$0.reminder].compactMap { $0 } }
        guard var reminder = rows.last(where: { $0.id == answer.id }) else { return }
        reminder.state = answer.answer == .done ? .done : .later
        reminder.again = answer.at.flatMap(Date.init(wire:))
        reminder.undo = nil
        stand(reminder, for: answer.id)
        save()
    }

    /// Puts reminder `id` as Life now has it on its row, however old its entry: a page read never reaches that far back. Gone,
    /// or with nothing to answer on its ring, it leaves.
    private func stand(_ reminder: ThreadWireEntry.Reminder?, for id: String) {
        wire = wire.compactMap { entry in
            var entry = entry
            if entry.reminder?.id == id {
                guard let reminder, reminder.state != .set else { return nil }
                entry.reminder = reminder
            }
            entry.reminders = entry.reminders?.compactMap { $0.id == id ? reminder : $0 }
            return entry
        }
    }

    /// Lets go of an ask still waiting for Life, which never got it: nothing sends it once Life is back.
    public func drop(waiting id: UUID) {
        guard let ask = pending.first(where: { $0.id == id }), ask.phase == .waiting,
            ask.mayHaveGone != true, !flying.contains(id)
        else {
            return
        }
        endStopped(id, remove: true)
        cancelWake(of: ask)
    }

    /// The recording of a "Hey Life" he stopped may still reach Life: its wake starts nothing then. For a follow-up,
    /// only what he said from its start.
    private func cancelWake(of ask: ThreadEntry) {
        guard let wake = ask.wakeStart else { return }
        // A later Stop must not cover other recordings made since this ask went.
        let cancel = HeyLifeCancel(wakeStart: wake, rest: ask.speechStart.flatMap { $0 > wake ? $0 : nil })
        enqueueWakeCancels([cancel], through: ask.at)
    }

    /// Stop the active ask targeted by the composer, reusing the exact-ask stop path.
    public func stop() async {
        stopSayingStillListening()
        if let running = pending.first(where: {
            $0.pressId == nil && $0.phase == .sending && !isStopping($0.id)
        }) {
            await stop(running.id)
            return
        }
        guard isWorking, let wireEntry = stoppableWireEntry else { return }
        await stop(stableRowID(for: wireEntry.id))
    }

    /// Stop one exact ask by row ID. One that never left ends here. Any other may be with Life: its Stop is kept until
    /// Life confirms it, and its row says "Stopping…" until then.
    public func stop(_ id: UUID) async {
        guard !isStopping(id), let key = stoppableKey(for: id), let entry = entries.first(where: { $0.id == id }) else {
            return
        }
        if isHeyLifeRow(entry) { stopSayingStillListening() }
        if pending.contains(where: { $0.id == id && $0.mayHaveGone != true }), !flying.contains(id) {
            endStopped(id)
            cancelWake(of: entry)
            return
        }
        owedStops[id] = OwedStop(key: key, at: now())
        save()
        // Only the sending phone can cancel a wake. Other devices stop the exact ask by key.
        if let local = pending.first(where: { $0.id == id }) { cancelWake(of: local) }
        await flushStops()
    }

    /// His reaction to an answer (one emoji; the same again takes it off the screen only, Life keeps its copy).
    public func react(_ id: UUID, with emoji: String) async {
        let pairing = currentPairing
        guard let number = entries.first(where: { $0.id == id })?.entry else { return }
        reacted[number] = emoji
        update(id) { $0.ownerReaction = emoji }
        save()
        guard pairing == currentPairing else { return }
        _ = try? await api.askLife(.react(entry: number, with: emoji), answerKey: nil) { _ in }
    }

    /// His last confirmed wake and the newest entry then: its request arrives as an entry of its own, a moment later.
    @ObservationIgnored private var confirmedWake: (at: Date, newest: Int)?

    /// "That was me" on a refused wake: Life learns the voice and runs the request in it. Safe to repeat.
    public func confirmVoice(_ id: UUID, start: Double, end: Double) async throws -> OwnerVoiceConfirmation {
        let pairing = currentPairing
        guard let number = entries.first(where: { $0.id == id })?.entry else {
            return OwnerVoiceConfirmation(state: .refused)
        }
        let newest = wire.map(\.id).max() ?? number
        let text = try await api.askLife(.confirmVoice(entry: number, start: start, end: end), answerKey: nil) { _ in }
        let reply = try JSONDecoder.wire.decode(OwnerVoiceConfirmation.self, from: Data(text.utf8))
        if reply.state == .added, pairing == currentPairing { confirmedWake = (now(), newest) }
        return reply
    }

    /// Stops one under-way handed work row by entry and kind (`ask_life` `stop` + `handed`). Returns nil on success,
    /// or a plain error message when Life refused or could not be reached.
    public func stopHanded(_ id: UUID, kind: ThreadWireEntry.Handed.Kind) async -> String? {
        let pairing = currentPairing
        guard let number = entries.first(where: { $0.id == id })?.entry else {
            return "Couldn’t stop it."
        }
        do {
            let text = try await api.askLife(.stopHanded(entry: number, kind: kind), answerKey: nil) { _ in }
            let result = try JSONDecoder.wire.decode(MainSessionRequest.HandedStopResult.self, from: Data(text.utf8))
            guard pairing == currentPairing else { return nil }
            if result.done {
                let outcome = result.outcome ?? "Stopped"
                func markStopped(_ handed: inout [ThreadWireEntry.Handed]) {
                    for i in handed.indices where handed[i].kind == kind {
                        handed[i].running = false
                        handed[i].activity = "stopped"
                        handed[i].outcome = outcome
                        handed[i].waiting = nil
                        handed[i].waitUntil = nil
                    }
                }
                if let at = wire.firstIndex(where: { $0.id == number }) {
                    markStopped(&wire[at].handed)
                }
                update(id) { entry in
                    guard var handed = entry.handed else { return }
                    markStopped(&handed)
                    entry.handed = handed
                }
                save()
                return nil
            }
            return result.why ?? "Couldn’t stop it."
        } catch {
            return error.localizedDescription
        }
    }

    @ObservationIgnored private var lastPresence: (pairing: (Int, Int), at: Date)?

    /// Foreground, typing and dictation can arrive together. Only empty presence goes ahead of Send.
    public func keepWarm() async {
        guard canReconnect else { return }
        let at = now()
        if let lastPresence, lastPresence.pairing == currentPairing,
            (0..<15).contains(at.timeIntervalSince(lastPresence.at))
        {
            return
        }
        lastPresence = (currentPairing, at)
        _ = try? await api.askLife(.present, answerKey: nil) { _ in }
    }

    /// The app was launched or came back from the background, and `opened` hasn't used it yet. Inactive and back
    /// (Control Center, a system prompt, the app switcher) is no opening.
    @ObservationIgnored private var isOpening = true
    public func wentToBackground() { isOpening = true }
    /// `scroll.moves` when he opened the app, while the message Life just said is being read.
    @ObservationIgnored private var movesAtFirstMessage: Int?

    /// He opened the app on the thread: Life may have one thing to say first (`docs/glossary.md`, first message). Told
    /// once an opening, and only while he does nothing here: `field` at rest, no ask running, the end of the
    /// thread in view. Otherwise nothing is sent, and Life keeps the day's message. Only when Life spoke is the thread
    /// read again. Its message takes the thread to its bottom as it comes in (`adopt`), past an ask pinned at the top
    /// (`docs/design/thread-scroll-acceptance.md` #7), unless he moved it or asked meanwhile. A failure is silent: the
    /// thread opens as usual.
    public func opened(field: ComposerRest) async {
        struct Answer: Decodable { let spoke: Bool? }
        guard !Task.isCancelled, isOpening else { return }
        isOpening = false
        let (pairing, moves) = (currentPairing, scroll.moves)
        guard canReconnect, isOnMainThread, !isWorking, field.isAtRest,
            isAtBottom, !hasPendingExchangeReveal, scroll.jump == nil,
            let answer = try? await api.askLife(
                .opened, answerKey: nil, onProgress: { _ in /* No turn starts, so nothing streams. */ }),
            pairing == currentPairing,
            (try? JSONDecoder().decode(Answer.self, from: Data(answer.utf8)))?.spoke == true
        else { return }
        movesAtFirstMessage = moves
        defer { movesAtFirstMessage = nil }
        await refreshConversation?()
    }

    private func isCurrentAttempt(_ id: UUID, marker: LiveAnswer, attempt: Int, in pairing: (Int, Int)) -> Bool {
        canReconnect && pairing == currentPairing && live[id] === marker && marker.attempt == attempt
    }

    // Rejoin the same ask. A newer attempt or a settled row invalidates this backoff.
    private func reconnect(_ id: UUID, screen: MainSessionScreen, in pairing: (Int, Int), delay: Int) {
        guard let marker = live[id] else { return }
        marker.connection = .reconnecting
        if let key = pending.first(where: { $0.id == id })?.key { traces[key]?.reconnected() }
        Task { [weak self, attempt = marker.attempt] in
            try? await Task.sleep(for: .seconds(delay))
            guard let self, isCurrentAttempt(id, marker: marker, attempt: attempt, in: pairing) else { return }
            await refreshConversation?()
            guard isCurrentAttempt(id, marker: marker, attempt: attempt, in: pairing) else { return }
            await deliver(id, screen: screen, in: pairing, delay: min(delay + delay, Self.retryLimitSeconds))
        }
    }

    private func deliver(
        _ id: UUID, screen: MainSessionScreen, in pairing: (Int, Int), delay: Int = 1,
        press: MainSessionRequest.Press? = nil
    ) async {
        if pairing == currentPairing, let ask = pending.first(where: { $0.id == id }), ask.phase == .sending,
            !flying.contains(id), isHeldByStop(ask)
        {
            update(id) { $0.phase = .waiting }
            save()
        }
        guard pairing == currentPairing, !isStopping(id), let e = pending.first(where: { $0.id == id }),
            e.pressId == press?.id, e.phase == .sending || e.phase == .waiting, !isHeldByStop(e),
            flying.insert(id).inserted
        else {
            // An attempt already on its way ends the wait itself.
            if !flying.contains(id) { endTappedWaits(id) }
            return
        }
        var holdsFlight = true
        defer {
            if holdsFlight { flying.remove(id) }
            // Asked again meanwhile, that attempt ends the wait.
            if !flying.contains(id) { endTappedWaits(id) }
        }
        update(id) { $0.phase = .sending }
        if traces[e.key] == nil { traces[e.key] = AskTrace(began: now(), isRestored: true) }
        traces[e.key]?.tried()
        let answer: LiveAnswer = live[id] ?? LiveAnswer()
        if live[id] == nil { live[id] = answer }
        answer.attempt += 1
        if answer.connection != nil { answer.connection = .reconnecting }
        let (lines, feed) = AsyncStream.makeStream(of: Data.self)
        // Each attempt replays this key's ordered lines from zero. Rejoin at the last drawn line.
        let drawing = Task {
            var position: Int = 0
            for await data in lines {
                guard pairing == currentPairing, live[id] === answer else { break }
                guard let line = MainSessionLine(data) else { continue }
                if case .status(.received) = line { await confirmTapped(id) }
                // Cold replay can send just the identity and the saved answer, without the original prefix.
                if case .thinking(let entry?) = line { update(id) { $0.entry = entry } }
                position += 1
                if answer.connection != nil, position >= answer.lineCount { answer.connection = nil }
                guard position > answer.lineCount else { continue }
                answer.lineCount = position
                traces[e.key]?.saw(line, at: now())
                apply(line, to: answer, id: id)
                if answer.hasStreamedContent { answerBegan(answer, id: id) }
            }
        }
        // His screen when he wrote them: the setup interview's words stay the interview's, whatever screen sends them.
        let sent = press == nil ? changes : []
        let hadMaybeLeft = e.mayHaveGone == true
        update(id) { $0.mayHaveGone = true }
        save()
        let outcome: Result<MainSessionResult, MCPError>
        do {
            let text = try await api.askLife(
                press.map { MainSessionRequest.press($0, screen: screen) }
                    ?? .ask(
                        e.words, files: e.files ?? [], screen: e.screen ?? screen, tap: e.tap == true,
                        input: e.input, wroteAt: e.at,
                        phoneChanges: sent, matter: e.matter, continues: e.continues, wakeStart: e.wakeStart,
                        speechStart: e.speechStart, byTap: e.byTap == true, closed: e.closed == true,
                        isPartlyUnconfirmed: e.isPartlyUnconfirmed == true,
                        fromNotification: e.isFromNotification),
                answerKey: e.key
            ) { feed.yield($0) }
            outcome = .success(MainSessionResult(text))
        } catch {
            outcome = .failure(.of(error))
        }
        feed.finish()
        await drawing.value
        // Another Life paired while this ask ran: apply zero acts, mutate nothing, and never overwrite the new cache.
        guard pairing == currentPairing, live[id] === answer else { return }
        if press != nil {
            guard case .success(.reply) = outcome else {
                live[id] = nil
                endTrace(e.key, .failed)
                flying.remove(id)
                holdsFlight = false
                await refreshConversation?()
                return
            }
        }
        let isStopped = owedStops[id]?.isConfirmed == true
        let mayHaveLeft = hadMaybeLeft || answer.lineCount > 0
        var closedTap: ThreadNotification.TappedAnswer?
        switch outcome {
        case let .success(.reply(number, replyEntry, text, refs, reaction, acts)):
            // One with no words of its own was answered on another message of his.
            if !text.isEmpty || replyEntry != nil { update(id) { $0.replyEntry = text.isEmpty ? replyEntry : nil } }
            if !text.isEmpty { answerBegan(answer, id: id) }
            if pending.first(where: { $0.id == id })?.replyEntry == nil {
                latestLandedAnswer = id
                completedReply()
            }
            // Life has the changes this ask carried; one noted while it ran goes with the next.
            changes.removeAll(where: sent.contains)
            update(id) { item in
                (item.phase, item.entry, item.answer, item.refs, item.memoryReceipt) = (
                    .answered, number, text, refs, MemoryReceipt(acts: acts)
                )
                item.answeredAt = now()
                item.lifeReaction = reaction ?? item.lifeReaction
                item.mayHaveGone = nil
            }
            if acts.contains(.liveVoice) {
                onLiveVoiceAct?(number)
            }
            if press != nil || refs.contains(where: { $0.hasPrefix("dec_") }) || text.contains("life:dec_") {
                Task { [weak self] in await self?.refreshConversation?() }
            }
            if let wake = e.wakeStart {
                heyLife.delivered(
                    entry: number, localKey: e.key, wakeStart: wake, answer: text, error: nil, canContinue: false)
            }
        case .success(.working), .failure(.cancelled), .failure(.unreachable), .failure(.timedOut),
            .failure(.streamDropped), .success(.error(_, _, .agentServiceUnreachable, _)):
            if isStopped {
                update(id) { $0.phase = .stopped }
            } else if !isStopping(id) {
                reconnect(id, screen: screen, in: pairing, delay: delay)
            }
        case .failure(.offline) where !isStopped && mayHaveLeft:
            // Already received or cut on an earlier try. The network observer resumes this row with its original key.
            answer.connection = .offline
        case .failure(.offline):
            update(id) {
                $0.phase = isStopping(id) ? .stopped : .waiting
                $0.mayHaveGone = mayHaveLeft ? true : nil
            }
        case .success(.error(_, let number?, .wakeAlreadyAsked, _)) where e.wakeStart != nil && isStopping(id):
            // His Stop has that wake too: his words stay here, stopped, in place of its entry's own row.
            update(id) { ($0.phase, $0.entry, $0.mayHaveGone) = (.stopped, number, nil) }
        case .success(.error(_, let number?, .wakeAlreadyAsked, _)) where e.wakeStart != nil:
            // Life already has this wake (its spoken ask, or an earlier tap): that entry's own row shows it, and his
            // ask follows that entry on every surface.
            pending.removeAll { $0.id == id }
            if let wake = e.wakeStart { heyLife.answering(entry: number, wakeStart: wake, localKey: e.key) }
        case .success(.error(let what, let number?, .wakeDismissed, _)) where e.wakeStart != nil:
            // Fast wake intent screening dismissed this ask quietly (spoken cancel or no request): drop the local
            // pending bubble (avoiding flashing his words or an error haptic) and surface the calm outcome on the ask.
            pending.removeAll { $0.id == id }
            if let wake = e.wakeStart {
                heyLife.delivered(
                    entry: number, localKey: e.key, wakeStart: wake, answer: nil, error: what, canContinue: false)
            }
            Task { [weak self] in await self?.refreshConversation?() }
        case .success(.error(_, _, .questionClosed, _)) where e.isFromNotification:
            // The one refusal that drops the ask: kept, the chat would show the question answered by words Life never
            // took.
            closedTap = e.tapped
            endTrace(e.key, .failed, reason: .code(.questionClosed))
            pending.removeAll { $0.id == id }
        case .success(.error(let what, let number, let code, let action)):
            update(id) {
                ($0.phase, $0.why, $0.code, $0.entry, $0.failureAction) = (
                    isStopped || what == Self.serverStoppedMessage ? .stopped : .failed, what, code, number, action
                )
                $0.isRefused = number == nil ? true : nil
                $0.mayHaveGone = nil
            }
        case .failure where isStopping(id) && mayHaveLeft && !isStopped:
            // An earlier try may be with Life: only its answer to the Stop ends this.
            break
        case .failure(let failure):
            // Refused arguments: the phone's own words, never Life's technical why.
            let why =
                if case .invalidArguments = failure {
                    "Life couldn’t accept this message. Check the text and attachments, then try again."
                } else { failure.reason }
            update(id) {
                ($0.phase, $0.why, $0.code, $0.failureAction) = (.failed, why, nil, nil)
                $0.mayHaveGone = mayHaveLeft ? true : nil
            }
        }
        if pending.first(where: { $0.id == id })?.phase == .failed { asksFailed += 1 }
        if !pending.contains(where: { $0.id == id && $0.phase == .sending }) {
            live[id] = nil
            owedStops[id] = nil
        }
        endTrace(ofDelivered: id, outcome)
        save()
        if let closedTap {
            await sayOfTappedAnswer?(closedTap, .closed)
        } else if !isStopped, let tap = tapsAsked[id] ?? e.tapped,
            case .success(.error(_, _, let code, _)) = outcome, code != .agentServiceUnreachable
        {
            tapsAsked[id] = nil
            update(id) { $0.tapped = nil }
            save()
            // He can ask again while the notification is replaced.
            flying.remove(id)
            holdsFlight = false
            await sayOfTappedAnswer?(tap, .failed)
        } else if Self.isHeld(outcome) {
            await confirmTapped(id)
        }
    }

    /// Ends the trace of an ask its call settled; one still sending or waiting goes on.
    private func endTrace(ofDelivered id: UUID, _ result: Result<MainSessionResult, MCPError>) {
        guard let ask = pending.first(where: { $0.id == id }) else { return }
        switch ask.phase {
        case .answered:
            isLiveCompacting = false
            endTrace(ask.key, ask.replyEntry == nil ? .replied : .steered)
        case .stopped:
            isLiveCompacting = false
            endTrace(ask.key, .stopped)
        case .failed:
            isLiveCompacting = false
            switch result {
            case .failure(let error): endTrace(ask.key, .failed, reason: .call(error))
            case .success(.error(_, _, let code, _)): endTrace(ask.key, .failed, reason: .code(code))
            case .success: endTrace(ask.key, .failed)
            }
        case .sending, .waiting: break
        }
    }

    /// The one place an ask's trace ends: it leaves the book first, so a key is told once.
    private func endTrace(_ key: String, _ outcome: AskTrace.Outcome, reason: AskTrace.Reason? = nil) {
        guard let trace = traces.removeValue(forKey: key) else { return }
        traceAsk(trace.fields(key: key, outcome, reason: reason, at: now()))
    }

    /// Whether the "Hey Life" ask he was following just got its answer. One he sent from this phone is counted by its
    /// own row (`answerBegan`, `adopt`).
    private func hasNewSpokenAnswer(since old: SpokenAskState?) -> Bool {
        guard let ask = heyLife.shown, ask.id == old?.id, case .answered(let entry, _) = ask.phase else { return false }
        if case .answered(entry, _) = old?.phase { return false }
        // A noise can reopen listening and fall back to the same answer: once per entry.
        guard !countedSpokenAnswers.contains(entry) else { return false }
        countedSpokenAnswers.insert(entry)
        let key = wire.first { $0.id == entry }?.askKey
        return rowIDs[entry] == nil && !pending.contains { $0.entry == entry || $0.key == key }
    }

    private func answerBegan(_ answer: LiveAnswer, id: UUID) {
        guard !answer.hasBegun else { return }
        answer.hasBegun = true
        answersBegun += 1
    }

    private func apply(_ line: MainSessionLine, to answer: LiveAnswer, id: UUID) {
        if !isAtBottom { keepsBottomOnGrowth = false }
        switch line {
        case .status(let stage):
            if answer.progress == .sending || answer.progress == .received { answer.progress = stage }
        case .thinking: (answer.progress, answer.step) = (.thinking, nil)
        case .compacting(let active):
            isLiveCompacting = active
        case .step(let verb, let what):
            // A new tool step clears any unfinished visual-loading slot and starts a fresh answer generation
            // (matching the server's reset of final answer parts when a new tool runs).
            if answer.parts.last?.isVisualLoading == true { answer.parts.removeLast() }
            answer.currentGenerationStart = answer.parts.count
            (answer.progress, answer.step, answer.isPastStep) = (
                .thinking, .init(verb: verb, what: what), true
            )
        case .words(let text):
            guard !text.isEmpty else { return }
            let isWhitespaceOnly = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            // Preserve a pending visual-loading slot across whitespace-only chunks (e.g., blank line between
            // `life:visual:loading` and the opening fence); non-whitespace words mean server validation emitted
            // plain fallback instead of a block, so remove the pending slot and start a fresh `.words` part
            // rather than splicing into the prior `.words` part (which would re-fade settled intro words).
            var droppedVisualLoading = false
            if answer.parts.last?.isVisualLoading == true {
                if isWhitespaceOnly { return }
                answer.parts.removeLast()
                droppedVisualLoading = true
            }
            let startsRun: Bool = (answer.isPastStep && answer.words.last?.isEmpty == false) || droppedVisualLoading
            if answer.words.isEmpty || startsRun { answer.words.append("") }
            (answer.isPastStep, answer.step) = (false, nil)
            answer.words[answer.words.count - 1] += text
            if !startsRun, case .words(let existing) = answer.parts.last {
                answer.parts[answer.parts.count - 1] = .words(existing + text)
            } else if !isWhitespaceOnly {
                answer.parts.append(.words(text))
            }
        case .blockLoading(let type):
            if type == "visual", answer.parts.last?.isVisualLoading != true {
                answer.step = nil
                answer.parts.append(.visualLoading(""))
            }
        case .blockDelta(let type, let html):
            guard type == "visual", !html.isEmpty else { return }
            answer.step = nil
            if case .visualLoading(let existing) = answer.parts.last {
                if existing.utf8.count + html.utf8.count <= 64_000 {
                    answer.parts[answer.parts.count - 1] = .visualLoading(existing + html)
                }
            } else if html.utf8.count <= 64_000 {
                answer.parts.append(.visualLoading(html))
            }
        case .block(let block):
            answer.words.append("")
            if let block {
                if case .visual = block, let idx = answer.parts.lastIndex(where: \.isVisualLoading) {
                    answer.parts[idx] = .block(block)
                } else {
                    if answer.parts.last?.isVisualLoading == true { answer.parts.removeLast() }
                    answer.parts.append(.block(block))
                }
            } else if answer.parts.last?.isVisualLoading == true {
                answer.parts.removeLast()
            }
        case .reaction(let emoji): update(id) { $0.lifeReaction = emoji }
        // One check per card: a replayed line keeps the row where it is.
        case .faceID(let ref, let cardVersion) where answer.faceID?.ref != ref:
            answer.faceID = InlineFaceID(ref: ref, cardVersion: cardVersion)
        case .faceID: break
        }
    }

    private func update(_ id: UUID, _ change: (inout ThreadEntry) -> Void) {
        guard let at = pending.firstIndex(where: { $0.id == id }) else { return }
        change(&pending[at])
        // He stopped it: its notification has nothing left to ask him to do.
        if pending[at].phase == .stopped, let tap = pending[at].tapped {
            pending[at].tapped = nil
            Task { await sayOfTappedAnswer?(tap, .stopped) }
        }
        // A tapped wake's words not on their way: every surface says what his row says, never Life answering.
        if let wake = pending[at].wakeStart {
            let row = pending[at]
            let held: String? =
                switch row.phase {
                case .sending, .answered: nil
                case .waiting: "Waiting for a connection"
                case .failed: row.failure
                case .stopped: "Stopped"  // GlanceCopy.stopped, outside the Kit
                }
            heyLife.sendHeld(held, wakeStart: wake, localKey: row.key)
        }
    }

    private func save() {
        restoreIfNeeded()
        guard cache == nil || restored else { return }
        guard !suppressesDiskCache() else { return }
        // Trim only what is persisted to disk; in-memory scrolled-back history and stable row IDs stay intact for the
        // current session so pagination never loses loaded turns when a save fires.
        if pending.count > Self.kept { pending = Array(pending.suffix(Self.kept)) }
        let keptWire: [ThreadWireEntry]
        if wire.count > Self.kept {
            var trimmed: [ThreadWireEntry] = Array(wire.suffix(Self.kept))
            if let pinned: Int = pinnedEntryID {
                let keptIDs: Set<Int> = Set(trimmed.map(\.id))
                let extra: [ThreadWireEntry] =
                    wire.filter { ($0.id == pinned || $0.follows == pinned) && !keptIDs.contains($0.id) }
                if !extra.isEmpty { trimmed = (extra + trimmed).sorted { $0.at < $1.at } }
            }
            keptWire = trimmed
        } else {
            keptWire = wire
        }
        let held: Set<Int> = Set(keptWire.map(\.id))
        let keptRowIDs: [Int: UUID] = rowIDs.filter { held.contains($0.key) }
        let keptRowInputs: [Int: MainSessionRequest.Input] = rowInputs.filter { held.contains($0.key) }
        guard let cache else { return }
        let kept = Kept(
            pending: pending.filter { $0.pressId == nil }, wire: keptWire, changes: changes, known: known,
            read: keptRead?.text,
            readAt: keptRead?.at, rowIDs: keptRowIDs, rowInputs: keptRowInputs, deletedIDs: deletedIDs.sorted(),
            deletedKeys: deletedKeys.sorted(),
            pendingWakeCancels: pendingWakeCancels.isEmpty
                ? nil
                : pendingWakeCancels.map { PendingWakeCancel(cancel: $0.key, at: $0.value) },
            readThrough: readThrough,
            notificationStops: notificationStops.isEmpty ? nil : notificationStops,
            owedStops: owedStops.isEmpty ? nil : owedStops,
            queuedAsks: queuedAsks.isEmpty ? nil : queuedAsks
        )
        // Encode and write off the main actor, one save after another so an older one never lands last;
        // the gate drops a save that `startOver()` cleared.
        let gate: ReadCache.WriteGate = cache.writeGate()
        let previous: Task<Void, Never>? = writing
        writing = Task {
            await previous?.value
            await kept.write(key: Self.key, gate: gate)
        }
    }

    /// Waits until every save made so far is on disk.
    public func savesWritten() async { await writing?.value }
}

extension LifeThread.Kept {
    /// Encodes and writes off the main actor.
    @concurrent fileprivate func write(key: String, gate: ReadCache.WriteGate) async {
        let data: Data
        do {
            data = try JSONEncoder().encode(self)
        } catch {
            return
        }
        await gate.store(String(decoding: data, as: UTF8.self), key: key)
    }

    /// A kept change whose key this build no longer has (a setting removed) is dropped, never the whole cache.
    private struct Known: Decodable {
        let change: PhoneChange?
        init(from decoder: any Decoder) { change = try? PhoneChange(from: decoder) }
    }

    internal init(from decoder: any Decoder) throws {
        let container: KeyedDecodingContainer<CodingKeys> = try decoder.container(keyedBy: CodingKeys.self)
        pending = try container.decode([ThreadEntry].self, forKey: .pending)
        wire = try container.decode([ThreadWireEntry].self, forKey: .wire)
        changes = try container.decodeIfPresent([Known].self, forKey: .changes)?.compactMap(\.change)
        // Last states only: one with a key this build dropped is forgotten whole, and each is noted again.
        known = try? container.decodeIfPresent([PhoneChange.Key: PhoneChange.Value].self, forKey: .known)
        read = try container.decodeIfPresent(String.self, forKey: .read)
        readAt = try container.decodeIfPresent(Date.self, forKey: .readAt)
        rowIDs = try container.decodeIfPresent([Int: UUID].self, forKey: .rowIDs)
        rowInputs = try container.decodeIfPresent([Int: MainSessionRequest.Input].self, forKey: .rowInputs)
        deletedIDs = try container.decodeIfPresent([Int].self, forKey: .deletedIDs)
        deletedKeys = try container.decodeIfPresent([String].self, forKey: .deletedKeys)
        pendingWakeCancels = try? container.decodeIfPresent(
            [LifeThread.PendingWakeCancel].self, forKey: .pendingWakeCancels)
        readThrough = try container.decodeIfPresent(Date.self, forKey: .readThrough)
        notificationStops = try container.decodeIfPresent(
            Set<LifeThread.NotificationStop>.self, forKey: .notificationStops)
        owedStops = try container.decodeIfPresent([UUID: LifeThread.OwedStop].self, forKey: .owedStops)
        queuedAsks = try? container.decodeIfPresent([LifeThread.QueuedAsk].self, forKey: .queuedAsks)
    }
}
