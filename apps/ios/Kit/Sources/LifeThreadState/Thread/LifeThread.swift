import Wire
import LifeReadState
import LifeTransport
import LifeWire
import Foundation
import Observation

/// One exchange of the thread: his words and Life's answer to them, with a reaction each way. Life's own record of it
/// (`read_life_conversation`'s entries) is the source; the phone holds an entry itself only until a read holds it: his ask under way,
/// waiting to go, failed or stopped, and an answer taken before the next read.
public struct ThreadEntry: Identifiable, Equatable, Sendable, Codable {
    public enum Phase: String, Sendable, Codable {
        /// Sent, no answer yet (it may be waiting its turn behind another ask).
        case sending
        /// Not sent: no Mac or no internet. Goes as it was when it can.
        case waiting
        case answered
        /// Life didn't answer (`why`); a tap on his question asks again.
        case failed
        /// He pressed Stop while it ran.
        case stopped
    }

    public let id: UUID
    public let at: Date
    public var timeZone: String?
    public let words: String
    /// The photos and files that went with his words, in his order.
    public var files: [ThreadFile]?
    /// The key that makes a retry ask once.
    public var key: String
    public var phase: Phase
    /// Life's number for this entry once it answered: what a reaction names.
    public var entry: Int?
    /// Life's answer: Markdown, with its blocks fenced (`AnswerPart.parts`), every one checked by Life before it is sent.
    public var answer: String?
    public var refs: [String] = []
    /// Life's reaction to his words, and his to Life's answer.
    public var lifeReaction: String?
    public var ownerReaction: String?
    /// His words were a tap on a quick edit (a draft's chip): `edit:tap`, not `edit:words`.
    public var tap: Bool?
    /// The matter whose conversation his words are in: told to its worker, never the main session.
    public var matter: String?
    public var why: String?
    /// What `why` is, when the phone says it in its own words.
    public var code: MainSessionErrorCode?
    /// His screen when he wrote it: a late send or a retry carries it, and the setup interview's words keep its tab; nil in
    /// an entry saved before this was kept.
    public var screen: MainSessionScreen?
    /// Why it failed, in plain words: the server's own line names settings and ports, so the ones it marks with a
    /// `code` are said as he would.
    public var failure: String {
        switch code {
        case .agentServiceOff: return "Life’s agents are off, so nothing can answer yet."
        case .agentServiceUnreachable: return "Life’s agents did not answer. Try again in a moment."
        case .unknown, nil: return why.flatMap { $0.isEmpty ? nil : $0 } ?? "I couldn’t answer that."
        }
    }
    /// The entry of his ask this one is a late reply to (an agent's), from Life's record.
    public var follows: Int?
    /// Work handed on from it, and every reaction on it, from Life's record.
    public var handed: [ThreadWireEntry.Handed]?
    public var reactions: [ThreadWireEntry.Reaction]?
}

/// What the session is doing for one ask as it streams: the step it is on, and the answer so far. Its own observable
/// object: a streamed word redraws the row reading it, never every row reading `LifeThread.live`.
@preconcurrency
@MainActor @Observable
public final class LiveAnswer {
    public struct Step: Equatable, Sendable {
        public let verb, what: String
    }
    /// Where his ask stands, as Life said it: never "thinking" before something thinks (his word of 4 Dec 2026).
    public enum Stage: Equatable, Sendable {
        /// On its way to Life: nothing heard back yet.
        case sending
        /// Life holds it.
        case received
        /// It waits for his last ask to finish.
        case queued
        case thinking
    }
    public var stage = Stage.sending
    public var step: Step?
    /// The answer's words so far, a run per stretch between its blocks. A streamed block can still be withdrawn or
    /// replaced, so blocks show only in the settled answer.
    public var words: [String] = []
    /// A step came after these words, so they were not the answer: they stay on screen until the next words replace
    /// them, so the answer never blinks out and in again.
    public var isPastStep = false

    public init() {}
}

/// His one conversation with Life's main session (`ask_life`). He sends words; the session streams its steps and
/// its answer, and the call ends on the answer. An ask sent while another runs waits its turn on the Mac. Nothing here
/// acts for him: his words are only words, and a reaction starts no turn; a setting Life changed on his words is
/// reflected by `completedReply`, once, when a live or replayed answer lands.
@preconcurrency
@MainActor @Observable
public final class LifeThread {
    public var scroll = ThreadScroll()
    /// The current sitting's opening screen, persisted across launches so a relaunch follows the 5-minute rule.
    public private(set) var opening: OpeningScreen { didSet { invalidateTimeline() } }

    /// The answer that just arrived on this phone (the app reads the design and asks again). A history read or restored
    /// cache never sets it.
    public private(set) var latestLandedAnswer: UUID?
    /// By entry: what the session is doing for each ask under way. Changes only as an ask starts or ends; its streaming
    /// changes its own `LiveAnswer`.
    public private(set) var live: [UUID: LiveAnswer] = [:]
    /// Every completed reply, including a replay with no acts; never a history read or failed answer.
    @ObservationIgnored public var completedReply: () -> Void = {}

    private let api: any LifeAPI
    private let cache: ReadCache?
    private let generation: PairingGeneration
    private let now: @Sendable () -> Date
    /// Bumped on `startOver()` alongside `generation` so standalone thread resets fence in-flight replies too.
    private var epoch = 0
    private var currentPairing: (Int, Int) { (generation.current, epoch) }
    private var stopped: Set<UUID> = []
    /// Entries with a call under way: one call each, so a repeat never sends the same ask twice.
    private var flying: Set<UUID> = []
    /// Pairing running `sendWaiting`, so overlapping foreground and reconnect flushes stay strictly in order.
    private var sendingWaitingPairing: (Int, Int)?
    /// His asks Life's record does not hold yet (or that its read cannot show): under way, waiting, failed, stopped, and an
    /// answer taken before the next read.
    private var pending: [ThreadEntry] { didSet { invalidateTimeline() } }
    /// Life's record of the thread as last read, and what it held before that window (older entries stay as they were).
    private var wire: [ThreadWireEntry] { didSet { invalidateTimeline() } }
    /// His reactions given since the last read, by entry: shown until Life's record says them.
    private var reacted: [Int: String] = [:] { didSet { invalidateTimeline() } }
    /// Failed entries of Life's record asked again as new asks: the old one is no longer shown.
    private var retried: Set<Int> = [] { didSet { invalidateTimeline() } }
    /// The phone's own row id of an answer a read adopted, by Life's number: the row keeps its identity (a note typed in
    /// it, the scroll following it) when Life's record takes it over.
    private var rowIDs: [Int: UUID] { didSet { invalidateTimeline() } }
    /// What changed on his phone since his last ask answered: one per key, the latest, sent with his next words.
    private var changes: [PhoneChange]
    /// The last state seen of each permission: a change is noted only when it differs; never shown.
    private var known: [PhoneChange.Key: PhoneChange.Value]
    /// The newest `read_life_conversation` as Life sent it, and when it was asked: a cold start with no Mac in reach shows its asks
    /// (`ThreadRequests`), and its text is kept as it came, so it reads across wire changes.
    public private(set) var keptRead: (text: String, at: Date)?
    private static let key = "thread"
    private static let kept = 300

    /// What the cache keeps: only a copy of what is above.
    fileprivate struct Kept: Codable {
        var pending: [ThreadEntry]
        var wire: [ThreadWireEntry]
        var changes: [PhoneChange]?
        var known: [PhoneChange.Key: PhoneChange.Value]?
        var read: String?
        var readAt: Date?
        var opening: OpeningScreen?
        var rowIDs: [Int: UUID]?
    }

    @preconcurrency
    public init(
        api: any LifeAPI, cache: ReadCache? = nil, generation: PairingGeneration = PairingGeneration(),
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        (self.api, self.cache, self.generation, self.now) = (api, cache, generation, now)
        let text = cache?.load(Self.key).map { Data($0.text.utf8) }
        let saved = text.flatMap { try? JSONDecoder.json().decode(Kept.self, from: $0) }
        // A call under way when the app closed is gone: its words go again under their key, so Life asks once.
        pending = (saved?.pending ?? []).map {
            var e = $0; if e.phase == .sending { e.phase = .waiting }; return e
        }
        wire = saved?.wire ?? []
        changes = saved?.changes ?? []
        known = saved?.known ?? [:]
        rowIDs = saved?.rowIDs ?? [:]
        if let read = saved?.read, let at = saved?.readAt { keptRead = (read, at) }
        opening = saved?.opening?.acrossLaunch(at: now()) ?? OpeningScreen()
    }

    /// Another Life: nothing of the last one's conversation stays.
    public func startOver() {
        epoch += 1
        (pending, wire, reacted, live, stopped, retried, changes, known, rowIDs) = (
            [], [], [:], [:], [], [], [], [:], [:]
        )
        scroll = ThreadScroll()
        opening = OpeningScreen()
        latestLandedAnswer = nil
        keptRead = nil
        cache?.clear()
    }

    private func updateOpening<T>(_ change: (inout OpeningScreen) -> T) -> T {
        let before = opening
        let result = change(&opening)
        if opening != before { save() }
        return result
    }

    /// The app left the foreground: keeps the first leave time across launches for the 5-minute rule.
    public func left() { updateOpening { $0.left(at: now()) } }

    /// Unfolds the rest of `part`'s asks and keeps it across a short relaunch.
    public func showMore(_ part: OpeningPart) { updateOpening { $0.showMore(part) } }

    /// The app is in front again: true when the screen opened clean (first launch, or after `cleanAfter` away).
    @discardableResult
    public func came() -> Bool { updateOpening { $0.came(at: now()) } }

    /// Feeds a read of the thread to the opening screen and saves if it changed.
    public func takeOpening(_ read: ThreadRead, at now: Date) { updateOpening { $0.take(read, at: now) } }

    /// Show earlier: reveals one more local day and keeps it across a short relaunch.
    public func showEarlier(of dates: [(at: Date, zone: String?)], calendar: Calendar) {
        updateOpening { $0.showEarlier(of: dates, calendar: calendar) }
    }

    /// Reveals a quoted question's hidden day and keeps it across a short relaunch.
    public func reveal(_ date: Date, calendar: Calendar) { updateOpening { $0.reveal(date, calendar: calendar) } }

    private var threadRevision: UInt64 = 0
    @ObservationIgnored private var entriesCache: [ThreadEntry]?
    @ObservationIgnored private var timelineCache: (Calendar, ThreadTimeline)?
    @ObservationIgnored private var lateCache: [Int: [ThreadEntry]]?
    @ObservationIgnored private var answerParts: [UUID: (String, [AnswerPart])] = [:]

    private func invalidateTimeline() {
        threadRevision &+= 1
        entriesCache = nil
        timelineCache = nil
        lateCache = nil
        answerParts = [:]
    }

    public func timeline(calendar: Calendar) -> ThreadTimeline {
        _ = threadRevision
        if let (heldCalendar, timeline) = timelineCache, heldCalendar == calendar { return timeline }
        let timeline = ThreadTimeline(
            entries: entries, lateReplies: lateReplies(to:), opening: opening, calendar: calendar)
        timelineCache = (calendar, timeline)
        return timeline
    }

    public func parts(of entry: ThreadEntry) -> [AnswerPart] {
        guard let answer = entry.answer else { return [] }
        if let (text, parts) = answerParts[entry.id], text == answer { return parts }
        let parts = AnswerPart.parts(of: answer)
        answerParts[entry.id] = (answer, parts)
        return parts
    }

    /// The thread, oldest first: Life's record, then his asks it does not hold yet. A late reply of an agent is not in it
    /// (`lateReplies`).
    public var entries: [ThreadEntry] {
        _ = threadRevision
        if let cached = entriesCache { return cached }
        let held = Set(pending.compactMap(\.entry))
        let record = wire.filter { w in
            w.follows == nil && !held.contains(w.id) && !retried.contains(w.id) && !pending.contains { isTheAsk($0, w) }
        }
        let entries = (record.map(entry(of:)) + pending).enumerated()
            .sorted { ($0.element.at, $0.offset) < ($1.element.at, $1.offset) }.map(\.element)
        entriesCache = entries
        return entries
    }

    /// The late replies of an agent to his ask `entry` (Life's number), oldest first.
    public func lateReplies(to entry: Int) -> [ThreadEntry] {
        if lateCache == nil {
            lateCache = wire.reduce(into: [:]) { cache, item in
                if let follows = item.follows { cache[follows, default: []].append(self.entry(of: item)) }
            }
        }
        return lateCache?[entry] ?? []
    }

    /// Life's record of the thread, as a read gave it: the entries in its window replace what the phone held there, older
    /// ones stay. An ask the phone held that the record now holds is the record's.
    public func adopt(_ read: [ThreadWireEntry], asked: Date? = nil) {
        let from = (asked ?? now()).addingTimeInterval(-Self.window)
        wire = (wire.filter { w in w.at < from && !read.contains { r in r.id == w.id } } + read)
            .sorted { $0.at < $1.at }
        let numbers = Set(read.map(\.id))
        for e in pending where e.phase == .answered {
            if let number = e.entry, numbers.contains(number) { rowIDs[number] = e.id }
        }
        pending.removeAll { $0.phase == .answered && $0.entry.map(numbers.contains) == true }
        for (number, emoji) in reacted where read.first(where: { $0.id == number }).flatMap(Self.ownerReaction) == emoji
        {
            reacted[number] = nil
        }
        save()
    }

    /// Keeps `read_life_conversation`'s text as Life sent it, asked at `at`.
    public func keep(read text: String, at: Date) {
        keptRead = (text, at)
        save()
    }

    /// The days one read of the thread holds (`PAGE_DAYS`, `host/life-thread.ts`), as seconds: older entries are the cache's.
    private static let window: TimeInterval = 3 * 86_400

    private func entry(of w: ThreadWireEntry) -> ThreadEntry {
        let tail = String(format: "%012d", w.id)
        var e = ThreadEntry(
            id: rowIDs[w.id] ?? UUID(uuidString: "00000000-0000-0000-0000-\(tail)") ?? UUID(), at: w.at,
            words: w.words ?? "", key: "",
            phase: w.error != nil ? .failed : w.answer == nil ? .sending : .answered)
        e.timeZone = w.timeZone
        e.entry = w.id
        e.answer = w.answer
        e.refs = w.refs
        e.lifeReaction = w.reactions.last { $0.by == "life" }?.with
        e.ownerReaction = reacted[w.id] ?? Self.ownerReaction(w)
        e.why = w.error
        e.files = w.files
        (e.follows, e.handed, e.reactions) = (w.follows, w.handed, w.reactions)
        return e
    }

    private static func ownerReaction(_ w: ThreadWireEntry) -> String? { w.reactions.last { $0.by == "owner" }?.with }

    /// Whether Life's record holds this ask of his, still unanswered: the same words, within a minute.
    private func isTheAsk(_ e: ThreadEntry, _ w: ThreadWireEntry) -> Bool {
        e.entry == nil && (w.words ?? "") == e.words && (w.files ?? []).map(\.id) == (e.files ?? []).map(\.id)
            && abs(w.at.timeIntervalSince(e.at)) < 60
    }

    /// Whether Life is answering something now.
    public var isWorking: Bool { entries.contains { $0.phase == .sending } }

    /// His words and the files Life already holds (`files`, uploaded), sent at once with what is on his screen. The call
    /// runs on; the entry shows its state. The sent entry's id; nil when nothing was taken: both empty, or files into a
    /// matter's conversation (it takes words only).
    @discardableResult public func ask(
        _ text: String, files: [ThreadFile] = [], screen: MainSessionScreen, tap: Bool = false, matter: String? = nil
    ) -> UUID? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !files.isEmpty, matter == nil || files.isEmpty else { return nil }
        var entry = ThreadEntry(
            id: UUID(), at: now(), timeZone: TimeZone.current.identifier, words: text, key: UUID().uuidString,
            phase: .sending)
        entry.tap = tap ? true : nil
        entry.files = files.isEmpty ? nil : files
        entry.matter = matter
        entry.screen = screen
        scroll.go(.follow(entry.id))
        pending.append(entry)
        save()
        let pairing = currentPairing
        Task { await deliver(entry.id, screen: screen, in: pairing) }
        return entry.id
    }

    /// "Tell Life about this": his words about the item `ref` called `title`, one of his normal turns, with that item as
    /// the screen's open one. On a matter (`matter`), his words as he wrote them, told by code to its worker; else, and
    /// whenever he attached files (a matter's conversation takes words only), "About <title>: <his words>", the title also in
    /// the screen so Life tells it from his words. The sent
    /// entry's id; nil when his words and files are empty.
    @discardableResult public func tell(
        about ref: String, titled title: String, matter: String? = nil, _ words: String, files: [ThreadFile] = []
    ) -> UUID? {
        let matter = files.isEmpty ? matter : nil
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        let said = matter != nil ? words : words.isEmpty ? "About \(title)" : "About \(title): \(words)"
        guard !words.isEmpty || !files.isEmpty else { return nil }
        return ask(
            said, files: files, screen: MainSessionScreen(open: ref, tab: "thread", title: title), matter: matter)
    }

    /// A change on his phone (a permission, a screen opened), kept for his next words: one per key, the latest.
    public func note(_ key: PhoneChange.Key, _ value: PhoneChange.Value) {
        changes.removeAll { $0.key == key }
        changes.append(PhoneChange(at: now(), key: key, value: value))
        save()
    }

    /// A permission's state as the phone read it: noted only when it differs from the last one seen; its first sight is
    /// only remembered.
    public func noteState(_ key: PhoneChange.Key, _ value: PhoneChange.Value) {
        guard known[key] != value else { return }
        if known.updateValue(value, forKey: key) == nil { save(); return }
        note(key, value)
    }

    /// His words that never reached Life, again, in order (the way back online).
    public func sendWaiting(screen: MainSessionScreen) async {
        let pairing = currentPairing
        guard sendingWaitingPairing.map({ $0 == pairing }) != true else { return }
        sendingWaitingPairing = pairing
        defer { if sendingWaitingPairing.map({ $0 == pairing }) == true { sendingWaitingPairing = nil } }
        for e in pending where e.phase == .waiting || (e.phase == .sending && !flying.contains(e.id)) {
            guard pairing == currentPairing else { return }
            await deliver(e.id, screen: screen, in: pairing)
        }
    }

    /// A tap on his question when Life couldn't answer: the same words, as a new ask.
    public func askAgain(_ id: UUID, screen: MainSessionScreen) {
        let pairing = currentPairing
        if let at = pending.firstIndex(where: { $0.id == id }), pending[at].phase == .failed {
            (pending[at].phase, pending[at].key, pending[at].why) = (.sending, UUID().uuidString, nil)
        } else if let old = entries.first(where: { $0.id == id }), old.phase == .failed, let number = old.entry,
            old.follows == nil
        {
            // A failed entry of Life's record: the same words, as a new ask.
            retried.insert(number)
            let retryID = UUID()
            var retry = ThreadEntry(
                id: retryID, at: now(), timeZone: TimeZone.current.identifier, words: old.words,
                key: UUID().uuidString, phase: .sending)
            (retry.files, retry.matter) = (old.files, old.matter)
            pending.append(retry)
            scroll.go(.follow(retryID))
            Task { await deliver(retryID, screen: screen, in: pairing) }
            save()
            return
        } else {
            return
        }
        scroll.go(.follow(id))
        save()
        Task { await deliver(id, screen: screen, in: pairing) }
    }

    /// His Stop: the ask Life is on ends; the asks queued after it still run.
    public func stop() async {
        let pairing = currentPairing
        guard let running = pending.first(where: { $0.phase == .sending && !stopped.contains($0.id) }) else { return }
        stopped.insert(running.id)
        guard pairing == currentPairing else { return }
        _ = try? await api.askMainSession(.stop, answerKey: running.key) { _ in }
    }

    /// His reaction to an answer (one emoji; the same again takes it off the screen only, Life keeps its copy).
    public func react(_ id: UUID, with emoji: String) async {
        let pairing = currentPairing
        guard let number = entries.first(where: { $0.id == id })?.entry else { return }
        reacted[number] = emoji
        update(id) { $0.ownerReaction = emoji }
        save()
        guard pairing == currentPairing else { return }
        _ = try? await api.askMainSession(.react(entry: number, with: emoji), answerKey: nil) { _ in }
    }

    /// His presence on the screen: the session is kept warm, so his first words start at once.
    public func keepWarm() async {
        _ = try? await api.askMainSession(.present, answerKey: nil) { _ in }
    }

    private func deliver(_ id: UUID, screen: MainSessionScreen, in pairing: (Int, Int)) async {
        guard pairing == currentPairing, let e = pending.first(where: { $0.id == id }), flying.insert(id).inserted
        else { return }
        defer { flying.remove(id) }
        update(id) { $0.phase = .sending }
        live[id] = LiveAnswer()
        let (lines, feed) = AsyncStream.makeStream(of: Data.self)
        // Lines are drawn in order, here, never from the call's own thread, and dropped if a new pairing started.
        let drawing = Task {
            for await data in lines {
                guard pairing == self.currentPairing else { break }
                if let line = MainSessionLine(data) { apply(line, to: id, in: pairing) }
            }
        }
        // His screen when he wrote them: the setup interview's words stay the interview's, whatever screen sends them.
        // A matter's words go to its worker alone: his phone's changes wait for his next ask of Life.
        let sent = e.matter == nil ? changes : []
        let outcome: Result<MainSessionResult, any Error>
        do {
            let text = try await api.askMainSession(
                .ask(
                    e.words, files: e.files ?? [], screen: e.screen ?? screen, tap: e.tap == true, wroteAt: e.at,
                    phoneChanges: sent, matter: e.matter),
                answerKey: e.key
            ) { feed.yield($0) }
            outcome = .success(MainSessionResult(text))
        } catch {
            outcome = .failure(error)
        }
        feed.finish()
        await drawing.value
        // Another Life paired while this ask ran: apply zero acts, mutate nothing, and never overwrite the new cache.
        guard pairing == currentPairing else { return }
        live[id] = nil
        let wasStopped = stopped.remove(id) != nil
        switch outcome {
        case .success(.reply(let number, let text, let refs, let reaction, _)):
            latestLandedAnswer = id
            completedReply()
            // Life has the changes this ask carried; one noted while it ran goes with the next.
            changes.removeAll(where: sent.contains)
            update(id) { e in
                (e.phase, e.entry, e.answer, e.refs) = (.answered, number, text, refs)
                e.lifeReaction = reaction ?? e.lifeReaction
            }
        case .success(.working): update(id) { $0.phase = .sending }
        case .success(.error(let what, let number, let code)):
            update(id) { e in
                (e.phase, e.why, e.code, e.entry) = (wasStopped ? .stopped : .failed, what, code, number)
            }
        case .failure(let error):
            switch MCPError.of(error) {
            // It may have gone: the same key goes with the same words, so Life asks once.
            case .cancelled, .offline, .unreachable, .timedOut, .streamDropped: update(id) { $0.phase = .waiting }
            case let failure: update(id) { ($0.phase, $0.why, $0.code) = (.failed, failure.reason, nil) }
            }
        }
        save()
    }

    private func apply(_ line: MainSessionLine, to id: UUID, in pairing: (Int, Int)) {
        guard pairing == currentPairing else { return }
        // Read once, never `live[id]?.x = …`, which writes `live` back and redraws every row.
        let l = live[id]
        switch line {
        case .status(let stage): l?.stage = stage
        case .thinking: l?.stage = .thinking
        case .step(let verb, let what):
            let l = l ?? LiveAnswer()
            if live[id] == nil { live[id] = l }
            (l.stage, l.step, l.isPastStep) = (.thinking, .init(verb: verb, what: what), true)
        case .words(let text):
            guard let l else { return }
            if l.isPastStep { (l.words, l.isPastStep) = ([], false) }
            if l.words.isEmpty { l.words = [""] }
            l.words[l.words.count - 1] += text
        case .block: l?.words.append("")
        case .reaction(let emoji): update(id) { $0.lifeReaction = emoji }
        }
    }

    private func update(_ id: UUID, _ change: (inout ThreadEntry) -> Void) {
        if let at = pending.firstIndex(where: { $0.id == id }) { change(&pending[at]) }
    }

    private func save() {
        pending = Array(pending.suffix(Self.kept))
        wire = Array(wire.suffix(Self.kept))
        let held = Set(wire.map(\.id))
        rowIDs = rowIDs.filter { held.contains($0.key) }
        if let data = try? JSONEncoder().encode(
            Kept(
                pending: pending, wire: wire, changes: changes, known: known, read: keptRead?.text,
                readAt: keptRead?.at, opening: opening, rowIDs: rowIDs
            ))
        {
            cache?.store(String(decoding: data, as: UTF8.self), key: Self.key)
        }
    }
}

extension LifeThread.Kept {
    /// A kept change whose key this build no longer has (a setting removed) is dropped, never the whole cache.
    private struct Known: Decodable {
        let change: PhoneChange?
        init(from decoder: any Decoder) { change = try? PhoneChange(from: decoder) }
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pending = try c.decode([ThreadEntry].self, forKey: .pending)
        wire = try c.decode([ThreadWireEntry].self, forKey: .wire)
        changes = try c.decodeIfPresent([Known].self, forKey: .changes)?.compactMap(\.change)
        // Last states only: one with a key this build dropped is forgotten whole, and each is noted again.
        known = (try? c.decodeIfPresent([PhoneChange.Key: PhoneChange.Value].self, forKey: .known))
        read = try c.decodeIfPresent(String.self, forKey: .read)
        readAt = try c.decodeIfPresent(Date.self, forKey: .readAt)
        opening = try c.decodeIfPresent(OpeningScreen.self, forKey: .opening)
        rowIDs = try c.decodeIfPresent([Int: UUID].self, forKey: .rowIDs)
    }
}
