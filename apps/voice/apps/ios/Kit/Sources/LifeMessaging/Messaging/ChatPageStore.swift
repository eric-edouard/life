import LifeNavigation
import LifeReadState
import LifeTransport
import LifeWire
import Foundation
import Observation
import Wire

extension ChatMessage: RunItem {
    public var senderRef: String { fromMe ? "me" : sender?.ref ?? sender?.name ?? "" }
    public var isOwner: Bool { fromMe }
    /// The wire gives a chat message no zone: its day is the phone's.
    public var timeZone: String? { nil }

    /// How a chat page draws a message (§10.4).
    public struct Look: Sendable, Equatable {
        public enum Body: Sendable, Equatable {
            /// Its kind's bubble.
            case bubble
            /// Its sender deleted it for everyone (D12): its text kept, muted and small, under "deleted".
            case deletedByOthers
            /// His delete for me, drawn only while "Show hidden messages" is on: dimmed, under "Hidden in Life".
            case hidden
        }

        public let body: Body
        /// "Edited" after the time, its tap opening the versions (`read_message_versions`).
        public let isEdited: Bool
    }

    /// Its look on a page that shows hidden messages or not; nil: not drawn.
    public func look(showsHidden: Bool) -> Look? {
        if hidden { return showsHidden ? Look(body: .hidden, isEdited: false) : nil }
        if deleted != nil { return Look(body: .deletedByOthers, isEdited: false) }
        return Look(body: .bubble, isEdited: edited != nil)
    }
}

/// One chat page (`read_chat_page`), a chat or a person's chats merged: its pages from the newest or around a message,
/// earlier and later pages as he scrolls, kept with no cap while open and all but the newest dropped on close; read on
/// open, the one quiet write; the "Unread" divider; others' ticks and typing as the held poll moves them; his hidden
/// messages; its Life-only marks, tapped on its info sheet. It sends nothing.
@MainActor @Observable
public final class ChatPageStore {
    public let target: ChatPageTarget
    /// The latest read's answer: the head (`chat`), the draft. Its `messages` are only that read's.
    public private(set) var read = ReadState<ChatPage>() { didSet { rebuildDisplay() } }
    /// "Show hidden messages" (the info sheet): this open only, off on the next.
    public var showsHidden = false { didSet { rebuildDisplay() } }
    public private(set) var isReadingEarlier = false
    public private(set) var isReadingLater = false
    /// Life's quick suggestions for it (§7.2): read on open and on each `draft` change, never on a timer (Life makes
    /// them). Nil: none read; a merged page has none.
    public private(set) var suggestions: QuickSuggestions?
    /// A GIF's loop on the phone, by the page it shows on and its token: that page's own temp file (`PageTempFiles`).
    private var loops: [LoopKey: URL] = [:]
    /// The GIFs whose loop could not be read: their failure shows, not a spinner.
    private var unreadLoops: Set<LoopKey> = []
    private struct LoopKey: Hashable {
        let page: UUID
        let token: String
    }
    /// The ticks' bounds, per chat: the newest of his messages the other side read, and received (1:1 only).
    private var theirs: [ChatRef: MessageRef] = [:]
    private var delivered: [ChatRef: MessageRef] = [:]

    /// Oldest page first, each oldest message first, with the cursor of what comes before it.
    private struct HeldPage {
        var messages: [ChatMessage]
        var earlier: String?
        var resume: String?
        init(_ messages: some Sequence<ChatMessage>, _ earlier: String?, resume: String?) {
            self.messages = Array(messages)
            self.earlier = earlier
            self.resume = resume
        }
    }
    public static let maxPages = 6
    private var pages: [HeldPage] = [] { didSet { rebuildDisplay() } }
    /// What comes after the newest page held; nil: it holds the chat's newest.
    private var later: String?
    private var resume: String?
    private var isStart = false
    private var holdsNewest = true
    /// Between `open` and `close`: arrivals apply, read on open runs and earlier pages are read.
    public private(set) var isOpen = false
    /// Each open's number: an answer to an earlier open applies nothing.
    private var opening = 0
    private var seeded: ChatPage?
    /// What this open was asked around (nil: the newest): the "Unread" divider waits for the newest, and an open that
    /// found Life out of reach is asked again around it.
    private var around: MessageRef?
    private var isAround: Bool { around != nil }
    /// Each chat's `readThrough.mine` when this open read its first page, before read on open moved it.
    private var mineAtOpen: [ChatRef: MessageRef] = [:]
    /// The messages the view has on screen, as each bubble reports it: read on open waits for the newest drawn among them.
    @ObservationIgnored private var onScreen: Set<MessageRef> = []
    /// What read on open last wrote through (or is writing).
    private var advancedThrough: MessageRef?
    /// His newest mark tap here, shown until a read of the chat's marks after it settles.
    private var marked: ChatMarks? {
        get { list.marked[target] }
        set { list.marked[target] = newValue }
    }
    @ObservationIgnored private var window: Task<Void, Never>?
    @ObservationIgnored private let list: ChatListStore
    @ObservationIgnored private let archived: ChatListStore
    @ObservationIgnored private let api: any LifeAPI
    @ObservationIgnored private let reads: LatestRead
    @ObservationIgnored private let calendar: Calendar
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
    /// The app is active with Messaging selected: read on open marks nothing he hasn't seen.
    @ObservationIgnored private let isInFront: () -> Bool

    /// One read on open per window: a burst of arrivals is one call.
    static let advanceEvery: Duration = .seconds(2)
    /// A run of one sender ends after this much quiet.
    static let runGap: TimeInterval = 120

    init(
        target: ChatPageTarget, list: ChatListStore, archived: ChatListStore, api: any LifeAPI, reads: LatestRead,
        calendar: Calendar, sleep: @escaping @Sendable (Duration) async throws -> Void, isInFront: @escaping () -> Bool
    ) {
        (self.target, self.list, self.archived, self.api, self.reads) = (target, list, archived, api, reads)
        self.calendar = calendar
        (self.sleep, self.isInFront) = (sleep, isInFront)
    }

    // MARK: What the page shows

    /// Every message held, oldest first, hidden ones included.
    public private(set) var messages: [ChatMessage] = []
    public private(set) var shown: [(message: ChatMessage, look: ChatMessage.Look)] = []
    public private(set) var places: [ChatRuns.Place] = []
    public private(set) var days: [ChatDisplayDay] = []
    public private(set) var language: String?

    private func rebuildDisplay() {
        messages = pages.flatMap(\.messages).sorted { $0.at < $1.at }
        shown = messages.compactMap { m in m.look(showsHidden: showsHidden).map { (m, $0) } }
        places = ChatRuns.of(
            shown.map(\.message), gap: Self.runGap,
            showsNames: read.value?.chat.isGroup == true, calendar: calendar)
        var grouped: [ChatDisplayDay] = []
        for (i, pair) in shown.enumerated() {
            let item = ChatDisplayItem(message: pair.message, look: pair.look, place: places[i], index: i)
            if let day = places[i].newDay ?? (grouped.isEmpty ? calendar.startOfDay(for: pair.message.at) : nil) {
                grouped.append(ChatDisplayDay(day: day, items: [item]))
            } else {
                grouped[grouped.count - 1].items.append(item)
            }
        }
        days = grouped
        language = ChatLanguage.of(
            theirs: messages.reversed().filter { !$0.fromMe && !$0.text.isEmpty }.prefix(30).map(\.text),
            languages: read.value?.chat.languages)
    }

    /// How many messages are drawn after `id`: the "3 new" pill's count while he reads above them. 0 once `id` is not
    /// drawn (hidden since, or another open).
    public func shownCount(after id: MessageRef) -> Int {
        let ids = shown.map(\.message.id)
        return ids.firstIndex(of: id).map { ids.count - $0 - 1 } ?? 0
    }

    /// The newest message of `chat` drawn: what a send into it has seen up to.
    public func newest(in chat: ChatRef) -> MessageRef? { shown.last { $0.message.chat == chat }?.message.id }

    /// The other messages drawn stamped in `id`'s second, as refs: a typed card's `sameSecond`.
    public func sameSecond(as id: MessageRef) -> [String] {
        guard let seen = messages.first(where: { $0.id == id }) else { return [] }
        let second = seen.at.timeIntervalSince1970.rounded(.down)
        return shown.map(\.message)
            .filter { $0.id != id && $0.chat == seen.chat && $0.at.timeIntervalSince1970.rounded(.down) == second }
            .map(\.id.description)
    }

    /// The archive's first message is held: "Start of your history".
    public var holdsStart: Bool { isStart }
    public var hasEarlier: Bool { pages.first?.earlier != nil }
    public var hasLater: Bool { later != nil }

    /// Its chats: the one, or a merged page's members.
    public var chats: [ChatRef] {
        if case .chat(let chat) = target { return [chat] }
        return read.value?.chat.merged?.map(\.ref) ?? []
    }

    /// Who is typing in it now, from the held poll (cleared 15 s after the last fact naming them).
    public var typing: [String] { list.typing(inChats: chats) }

    /// The messages with the "Unread" divider over them: per chat, the first incoming message after where he had read
    /// through when the page opened. Where that point is older than every message held, the first incoming one held,
    /// once the page holds the newest.
    public var unreadDividers: Set<MessageRef> {
        var dividers: Set<MessageRef> = []
        for (chat, mine) in mineAtOpen {
            // Hidden ones included: his read-through point may be a message he hid since.
            let own = messages.filter { $0.chat == chat }
            let after: ArraySlice<ChatMessage>
            if let i = own.firstIndex(where: { $0.id == mine }) {
                after = own[(i + 1)...]
            } else if later == nil, !isAround, !isStart {
                after = own[...]
            } else {
                continue
            }
            let first = after.first { !$0.fromMe && $0.look(showsHidden: showsHidden) != nil }
            if let first { dividers.insert(first.id) }
        }
        return dividers
    }

    /// One of his messages' ticks, from its own chat's read-through bounds: read through `theirs`, delivered through
    /// `delivered`.
    public func delivery(of message: ChatMessage) -> ChatMessage.Delivery? {
        guard message.fromMe else { return nil }
        let held = messages.filter { $0.chat == message.chat }
        guard let i = held.firstIndex(where: { $0.id == message.id }) else { return message.delivery }
        let isBy = { (bound: MessageRef?) in
            bound.flatMap { b in held.firstIndex { $0.id == b } }.map { i <= $0 } ?? false
        }
        if isBy(theirs[message.chat]) { return .read }
        if isBy(delivered[message.chat]) { return .delivered }
        return message.delivery ?? .sent
    }

    // MARK: Reads

    /// Opens the page at the newest message, or around `message` (a search hit, a reply, a link). "Show hidden
    /// messages" is off again; the divider's point is captured from this read.
    public func open(around message: MessageRef? = nil) async {
        opening += 1
        let mine = opening
        (isOpen, showsHidden, around, onScreen, mineAtOpen, marked) = (true, false, message, [], [:], nil)
        advancedThrough = nil  // each open reads the chat again: he may have marked it unread since
        if let row = list.rows.first(where: { $0.target == target }), seeded?.messages.first?.id != row.last.id {
            seeded = nil
        }
        async let suggestionsRead: Void = readSuggestions(for: mine)
        await openPage(around: message, opening: mine)
        await suggestionsRead
    }

    /// A prefetched newest page stays in memory only, and never marks a chat read.
    func seed(_ page: ChatPage) {
        guard !isOpen else { return }
        seeded = page
        read.apply(.succeeded(page, reads.now()))
        pages = [HeldPage(page.messages.reversed(), page.earlier, resume: page.resume ?? page.later)]
    }

    func needsPrefetch(newest: MessageRef) -> Bool {
        guard !isOpen else { return false }
        if seeded?.messages.first?.id == newest { return false }
        seeded = nil
        return true
    }

    private func openPage(around message: MessageRef?, opening mine: Int) async {
        holdsNewest = message == nil
        if message == nil, let seeded {
            self.seeded = nil
            await showOpened(seeded, asked: reads.now())
            return
        }
        read.apply(.started)
        guard
            let (answer, asked) = await reads.answer(
                slot,
                { [api, target] in
                    try await api.readChatPage(target, before: nil, after: nil, around: message, limit: nil)
                }), mine == opening
        else { return }
        guard let page = parsed(answer) else { return }
        await showOpened(page, asked: asked)
    }

    private func showOpened(_ page: ChatPage, asked: Date) async {
        read.apply(.succeeded(page, asked))
        if let person = page.chat.personNotify { await list.settlePick(.person(person.person), read: person.notify) }
        pages = [HeldPage(page.messages.reversed(), page.earlier, resume: page.resume ?? page.later)]
        resume = page.resume
        (later, isStart, theirs, delivered) = (page.later, page.isStart, [:], [:])
        receive(page.readThrough.theirs, page.readThrough.delivered, in: chats.first)
        if let merged = page.chat.merged {
            for member in merged { mineAtOpen[member.ref] = member.mine }
        } else if let chat = chats.first, let mine = page.readThrough.mine {
            mineAtOpen[chat] = mine
        }
        await advanceIfDue()
    }

    private func readSuggestions(for askedOpening: Int? = nil) async {
        guard case .chat(let chat) = target else { return }
        let mine = askedOpening ?? opening
        let read = try? await api.readQuickSuggestions(chat: chat)
        guard mine == opening, isOpen else { return }
        suggestions = read
    }

    /// Life answers again (the held poll): a page open with nothing read because Life was out of reach opens now, never
    /// left on its spinner until he leaves and comes back.
    func openIfUnreached() async {
        guard isOpen, read.isUnreachable else { return }
        await open(around: around)
    }

    /// The page before the oldest held, asked when the top comes near; once per cursor.
    public func readEarlier() async {
        guard isOpen, !isReadingEarlier, let cursor = pages.first?.earlier else { return }
        let mine = opening
        isReadingEarlier = true
        defer { if mine == opening { isReadingEarlier = false } }
        guard
            let (answer, _) = await reads.answer(
                "\(slot) earlier",
                { [api, target] in
                    try await api.readChatPage(target, before: cursor, after: nil, around: nil, limit: nil)
                }), mine == opening, pages.first?.earlier == cursor, let page = parsed(answer)
        else { return }
        let held = Set(messages.map(\.id))
        pages.insert(
            HeldPage(
                page.messages.reversed().filter { !held.contains($0.id) }, page.earlier,
                resume: page.resume ?? page.later), at: 0)
        trimPages(keepingOldest: true)
        isStart = page.isStart
    }

    /// The page after the newest held (opened around an older message), asked when the bottom comes near.
    public func readLater() async {
        guard isOpen, !isReadingLater, let cursor = later else { return }
        let mine = opening
        isReadingLater = true
        defer { if mine == opening { isReadingLater = false } }
        guard
            let (answer, _) = await reads.answer(
                "\(slot) later",
                { [api, target] in
                    try await api.readChatPage(target, before: nil, after: cursor, around: nil, limit: nil)
                }), mine == opening, later == cursor, let page = parsed(answer)
        else { return }
        let held = Set(messages.map(\.id))
        pages.append(
            HeldPage(
                page.messages.reversed().filter { !held.contains($0.id) }, page.earlier,
                resume: page.resume ?? page.later))
        trimPages(keepingOldest: false)
        later = page.later
        holdsNewest = later == nil
        await advanceIfDue()
    }

    /// He left the page: the newest page stays for the next open, and only when it holds the chat's newest.
    public func close() {
        opening += 1
        (isOpen, onScreen, isReadingEarlier, isReadingLater) = (false, [], false, false)
        window?.cancel()
        window = nil
        (loops, unreadLoops) = ([:], [])
        (reacting, actFailures, unsending) = ([:], [:], [:])
        pages = later == nil && holdsNewest ? Array(pages.suffix(1)) : []
        if pages.isEmpty { later = nil }
    }

    // MARK: Read on open

    /// A bubble came on screen or left it. Each arrival is its own: one landing off screen while he reads above leaves
    /// the newest off screen, so nothing advances until it comes on screen itself (§10.4).
    public func shows(_ message: MessageRef, _ isShown: Bool) async {
        if isShown { onScreen.insert(message) } else { onScreen.remove(message) }
        await advanceIfDue()
    }

    /// Read on open (D7, §10.4): with the chat's newest on screen and Messaging in front, each chat is read in Life
    /// through its newest, at most once per `advanceEvery`. The quiet write of `ChatListStore.readOnOpen`: no
    /// `ActionState`, a failure silent, and out of reach no call; the next poll that returns asks again.
    func advanceIfDue() async {
        guard isOpen, let drawn = shown.last?.message.id, onScreen.contains(drawn), later == nil, isInFront(),
            let newest = messages.last,
            newest.id != advancedThrough, window == nil
        else { return }
        window = Task { [weak self, sleep] in
            guard (try? await sleep(Self.advanceEvery)) != nil, let self else { return }
            window = nil
            await advanceIfDue()
        }
        let was = advancedThrough
        advancedThrough = newest.id
        guard await list.readOnOpen(target, through: readThrough(), receipts: receipts()) else {
            if advancedThrough == newest.id { advancedThrough = was }
            window?.cancel()
            window = nil
            return
        }
    }

    /// Each chat's read receipt per advance (§10.4): a merged page's members' on their own newest from someone else,
    /// else on the newest such message held; each only where his switch and the chat allow one.
    private func receipts() -> [ChatAct] {
        guard let chat = read.value?.chat else { return [] }
        if let merged = chat.merged { return merged.compactMap(\.receipt) }
        guard let ref = chat.ref else { return [] }
        let incoming = messages.last { !$0.fromMe && $0.chat == ref && $0.id.source == ref.source }
        let receipt = ChatAct.read(
            incoming?.id, in: ref, isOn: chat.signals?.readReceipts, isTaken: chat.takes?.readReceipts)
        return receipt.map { [$0] } ?? []
    }

    /// Each chat through its own newest: held here, or (a merged page's member with none held) its `merged[].last`.
    /// Only a message of the chat's own source: a call from the phone's call log is shown in it but is not its message.
    private func readThrough() -> [ChatMarksChange.Chat] {
        let held = messages
        let newest = { (chat: ChatRef) in held.last { $0.chat == chat && $0.id.source == chat.source } }
        guard let merged = read.value?.chat.merged else {
            return chats.compactMap { chat in newest(chat).map { ChatMarksChange.Chat(chat, readInLifeThrough: $0.id) }
            }
        }
        return merged.sorted { $0.last.at > $1.last.at }.map { member in
            let newest = newest(member.ref)
            let through = newest.map { $0.at >= member.last.at ? $0.id : member.last.id } ?? member.last.id
            return ChatMarksChange.Chat(member.ref, readInLifeThrough: through)
        }
    }

    // MARK: Changes

    /// `chat.changed` facts naming this page's chats (a `reread` names none): a receipt moves the ticks with no read;
    /// any other fact but typing (drawn from the list's) reads what came after the newest held, and the newest page
    /// again so edits, deletions and reactions show. Nothing while closed.
    func apply(_ facts: [ChatChanged]) async {
        let chats = Set(chats)
        if facts.contains(where: { fact in
            (fact.changes.contains(.reread) || fact.chat.map(chats.contains) == true)
                && fact.changes.contains { ![.typing, .receipt, .networkReach].contains($0) }
        }) {
            seeded = nil
        }
        guard isOpen else { return }
        var reads = false
        var drafts = false
        for fact in facts where fact.changes.contains(.reread) || fact.chat.map(chats.contains) == true {
            drafts = drafts || fact.changes.contains(.draft) || fact.changes.contains(.reread)
            if let receipt = fact.readThrough, fact.changes.contains(.receipt) {
                receive(receipt.theirs, receipt.delivered, in: fact.chat)
            }
            reads = reads || fact.changes.contains { ![.typing, .receipt, .networkReach].contains($0) }
        }
        if reads { await readNewest() }
        if drafts { await readSuggestions() }
    }

    /// The newest page again, folded into what is held: each message it holds replaced, the new ones placed by time
    /// (one stamped before the newest held, a group member's sent offline or a merged member's late source, included).
    private func readNewest() async {
        guard later == nil else { return }  // opened around an older message: the later pages bring it
        let resume = resume
        let mine = opening
        guard
            let (answer, asked) = await reads.answer(
                "\(slot) newest",
                { [api, target] in
                    try await api.readChatPage(target, before: nil, after: resume, around: nil, limit: nil)
                }), mine == opening, later == nil, !pages.isEmpty
        else { return }
        if resume != nil, case .failure(.refused) = answer {
            self.resume = nil
            await readNewest()
            return
        }
        guard let page = parsed(answer)
        else { return }
        self.resume = page.resume ?? self.resume
        read.apply(.succeeded(page, asked))
        // His settled tap gives way to the marks just read.
        if markRun?.isRunning != true {
            marked = nil
            list.marksStore.pageOwned.remove(target)
        }
        let held = Set(messages.map(\.id))
        var fresh = Dictionary(page.messages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for p in pages.indices {
            pages[p].messages = pages[p].messages.map { m in fresh.removeValue(forKey: m.id) ?? m }
        }
        if resume == nil, page.earlier != nil, !page.messages.contains(where: { held.contains($0.id) }) {
            // More arrived than one page holds: nothing overlaps, so the fresh page starts again from its own cursor.
            pages = [HeldPage(page.messages.reversed(), page.earlier, resume: page.resume ?? page.later)]
            isStart = page.isStart
        } else {
            let added = page.messages.reversed().filter { fresh[$0.id] != nil }
            if !added.isEmpty {
                pages.append(HeldPage(added, page.earlier, resume: page.resume ?? page.later))
                trimPages(keepingOldest: false)
            }
        }
        receive(page.readThrough.theirs, page.readThrough.delivered, in: chats.first)
        await advanceIfDue()
    }

    private func trimPages(keepingOldest: Bool) {
        while pages.count > Self.maxPages {
            if keepingOldest {
                pages.removeLast()
                holdsNewest = false
                later = pages.last?.resume
            } else {
                pages.removeFirst()
                isStart = false
            }
        }
    }

    /// One chat's read-through bounds, kept for that chat alone: a merged page's receipts never cross its members.
    private func receive(_ read: MessageRef?, _ received: MessageRef?, in chat: ChatRef?) {
        guard let chat else { return }
        theirs[chat] = read ?? theirs[chat]
        delivered[chat] = received ?? delivered[chat]
    }

    /// "Delete for me" (`isHidden`) or Unhide: the bubble leaves (or draws as any) at once, back if Life refuses.
    @discardableResult
    public func hide(_ message: ChatMessage, isHidden: Bool = true) async -> Bool {
        set(message.id, hidden: isHidden)
        guard await list.hide(message, isHidden: isHidden) else {
            set(message.id, hidden: !isHidden)
            return false
        }
        return true
    }

    // MARK: Marks

    /// The chat's Life-only marks as its info sheet shows them: his newest tap's here, else its read's (a merged page's
    /// folded as its row's). Nil before the first read.
    public var marks: ChatMarks? { marked ?? read.value?.chat.marks }

    /// How his newest mark tap here went, under Messaging's list's `markRuns`.
    public var markRun: ActionState<ActionProof>? { list.markRuns[.row(target)] }

    /// His tap of `mark` on this chat (its info sheet): each chat marked once, by its read act or the marks writer, through
    /// Messaging's list whether or not either list has loaded a row of it. The page and both lists' rows show it at
    /// once (archived, it leaves Messaging's list for the archived one) and go back if Life refuses. True once Life
    /// recorded it.
    @discardableResult
    public func mark(_ mark: ChatMarkTap) async -> Bool {
        guard let was = marks else { return false }
        let through = readThrough()
        let chats = through.isEmpty ? self.chats.map { ChatMarksChange.Chat($0) } : through
        list.marksStore.pageOwned.insert(target)
        return await list.mark(target, chats: chats, shown: was, mark, receipts: receipts()) { shown in
            archived.settle()
            return { [self] in archived.settle() }
        }
    }

    /// Nothing of this page stays (a pairing change).
    func empty() {
        close()
        seeded = nil
        (pages, later, read, mineAtOpen, advancedThrough, theirs, delivered, marked, suggestions) = (
            [], nil, ReadState(), [:], nil, [:], [:], nil, nil
        )
    }

    private func set(_ id: MessageRef, hidden: Bool) {
        for p in pages.indices {
            if let i = pages[p].messages.firstIndex(where: { $0.id == id }) { pages[p].messages[i].hidden = hidden }
        }
    }

    // MARK: His acts on a message

    /// His reaction on its way, by message: drawn at half strength until it went, then solid until the page reads it.
    public enum ReactionChange: Equatable, Sendable {
        case adding(String, isSent: Bool)
        case removing(isSent: Bool)
    }

    /// His reactions on their way, by message.
    public private(set) var reacting: [MessageRef: ReactionChange] = [:]
    /// Why his last act on a message didn't go ("Reaction not sent: …"), under it until his next.
    public private(set) var actFailures: [MessageRef: String] = [:]
    /// His Unsend, by message: true while it goes, false once gone; drawn at once, before the page reads it again.
    public private(set) var unsending: [MessageRef: Bool] = [:]
    /// Each message's last act: the next one goes once it ended, so two taps on one message never cross.
    @ObservationIgnored private var acting: [MessageRef: Task<String?, Never>] = [:]

    /// His reaction `key` on `message`: pending at once, sent or taken back as `send` says (its failure's line, or nil
    /// once it went). `animate` draws the outcome.
    public func react(
        _ key: String, on message: MessageRef, animate: @escaping (() -> Void) -> Void,
        send: @escaping () async -> String?
    ) {
        actFailures[message] = nil
        reacting[message] = .adding(key, isSent: false)
        after(message, send) { [self] failure in
            animate {
                reacting[message] = failure == nil ? .adding(key, isSent: true) : nil
                actFailures[message] = failure
            }
        }
    }

    /// His reaction on `message` taken back, as `react`.
    public func unreact(
        on message: MessageRef, animate: @escaping (() -> Void) -> Void, send: @escaping () async -> String?
    ) {
        actFailures[message] = nil
        reacting[message] = .removing(isSent: false)
        after(message, send) { [self] failure in
            animate {
                reacting[message] = failure == nil ? .removing(isSent: true) : nil
                actFailures[message] = failure
            }
        }
    }

    /// His Unsend of `message`, after his yes: "Unsending…" at once, then gone, or back with Life's reason.
    public func unsend(
        _ message: MessageRef, animate: @escaping (() -> Void) -> Void, send: @escaping () async -> String?
    ) {
        actFailures[message] = nil
        animate { [self] in unsending[message] = true }
        after(message, send) { [self] failure in
            animate {
                unsending[message] = failure == nil ? false : nil
                actFailures[message] = failure
            }
        }
    }

    /// The page read `message`'s reactions again: his sent change is in them now.
    public func reactionsRead(on message: MessageRef) {
        switch reacting[message] {
        case .removing(isSent: true), .adding(_, isSent: true): reacting[message] = nil
        default: break
        }
    }

    /// Runs `send` once the message's act before it ended, then `ended` with its outcome, only while it is still the
    /// message's latest act on the same open page: a later act's optimistic state and a closed page are never overwritten.
    private func after(
        _ message: MessageRef, _ send: @escaping () async -> String?, ended: @escaping (String?) -> Void
    ) {
        let before = acting[message]
        let generation = opening
        let act = Task {
            _ = await before?.value
            return await send()
        }
        acting[message] = act
        Task { [self] in
            let failure = await act.value
            guard acting[message] == act else { return }
            acting[message] = nil
            if opening == generation { ended(failure) }
        }
    }

    // MARK: Files

    /// A file's bytes in `form` (`read_chat_file`): a sticker, a voice note, a photo copied whole.
    public func readFile(token: String, form: ChatFileForm) async throws -> Data {
        try await api.readChatFile(token: token, form: form)
    }

    /// A GIF's loop on `page`, once read (`keepLoop`).
    public func loop(of token: String, on page: UUID) -> URL? { loops[LoopKey(page: page, token: token)] }

    /// Whether `token`'s loop could not be read on `page`.
    public func isLoopUnread(_ token: String, on page: UUID) -> Bool {
        unreadLoops.contains(LoopKey(page: page, token: token))
    }

    /// A file that needs a URL (a GIF's loop), into `page`'s own temp files. A page left mid-read tries again next time.
    public func keepLoop(_ file: ChatFile, form: ChatFileForm, named name: String, on page: UUID) async {
        let key = LoopKey(page: page, token: file.token)
        guard file.present, loops[key] == nil, !unreadLoops.contains(key) else { return }
        do {
            loops[key] = try await PageTempFiles.shared.file("\(file.token)-\(form)", named: name, page: page) {
                [api] in try await api.readChatFile(token: file.token, form: form)
            }
        } catch {
            if !Task.isCancelled { unreadLoops.insert(key) }
        }
    }

    private var slot: String { "page \(target)" }

    private func parsed(_ answer: Result<ChatPage, MCPError>) -> ChatPage? {
        switch answer {
        case .failure(let error):
            read.apply(.failed(error))
            return nil
        case .success(let page): return page
        }
    }
}
