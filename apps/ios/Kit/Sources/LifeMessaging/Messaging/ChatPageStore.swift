import LifeActions
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeWire
import Foundation
import Observation
import Wire

/// Chat or merged conversation. Keep only the newest page once closed. Sends belong to ChatSends.
@MainActor @Observable
public final class ChatPageStore {
    public let target: ChatPageTarget
    /// The latest read's answer: the head (`chat`), the draft. Its `messages` are only that read's. The display
    /// rebuilds only when what it draws from the head changes: a read starting or failing redraws nothing.
    public internal(set) var read = ReadState<ChatPage>() {
        didSet {
            let (was, now) = (oldValue.value?.chat, read.value?.chat)
            if was?.isGroup != now?.isGroup || was?.languages != now?.languages { rebuildDisplay() }
        }
    }
    /// Whether this page draws `chat` among a person's chats.
    public func merges(_ chat: ChatPageTarget) -> Bool {
        guard let chat = chat.chatRef else { return false }
        return read.value?.chat.merged?.contains { $0.ref == chat } == true
    }
    /// The network whose reach the page itself carries: its chat, or its first merged member.
    public var networkReachSource: String? {
        read.value?.chat.ref?.source ?? read.value?.chat.merged?.first?.ref.source
    }

    /// The page carries reach for its first member only. A network-only update refreshes the list.
    public var networkReach: NetworkReach? {
        guard let chat = read.value?.chat else { return nil }
        if let source = networkReachSource, let listedAt = list.read.loadedAt,
            listedAt >= (read.loadedAt ?? .distantPast), let listed = listedReach(source)
        {
            return listed
        }
        return chat.networkReach
    }

    private func listedReach(_ source: String) -> NetworkReach? {
        list.read.value?.networkReach.first { $0.source == source }?.reach
    }

    /// Show each affected network once, including quieter chats merged under the same person.
    public var networkNotices: [(source: String, title: String, reach: NetworkReach)] {
        guard let chat = read.value?.chat else { return [] }
        let head = chat.ref?.source ?? chat.merged?.first?.ref.source
        return chat.networks.compactMap { source in
            guard let reach = source == head ? networkReach : listedReach(source),
                let title = reach.notice(NetworkName.name(source))
            else { return nil }
            return (source, title, reach)
        }
    }

    /// Show hidden messages until the page closes.
    public var showsHidden = false { didSet { rebuildDisplay() } }
    public private(set) var isReadingEarlier = false
    public private(set) var isReadingLater = false
    var loops: [LoopKey: URL] = [:]
    var unreadLoops: Set<LoopKey> = []
    struct LoopKey: Hashable {
        let page: UUID
        let token: String
    }
    /// The ticks' bounds, per chat: the newest of his messages the other side read, and received (1:1 only).
    var theirs: [ChatRef: MessageRef] = [:]
    var delivered: [ChatRef: MessageRef] = [:]

    /// Oldest page first, each oldest message first, with the cursor of what comes before it. Every page read stays
    /// held while the page is open: scrolling back down never meets a hole.
    struct HeldPage {
        var messages: [ChatMessage]
        var earlier: String?
        init(_ messages: some Sequence<ChatMessage>, _ earlier: String?) {
            self.messages = Array(messages)
            self.earlier = earlier
        }
    }
    var pages: [HeldPage] = [] { didSet { rebuildDisplay() } }
    var later: String?
    var resume: String?
    var isStart = false
    /// True while any view has this page open.
    public internal(set) var isOpen = false
    /// Each open's number: an answer to an earlier open applies nothing.
    var opening = 0
    /// This open's first read has not landed: what is held shows meanwhile, and nothing is marked read through it.
    var isOpening = false
    /// Goes up when other messages took the held ones' place with none in common: the view starts its list anew at
    /// the bottom, never at the old one's offset.
    public private(set) var replacements = 0
    /// The newest message of a prefetch still good to open on.
    @ObservationIgnored var prefetched: MessageRef?
    /// Lets go of what a closed page no longer needs, once its pop has drawn its last frame.
    @ObservationIgnored var trimming: Task<Void, Never>?
    /// Remember the opened message on reconnect. Place unread dividers at the newest page.
    var around: MessageRef?
    var isAround: Bool { around != nil }
    /// Each chat's `readThrough.mine` when this open read its first page, before read on open moved it.
    var mineAtOpen: [ChatRef: MessageRef] = [:]
    /// The messages the view has on screen, as each bubble reports it: read on open waits for the newest drawn among them.
    @ObservationIgnored var onScreen: Set<MessageRef> = []
    /// Optional O(1) visibility check supplied by `ScrollPlace` so only the newest/reacted rows need scroll-visibility observers.
    @ObservationIgnored public var isMessageVisible: ((MessageRef) -> Bool)?
    var advancedThrough: MessageRef?
    /// His newest mark tap here, shown until a read of the chat's marks after it settles.
    var marked: ChatMarks? {
        get { list.marked[target] }
        set { list.marked[target] = newValue }
    }
    @ObservationIgnored var window: Task<Void, Never>?
    @ObservationIgnored let list: ChatListStore
    @ObservationIgnored let archived: ChatListStore
    @ObservationIgnored let api: any LifeMessagingAPI
    /// The thumbs asked ahead while open (`warmThumbs`): every one queued, those still waiting, and the one run asking
    /// them; all end on close.
    @ObservationIgnored var warmed: Set<String> = []
    @ObservationIgnored var thumbsToWarm: [String] = []
    @ObservationIgnored var warming: Task<Void, Never>?
    @ObservationIgnored let reads: LatestRead
    @ObservationIgnored private let calendar: Calendar
    @ObservationIgnored let sleep: @Sendable (Duration) async throws -> Void
    /// The app is active with Messaging selected: read on open marks nothing he hasn't seen.
    @ObservationIgnored let isInFront: () -> Bool

    static let advanceEvery: Duration = .seconds(2)
    /// Longer than a pop, swiped or tapped.
    static let popLasts: Duration = .seconds(1)
    /// A run of one sender ends after this much quiet.
    static let runGap: TimeInterval = 120

    init(
        target: ChatPageTarget, list: ChatListStore, archived: ChatListStore, api: any LifeMessagingAPI,
        reads: LatestRead,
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
    /// Precomputed set of every shown message ID so layout callbacks never rebuild a `Set` per row.
    public private(set) var shownIDs: Set<MessageRef> = []
    /// Precomputed group sender picture IDs so `ChatPage` never scans `messages` on every body pass.
    public private(set) var groupSenderPictureIDs: [String] = []
    public private(set) var places: [ChatRuns.Place] = []
    public private(set) var days: [ChatDisplayDay] = []
    /// The messages that follow an hour or more of quiet the same day: a line over each says when (the owner, 23 Dec 2026:
    /// no time in the bubbles; as Instagram does). Precomputed in `rebuildDisplay` so scrolling never rescans `days`.
    public private(set) var pauses: Set<MessageRef> = []
    private static let quiet: TimeInterval = 3600
    /// Whether what he sends at `date` comes under a date line of its own, as its message will: his bubble has it from
    /// his tap, so nothing moves as the message takes its place. `sent`: when what he sent just before it went.
    public func opensLine(at date: Date, after sent: Date? = nil) -> Bool {
        if let sent {
            return calendar.dayOf(sent) != calendar.dayOf(date) || date.timeIntervalSince(sent) >= Self.quiet
        }
        guard !hasLater else { return false }
        guard let last = shown.last?.message else { return true }
        return calendar.dayOf(last.at, zone: last.timeZone) != calendar.dayOf(date)
            || date.timeIntervalSince(last.at) >= Self.quiet
    }
    public private(set) var language: String?
    /// Each held message's place in `messages`: a row's ticks compare places without scanning the page. Observed, so
    /// a row redraws its ticks when a message its receipt names arrives after the receipt.
    var positions: [MessageRef: Int] = [:]

    @ObservationIgnored var reconcileSends: ([ChatMessage]) -> Void = { _ in }
    /// A read of the page's drafts landed, asked then.
    @ObservationIgnored var draftsRead: (Date) -> Void = { _ in }
    /// His Send still rising from the field is this message (`ChatSends.standsIn(for:)`).
    @ObservationIgnored var isRising: (ChatMessage) -> Bool = { _ in false }
    func rebuildDisplay() {
        // Held pages are already in time order, which the run-detecting sort passes through in one scan.
        messages = pages.flatMap(\.messages).sorted { $0.at < $1.at }
        positions = Dictionary(messages.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { a, _ in a })
        reconcileSends(messages)
        shown = messages.compactMap { m in isRising(m) ? nil : m.look(showsHidden: showsHidden).map { (m, $0) } }
        shownIDs = Set(shown.map(\.message.id))
        let isGroup = read.value?.chat.isGroup == true
        groupSenderPictureIDs =
            isGroup ? Set(messages.compactMap { $0.sender?.picture?.oneID }).sorted() : []
        places = ChatRuns.of(
            shown.map(\.message), gap: Self.runGap,
            showsNames: isGroup, calendar: calendar)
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
        var builtPauses: Set<MessageRef> = []
        for day in grouped {
            for (prev, next) in zip(day.items, day.items.dropFirst())
            where next.message.at.timeIntervalSince(prev.message.at) >= Self.quiet {
                builtPauses.insert(next.id)
            }
        }
        pauses = builtPauses
        language = ChatLanguage.of(
            theirs: messages.reversed().filter { !$0.fromMe && !$0.text.isEmpty }.prefix(30).map(\.text),
            languages: read.value?.chat.languages)
    }

    /// Whether what is held is a new view's to draw: once it opened, anything held; before, the newest page, never one
    /// left around an older message, nor the newest when he comes for another message Life can still read.
    public func canDraw(around message: MessageRef?, hasOpened: Bool) -> Bool {
        !pages.isEmpty && (hasOpened || later == nil && (message == nil || list.isOutOfReach()))
    }

    /// The read for `message` answered and the page can't show it: deleted, gone or hidden since it was named.
    public func isMissing(_ message: MessageRef) -> Bool {
        read.phase == .loaded && !shown.contains { $0.message.id == message }
    }

    /// Whether he is at the newest drawn, as the view says: there, growth keeps the bottom still; above it the top, so
    /// nothing he reads moves.
    public var isAtNewest = true

    /// Asks to show the foot (he started something there): the view scrolls down on each.
    public private(set) var footAsks = 0
    public func goToFoot() {
        isAtNewest = true
        footAsks += 1
        if later != nil, !isGoingToNewest { Task { await goToNewest() } }
    }

    /// Reading the newest page itself, whatever lies between it and the older message he opened at.
    public private(set) var isGoingToNewest = false

    /// One read however far up he was. Scrolled away meanwhile, or no answer: the page stays as it is.
    private func goToNewest() async {
        guard isOpen, !isOpening else { return }
        let mine = opening
        isGoingToNewest = true
        let includeHidden = list.showsHiddenInLife()
        let capture = !includeHidden && !showsHidden ? list.vaultCapture : nil
        let read = await reads.answer(
            "\(slot) newest",
            { [api, target, includeHidden] in
                try await api.readMessagingChatPage(
                    target, before: nil, after: nil, around: nil, limit: nil, includeHidden: includeHidden)
            })
        if mine == opening { isGoingToNewest = false }
        guard mine == opening, isOpen, later != nil, isAtNewest else { return }
        guard let (answer, asked) = read, let page = parsed(answer) else {
            await readLater()
            return
        }
        if !showsHidden && !list.showsHiddenInLife() { capture?(page) }
        self.read.apply(.succeeded(page, asked))
        resume = page.resume
        hold(page)
        receive(page.readThrough.theirs, page.readThrough.delivered, in: chats.first)
        footAsks += 1
        await advanceIfDue()
    }

    /// Someone else's reaction to one of his messages, as it lands on the open page.
    public struct LandedReaction: Equatable, Sendable {
        public let message: MessageRef
        public let key: String
    }

    /// Others' messages that came while he was at the newest: each comes in with its arrival, never one a page brought.
    public internal(set) var arrivals: Set<MessageRef> = []
    /// How many reactions landed on a message of his in his sight: a light tap each.
    public private(set) var reactionsInSight = 0
    /// The newest one that landed out of his sight, until he sees its message.
    public internal(set) var reactionOutOfSight: LandedReaction?
    /// Past this many at once he was away: they are simply there.
    static let arrivesOneByOne = 3

    /// What a read of the newest brings while he looks: compared with what is held, before it is.
    func notice(_ page: ChatPage) {
        guard !isOpening, isInFront(), isTouching(page) else { return }
        let held = Dictionary(messages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let last = messages.last?.at ?? .distantPast
        let came = page.messages.filter { held[$0.id] == nil && !$0.fromMe && $0.at >= last }
        if isAtNewest, came.count <= Self.arrivesOneByOne { arrivals.formUnion(came.map(\.id)) }
        // Newest message first, as the page gives them.
        for message in page.messages.reversed() where message.fromMe {
            guard let before = held[message.id], let key = message.newReaction(since: before) else { continue }
            if onScreen.contains(message.id) || isMessageVisible?(message.id) == true {
                reactionsInSight += 1
            } else {
                reactionOutOfSight = LandedReaction(message: message.id, key: key)
            }
        }
    }

    /// Others' messages below the visible anchor, for the new messages pill: his own, sent from another device, are not
    /// new to him.
    public func newCount(after id: MessageRef) -> Int {
        shown.suffix(shownCount(after: id)).count { !$0.message.fromMe }
    }

    /// Count messages below the visible anchor. A missing anchor counts as zero.
    public func shownCount(after id: MessageRef) -> Int {
        let ids = shown.map(\.message.id)
        return ids.firstIndex(of: id).map { ids.count - $0 - 1 } ?? 0
    }

    /// The newest message of `chat` drawn: what a send into it has seen up to. On a merged page none of a quieter chat's
    /// may be read yet: then its last one, as the page names it.
    public func newest(in chat: ChatRef) -> MessageRef? {
        shown.last { $0.message.chat == chat }?.message.id
            ?? read.value?.chat.merged?.first { $0.ref == chat }?.last.id
    }

    /// The other messages drawn stamped in `id`'s second, as refs: a typed card's `sameSecond`.
    public func sameSecond(as id: MessageRef) -> [String] {
        guard let seen = messages.first(where: { $0.id == id }) else { return [] }
        let second = seen.at.timeIntervalSince1970.rounded(.down)
        return shown.map(\.message)
            .filter { $0.id != id && $0.chat == seen.chat && $0.at.timeIntervalSince1970.rounded(.down) == second }
            .map(\.id.description)
    }

    public var holdsStart: Bool { isStart }
    public var hasEarlier: Bool { earlierCursor != nil }
    /// Where the page before what is held starts; it moves on each earlier page read.
    public var earlierCursor: String? { pages.first?.earlier }
    public var hasLater: Bool { later != nil }

    public var chats: [ChatRef] {
        target.chatRef.map { [$0] } ?? read.value?.chat.merged?.map(\.ref) ?? []
    }

    /// Send receipts only for eligible chats, each through its newest incoming message.
    public var readReceiptSources: [String] { receipts().map(\.chat.source) }

    /// Typing indicators expire 15 seconds after the latest update.
    public var typing: [String] { list.typing(inChats: chats) }

    /// Show the first held incoming message after each chat’s opening read position once caught up; none over a message
    /// he watched land, as other chat apps do.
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
            if let first, !arrivals.contains(first.id) { dividers.insert(first.id) }
        }
        return dividers
    }

    /// Read and delivery ticks use the bounds of the original chat.
    public func delivery(of message: ChatMessage) -> ChatMessage.Delivery? {
        guard message.fromMe else { return nil }
        // A chat's bounds are its own messages, so their places in the whole page order them as in the chat.
        guard let i = positions[message.id] else { return message.delivery }
        let isBy = { [self] (bound: MessageRef?) in
            bound.flatMap { positions[$0] }.map { i <= $0 && messages[$0].chat == message.chat } ?? false
        }
        if isBy(theirs[message.chat]) { return .read }
        if isBy(delivered[message.chat]) { return .delivered }
        return message.delivery ?? .sent
    }

    // MARK: Drafts

    /// Every visible draft card of the page (a person page: every network's), whole, oldest first per chat.
    public var drafts: [ChatPage.DraftCard] { (read.value?.drafts ?? []).filter { $0.draft != nil } }

    /// The page's draft card `ref`, as the page has it now.
    public func draftCard(_ ref: String) -> ChatPage.DraftCard? { drafts.first { $0.requestForOwner == ref } }

    // MARK: Reads

    internal func refreshDraftState() async {
        prefetched = nil
        if isOpen { resume = nil; await readNewest() }
    }

    /// Open at the newest message or a link target, resetting hidden messages. What is held shows until the read lands
    /// into it; `isJump`: from a page he is reading, which stays until the messages around `message` are here.
    public func open(around message: MessageRef? = nil, isJump: Bool = false) async {
        opening += 1
        isGoingToNewest = false
        if let trimming {
            trimming.cancel()
            self.trimming = nil
            forgetActs()
        }
        if !isJump {
            if later != nil || (message != nil && !list.isOutOfReach()) { drop() }
            isAtNewest = true
        }
        (isOpen, isOpening, around, marked, prefetched, resume) = (true, true, message, nil, nil, nil)
        advancedThrough = nil  // each open reads the chat again: he may have marked it unread since
        if showsHidden { showsHidden = false }
        // Its own task: a tab switch mid-read ends the view's wait, never the read, which nothing would ask again.
        await Task { await readOpening(isJump: isJump) }.value
    }

    private func readOpening(isJump: Bool = false) async {
        read.apply(.started)
        guard let around else {
            await readNewest()
            return
        }
        let mine = opening
        let includeHidden = list.showsHiddenInLife()
        let capture = isOpen && !includeHidden && !showsHidden ? list.vaultCapture : nil
        guard
            let (answer, asked) = await reads.answer(
                slot,
                { [api, target, includeHidden] in
                    try await api.readMessagingChatPage(
                        target, before: nil, after: nil, around: around, limit: nil, includeHidden: includeHidden)
                }), mine == opening
        else { return }
        // A jump whose answer lacks its message found nothing either: never the wrong messages in place of his.
        guard let page = parsed(answer), !isJump || page.messages.contains(where: { $0.id == around }) else {
            // A jump that found nothing leaves the page he was reading, live again.
            if isJump {
                (isOpening, self.around) = (false, nil)
                await readNewest()
            }
            return
        }
        if isOpen && !showsHidden && !list.showsHiddenInLife() { capture?(page) }
        read.apply(.succeeded(page, asked))
        draftsRead(asked)
        resume = page.resume
        replace(with: page, isTouching: isTouching(page))
        receive(page.readThrough.theirs, page.readThrough.delivered, in: chats.first)
        await landed(page)
        await advanceIfDue()
    }

    /// This open's first read is held: where he had read to, before this open moves it.
    func landed(_ page: ChatPage) async {
        isOpening = false
        mineAtOpen = readPoints(page)
        if let person = page.chat.personNotify { await list.settlePick(.person(person.person), read: person.notify) }
    }

    private func readPoints(_ page: ChatPage) -> [ChatRef: MessageRef] {
        var points: [ChatRef: MessageRef] = [:]
        if let merged = page.chat.merged {
            for member in merged { points[member.ref] = member.mine }
        } else if let chat = chats.first {
            points[chat] = page.readThrough.mine
        }
        // What he answered he had read, in the network's own app: no line over a message older than his last one there.
        guard page.later == nil else { return points }
        for (chat, mine) in points {
            for message in page.messages where message.chat == chat {
                if message.id == mine { break }
                if message.fromMe { points[chat] = message.id; break }
            }
        }
        return points
    }

    /// A prefetched newest page stays in memory only, and never marks a chat read.
    func seed(_ page: ChatPage) {
        guard !isOpen else { return }
        if later != nil { drop() }
        read.apply(.succeeded(page, reads.now()))
        hold(page)
        receive(page.readThrough.theirs, page.readThrough.delivered, in: chats.first)
        (mineAtOpen, prefetched) = (readPoints(page), page.messages.first?.id)
    }

    func needsPrefetch(newest: MessageRef) -> Bool {
        guard !isOpen else { return false }
        if prefetched == newest { return false }
        prefetched = nil
        return true
    }

    func isTouching(_ page: ChatPage) -> Bool {
        let fresh = Set(page.messages.map(\.id))
        return messages.contains { fresh.contains($0.id) }
    }

    /// A whole read of the newest, over what is held: what its range covers is as it says (one erased since goes), what
    /// is older stays, and with nothing in common it takes the place of all, so no hole is kept.
    func hold(_ page: ChatPage) {
        let isTouching = self.isTouching(page)
        let fresh = Set(page.messages.map(\.id))
        // Several can share the range's first second, some of them on the page before it.
        let start: Date = page.earlier == nil ? .distantPast : page.messages.map(\.at).min() ?? .distantFuture
        var kept = isTouching ? pages : []
        for p in kept.indices { kept[p].messages.removeAll { fresh.contains($0.id) || $0.at > start } }
        guard kept.contains(where: { !$0.messages.isEmpty }) else {
            replace(with: page, isTouching: isTouching)
            return
        }
        // The fresh ones join the newest held page, so a close keeps them with it.
        kept[kept.count - 1].messages += page.messages.reversed()
        pages = kept
        later = page.later
    }

    func replace(with page: ChatPage, isTouching: Bool) {
        if !isTouching {
            if !messages.isEmpty { (replacements, onScreen) = (replacements + 1, []) }
            isAtNewest = true
        }
        pages = [HeldPage(page.messages.reversed(), page.earlier)]
        (later, isStart) = (page.later, page.isStart)
    }

    /// Read again an open that found no way to Life, whatever it shows meanwhile.
    func openIfUnreached() async {
        guard isOpen, isOpening, read.phase == .unreachable else { return }
        await readOpening()
    }

    /// The page before the oldest held, asked when the top comes near; once per cursor.
    public func readEarlier() async {
        guard isOpen, !isReadingEarlier, let cursor = pages.first?.earlier else { return }
        let mine = opening
        isReadingEarlier = true
        defer { if mine == opening { isReadingEarlier = false } }
        let includeHidden = list.showsHiddenInLife()
        let capture = isOpen && !includeHidden && !showsHidden ? list.vaultCapture : nil
        guard
            let (answer, _) = await reads.answer(
                "\(slot) earlier",
                { [api, target, includeHidden] in
                    try await api.readMessagingChatPage(
                        target, before: cursor, after: nil, around: nil, limit: nil, includeHidden: includeHidden)
                }), mine == opening, pages.first?.earlier == cursor, let page = parsed(answer)
        else { return }
        if isOpen && !showsHidden && !list.showsHiddenInLife() { capture?(page) }
        let held = Set(messages.map(\.id))
        pages.insert(HeldPage(page.messages.reversed().filter { !held.contains($0.id) }, page.earlier), at: 0)
        isStart = page.isStart
    }

    /// The page after the newest held (opened around an older message), asked when the bottom comes near.
    public func readLater() async {
        guard isOpen, !isReadingLater, !isGoingToNewest, let cursor = later else { return }
        let mine = opening
        isReadingLater = true
        defer { if mine == opening { isReadingLater = false } }
        let includeHidden = list.showsHiddenInLife()
        let capture = isOpen && !includeHidden && !showsHidden ? list.vaultCapture : nil
        guard
            let (answer, _) = await reads.answer(
                "\(slot) later",
                { [api, target, includeHidden] in
                    try await api.readMessagingChatPage(
                        target, before: nil, after: cursor, around: nil, limit: nil, includeHidden: includeHidden)
                }), mine == opening, later == cursor, !isGoingToNewest, let page = parsed(answer)
        else { return }
        if isOpen && !showsHidden && !list.showsHiddenInLife() { capture?(page) }
        let held = Set(messages.map(\.id))
        let added = page.messages.reversed().filter { !held.contains($0.id) }
        if !added.isEmpty { isAtNewest = false }  // it lands under him
        pages.append(HeldPage(added, page.earlier))
        later = page.later
        await advanceIfDue()
    }

    /// He left the page. What it draws stays for its pop; then only the newest page does, for the next open.
    public func close() {
        opening += 1
        (isOpen, isOpening, onScreen, isReadingEarlier, isReadingLater) = (false, false, [], false, false)
        isGoingToNewest = false
        isAtNewest = true  // the next open starts at the bottom, wherever he left
        window?.cancel()
        window = nil
        warming?.cancel()
        (warming, warmed, thumbsToWarm) = (nil, [], [])
        trimming?.cancel()
        trimming = Task { [weak self, sleep] in
            do { try await sleep(Self.popLasts) } catch { return }
            guard let self, !Task.isCancelled else { return }
            trimming = nil
            trim()
        }
    }

    private func trim() {
        forgetActs()
        if showsHidden { showsHidden = false }
        if prefetched == nil { mineAtOpen = [:] }
        if later != nil {
            drop()
        } else if pages.count > 1 {
            isStart = false  // only the newest page stays: the chat's start is no longer held
            pages = Array(pages.suffix(1))
        }
    }

    func forgetActs() {
        (loops, unreadLoops) = ([:], [])
        (reacting, actFailures, unsending) = ([:], [:], [:])
        (arrivals, reactionOutOfSight) = ([], nil)
    }

    func drop() { (pages, later, isStart) = ([], nil, false) }

    // MARK: His acts on a message

    /// His reaction on its way, by message: drawn at half strength until it went, then solid until the page reads it.
    public enum ReactionChange: Equatable, Sendable {
        case adding(String, isSent: Bool)
        case removing(isSent: Bool)
    }

    /// His reactions on their way, by message.
    public internal(set) var reacting: [MessageRef: ReactionChange] = [:]
    /// Why his last act on a message didn't go ("Reaction not sent: …"), under it until his next.
    public internal(set) var actFailures: [MessageRef: String] = [:]
    /// His Unsend, by message: true while it goes, false once gone; drawn at once, before the page reads it again.
    public internal(set) var unsending: [MessageRef: Bool] = [:]
    /// Each message's last act: the next one goes once it ended, so two taps on one message never cross.
    @ObservationIgnored var acting: [MessageRef: Task<String?, Never>] = [:]

}
