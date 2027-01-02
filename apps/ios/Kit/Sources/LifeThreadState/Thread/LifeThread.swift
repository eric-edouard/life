import Glance
import LifeCache
import Wire
import LifeReadState
import LifeTransport
import LifeWire
import Foundation
import Observation

/// Life’s main conversation. Live and replayed replies apply settings once. Reactions start no turn.
@preconcurrency
@MainActor @Observable
public final class LifeThread {
    /// His Stop on a row, owed to Life until it says the ask is over.
    struct OwedStop: Codable, Sendable {
        var key: String
        /// When he tapped it.
        var at: Date
        /// Life took it: only the row's end is still to be read.
        var isConfirmed = false
    }
    /// Exact error line the server stores when an owner Stop ended the turn (`main-turn-end.ts` `STOPPED`).
    static let serverStoppedMessage = "You stopped this."
    /// The Stops he tapped, by row, on disk until each ask ends: a row here is never sent again, and never shown stopped
    /// before Life says so.
    /// A notification names its push before a paired read can supply the ask key.
    struct NotificationStop: Codable, Hashable, Sendable {
        let push: String
        let shown: Int?
        let origin: URL
        let client: String?
    }
    var notificationStops: Set<NotificationStop> = []
    var owedStops: [UUID: OwedStop] = [:]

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
    public internal(set) var readThrough: Date?
    /// Life's words he hasn't read, while they start above what he sees; drives the pill that takes him there.
    public var unreadAbove: ThreadTimeline.Unread?
    /// The same, while they start below what he sees.
    public var unreadBelow: ThreadTimeline.Unread?
    struct PendingWakeCancel: Codable, Sendable {
        var cancel: HeyLifeCancel
        var at: Date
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
    enum ExchangeReveal { case entry(Int), latest }
    static let key = "thread"
    static let kept = 300
    static let retryLimitSeconds: Int = 30
    var deletedIDs: Set<Int> = []
    var deletedKeys: Set<String> = []
    @ObservationIgnored public var evictFile: (ThreadFile) -> Void = { _ in }

    /// His "Hey Life" asks, from each on-device wake to Life's answer or why none came (`SpokenAsks`).
    public internal(set) var heyLife = SpokenAsks() {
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
    @ObservationIgnored var askedKey: String?
    @ObservationIgnored var toldAsked: AskedAsk?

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

    /// The ask that no longer says "Still listening", whatever its window says.
    var notStillListening: UUID?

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
    @ObservationIgnored var heyLifeChange: Task<Void, Never>?

    public var scroll = ThreadScroll()
    /// Whether `ThreadView` is currently scrolled to the bottom of the conversation.
    public var isAtBottom = true
    /// Whether `ThreadView` anchors `.sizeChanges` to `.bottom` (true at the bottom or while prepending earlier
    /// history above; false when new bottom content arrives while scrolled up).
    public var keepsBottomOnGrowth = true
    /// Independent backward pagination cursor, seeded from live reads and advanced by matching-pairing history page
    /// fetches (never derived from `wire.first`).
    public internal(set) var historyCursor: HistoryCursor?
    var seededHeadCursor: HistoryCursor?
    var contiguousHistoryIDs: Set<Int> = []
    var historyCursorGeneration: UInt64 = 0
    public internal(set) var hasAdvancedHistoryCursor = false
    public var hasEarlier: Bool { historyCursor != nil }
    public internal(set) var isLoadingEarlier = false
    /// Whether a tapped thread notification still awaits reveal.
    public var hasPendingExchangeReveal: Bool { exchangeReveal != nil }
    var exchangeReveal: ExchangeReveal?
    var pinnedEntryID: Int?
    /// The rings a newer entry took the place of, with their reminder: a notification of one opens where its row is now.
    @ObservationIgnored var movedRings: [Int: String] = [:]

    /// The answer just received on this phone. Restoring history never sets it.
    public internal(set) var latestLandedAnswer: UUID?
    /// How many asks he sent from this phone, asking again included. A "Hey Life" one isn't here: its own cue plays.
    public internal(set) var asksSent = 0
    /// How many answers to his asks began to show, each counted once: its first words, visual or block, or the whole of
    /// one that didn't stream (a "Hey Life" ask's, or one a read brought). A follow-up sharing an earlier ask's answer
    /// isn't one, nor is history.
    public internal(set) var answersBegun = 0
    /// How many of his asks from this phone failed; one he stopped isn't one.
    public internal(set) var asksFailed = 0
    /// Ephemeral predicted follow-up for the latest completed main-session reply.
    public internal(set) var promptSuggestion: ThreadRead.PromptSuggestion?
    /// Latest main-session status from `read_life_conversation` (provider, model, effort, context, cache, compaction).
    public internal(set) var mainSession: MainSessionStatus?
    /// Live compaction status streamed from an active turn (`MainSessionLine.compacting`).
    public internal(set) var isLiveCompacting = false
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
    var openQuestions: Set<Int> = []

    /// The newest ask on its way.
    @ObservationIgnored var delivery: Task<Void, Never>?
    /// Replaces the notification a tapped answer came from with where it stands. Set by the app.
    @ObservationIgnored public var sayOfTappedAnswer:
        (@MainActor (ThreadNotification.TappedAnswer, ThreadNotification.Standing) async -> Void)?
    /// Who waits, on a tapped answer, for Life to have it or for the attempt to end.
    @ObservationIgnored var tappedWaits: [UUID: [CheckedContinuation<Void, Never>]] = [:]
    /// The tap each ask carries for as long as this launch runs: an attempt already on its way took its row before the
    /// tap, and one Life confirmed no longer keeps it.
    @ObservationIgnored var tapsAsked: [UUID: ThreadNotification.TappedAnswer] = [:]
    /// The longest a tap waits: inside the background time iOS gives it.
    @ObservationIgnored var tappedLimit: Duration = .seconds(20)
    /// The answered or settled questions he opened again.
    var reopenedQuestions: [Int: Set<Int>] = [:]

    public internal(set) var queuedAsks: [QueuedAsk] = []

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
    public internal(set) var live: [UUID: LiveAnswer] = [:]
    /// Every completed local ask, including one recovered by key. Unrelated history never triggers this.
    @ObservationIgnored public var completedReply: () -> Void = {}
    /// One ask ended, with what the phone saw of it (`AskTrace.fields`): the app's `life.ask` event. Once for each ask's key.
    @ObservationIgnored public var traceAsk: ([String: String]) -> Void = { _ in }
    /// The asks under way, by key: Ask again keeps the row and takes a new key.
    @ObservationIgnored var traces: [String: AskTrace] = [:]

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

    let api: any LifeThreadAPI & RemindersLifeAPI
    let cache: ReadCache?
    private let generation: PairingGeneration
    let now: @Sendable () -> Date
    /// Bumped on `startOver()` alongside `generation` so standalone thread resets fence in-flight replies too.
    private var epoch = 0
    var currentPairing: (Int, Int) { (generation.current, epoch) }
    /// Wakes, or the rest of them, cancelled locally while offline/unreachable (`-> original cancel time`), retried on
    /// reconnect with the original cancellation timestamp so retries never widen the cancelled span.
    var pendingWakeCancels: [HeyLifeCancel: Date] = [:]
    /// Stops with a call under way, and the one task that tries again those that did not get through.
    var stopsFlying: Set<UUID> = []
    @ObservationIgnored var stopRetry: Task<Void, Never>?
    /// Entries with a call under way: one call each, so a repeat never sends the same ask twice.
    var flying: Set<UUID> = []
    /// Spoken answers' entries already counted in `answersBegun`.
    @ObservationIgnored var countedSpokenAnswers: Set<Int> = []
    /// Pairing running `sendWaiting`, so overlapping foreground and reconnect flushes stay strictly in order.
    var sendingWaitingPairing: (Int, Int)?
    var pending: [ThreadEntry] {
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
    var wire: [ThreadWireEntry] {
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
    var reacted: [Int: String] = [:] { didSet { invalidateTimeline() } }
    /// Failed entries of Life's record asked again as new asks: the old one is no longer shown.
    var retried: Set<Int> = [] { didSet { invalidateTimeline() } }
    /// Stable local row IDs preserve scroll and edits when the server adopts an answer.
    var rowIDs: [Int: UUID] { didSet { invalidateTimeline() } }
    var rowInputs: [Int: MainSessionRequest.Input] = [:]
    /// What changed on his phone since his last ask answered: one per key, the latest, sent with his next words.
    var changes: [PhoneChange]
    /// The last state seen of each permission: a change is noted only when it differs; never shown.
    var known: [PhoneChange.Key: PhoneChange.Value]
    /// Last raw conversation and request time, so offline launches retain the original asks.
    public internal(set) var keptRead: (text: String, at: Date)?
    @ObservationIgnored var restored = false
    /// The latest save on its way to disk; each waits for the one before.
    @ObservationIgnored var writing: Task<Void, Never>?

    @preconcurrency
    public init(
        api: any LifeThreadAPI & RemindersLifeAPI, cache: ReadCache? = nil,
        generation: PairingGeneration = PairingGeneration(),
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        (self.api, self.cache, self.generation, self.now) = (api, cache, generation, now)
        (pending, wire, changes, known, rowIDs, rowInputs) = ([], [], [], [:], [:], [:])
        restoreIfNeeded()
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

    private(set) var threadRevision: UInt64 = 0
    @ObservationIgnored private var entriesCache: [ThreadEntry]?
    @ObservationIgnored var timelineCache: (Calendar, Set<UUID>, [RequestThreadItem], ThreadTimeline)?
    @ObservationIgnored private var timelineCacheDismissed: Set<String> = []
    @ObservationIgnored private var timelineCacheReplaced: Set<String> = []
    @ObservationIgnored private var lateCache: [ThreadEntry]?
    @ObservationIgnored private var answerParts: [UUID: (String, [AnswerPart])] = [:]
    @ObservationIgnored private var historyFileIDs: Set<String>?
    @ObservationIgnored private var shownFilesCache: Set<String>?

    func invalidateTimeline() {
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

    func forgetDeleted() {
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
    static func files(_ his: [ThreadFile]?, answer: String?, live: [LivePart] = []) -> [ThreadFile] {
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

    /// The newest wake this phone posted. Kept apart from its ask, whose bubble he may dismiss.
    var awaitedWake: Date?
    /// The screen in front of him at the first wake of the "Hey Life" ask shown now, kept for its words however late they
    /// go. In memory alone: after a relaunch its words name no screen, never the one in front by then.
    var heyLifeScreen: (ask: UUID, screen: MainSessionScreen)?

    /// The ask whose end the away-from-thread toast already said (`SpokenAskState.isToasted`).
    public internal(set) var heyLifeEndToasted: UUID?

    /// Called synchronously when the owner cancels an active "Hey Life" wake so the app can abort in-flight verification.
    public var onCancelHeyLife: (@MainActor () -> Void)?

    /// His last confirmed wake and the newest entry then: its request arrives as an entry of its own, a moment later.
    @ObservationIgnored var confirmedWake: (at: Date, newest: Int)?

    @ObservationIgnored var lastPresence: (pairing: (Int, Int), at: Date)?

    /// The app was launched or came back from the background, and `opened` hasn't used it yet. Inactive and back
    /// (Control Center, a system prompt, the app switcher) is no opening.
    @ObservationIgnored var isOpening = true

    /// `scroll.moves` when he opened the app, while the message Life just said is being read.
    @ObservationIgnored var movesAtFirstMessage: Int?

    func update(_ id: UUID, _ change: (inout ThreadEntry) -> Void) {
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
}
