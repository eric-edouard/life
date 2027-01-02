import LifeActions
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeWire
import Foundation
import Observation
import Wire

extension ChatPageStore {
    // MARK: Read on open

    @discardableResult
    private func recordShown(_ message: MessageRef, _ isShown: Bool) -> Bool {
        if isShown { onScreen.insert(message) } else { onScreen.remove(message) }
        if isShown, reactionOutOfSight?.message == message { reactionOutOfSight = nil }
        return isShown && shown.last?.message.id == message
    }

    /// Synchronous visibility update for scroll performance: avoids spawning a `Task` per message unless the newest
    /// message just came into view and may advance read-on-open.
    public func noteShown(_ message: MessageRef, _ isShown: Bool) {
        if recordShown(message, isShown) {
            Task { await advanceIfDue() }
        }
    }

    /// An offscreen arrival must become visible before the page can advance its read position.
    public func shows(_ message: MessageRef, _ isShown: Bool) async {
        recordShown(message, isShown)
        await advanceIfDue()
    }

    /// Read on open (D7, §10.4): with the chat's newest on screen and Messaging in front, each chat is read in Life
    /// through its newest, at most once per `advanceEvery`. The quiet write of `ChatListStore.readOnOpen`: no
    /// `ActionState`, a failure silent, and out of reach no call; the next poll that returns asks again.
    func advanceIfDue() async {
        guard isOpen, !isOpening, let drawn = shown.last?.message.id, onScreen.contains(drawn), later == nil,
            isInFront(),
            let newest = messages.last,
            newest.id != advancedThrough, window == nil
        else { return }
        window = Task { [weak self, sleep] in
            do { try await sleep(Self.advanceEvery) } catch { return }
            guard let self else { return }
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

    func receipts() -> [ChatAct] {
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
    func readThrough() -> [ChatMarksChange.Chat] {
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

    /// Draft and reread events can tag a message already behind the cursor. Keep the cursor
    /// invalid until a newest-page read succeeds, even when a newer request cancels this one.
    func apply(_ facts: [ChatChanged]) async {
        let chats = Set(chats)
        var reads = false
        for fact in facts
        where fact.changes.contains(.reread) || fact.changes.contains(.annotations)
            || fact.chat.map(chats.contains) == true
        {
            if isOpen, let receipt = fact.readThrough, fact.changes.contains(.receipt) {
                receive(receipt.theirs, receipt.delivered, in: fact.chat)
            }
            // A message held already changed (an edit, a reaction, a voice note's words): behind the cursor.
            let isHeld: Bool = fact.changes.contains(.message) && fact.newest.map { positions[$0.id] != nil } ?? false
            if isHeld || !Set(fact.changes).isDisjoint(with: [.annotations, .draft, .edit, .reread]) { resume = nil }
            reads = reads || fact.changes.contains { ![.typing, .receipt, .networkReach].contains($0) }
        }
        guard reads else { return }
        prefetched = nil
        if isOpen { await readNewest() }
        if isOpen, facts.contains(where: { $0.changes.contains(.edit) }) { await readPendingTranslations() }
    }

    /// Reads again the older messages whose translation was still coming: a read of the newest never reaches them.
    private func readPendingTranslations() async {
        let mine = opening
        var asked = Set(pages.last?.messages.map(\.id) ?? [])
        while let next = messages.last(where: { $0.translation?.pending == true && !asked.contains($0.id) }) {
            asked.insert(next.id)
            let includeHidden = list.showsHiddenInLife()
            guard
                let (answer, _) = await reads.answer(
                    "\(slot) translations",
                    { [api, target, includeHidden] in
                        try await api.readMessagingChatPage(
                            target, before: nil, after: nil, around: next.id, limit: nil, includeHidden: includeHidden)
                    }), mine == opening, let page = parsed(answer)
            else { return }
            let fresh = Dictionary(page.messages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            asked.formUnion(fresh.keys)
            pages = pages.map { held in
                var held = held
                held.messages = held.messages.map { fresh[$0.id] ?? $0 }
                return held
            }
        }
    }

    /// The newest page again, folded into what is held: each message it holds replaced, the new ones placed by time
    /// (one stamped before the newest held, a group member's sent offline or a merged member's late source, included).
    func readNewest() async {
        // Opened around an older message: the later pages bring it.
        guard isOpening ? around == nil : later == nil else { return }
        let resume = resume
        let mine = opening
        let includeHidden = list.showsHiddenInLife()
        let capture = isOpen && !includeHidden && !showsHidden ? list.vaultCapture : nil
        guard
            let (answer, asked) = await reads.answer(
                "\(slot) newest",
                { [api, target, includeHidden] in
                    try await api.readMessagingChatPage(
                        target, before: nil, after: resume, around: nil, limit: nil, includeHidden: includeHidden)
                }), mine == opening, isOpening || later == nil
        else { return }
        if resume != nil, case .failure(let error) = answer, error.isRefusal {
            self.resume = nil
            await readNewest()
            return
        }
        guard let page = parsed(answer)
        else { return }
        if isOpen && !showsHidden && !list.showsHiddenInLife() { capture?(page) }
        self.resume = page.resume ?? self.resume
        read.apply(.succeeded(page, asked))
        draftsRead(asked)
        // His settled tap gives way to the marks just read.
        if markRun?.isRunning != true {
            marked = nil
            list.marksStore.pageOwned.remove(target)
        }
        notice(page)
        if resume == nil { hold(page) } else { add(page) }
        receive(page.readThrough.theirs, page.readThrough.delivered, in: chats.first)
        if isOpening { await landed(page) }
        await advanceIfDue()
    }

    /// What changed since the last read: each held message it names replaced, the new ones in the newest held page.
    private func add(_ page: ChatPage) {
        var fresh = Dictionary(page.messages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        // One write, one rebuild.
        var changed = pages
        for p in changed.indices {
            changed[p].messages = changed[p].messages.map { fresh.removeValue(forKey: $0.id) ?? $0 }
        }
        let added = page.messages.reversed().filter { fresh[$0.id] != nil }
        if !added.isEmpty, !changed.isEmpty {
            changed[changed.count - 1].messages += added
        }
        pages = changed
    }

    /// One chat's read-through bounds, kept for that chat alone: a merged page's receipts never cross its members.
    func receive(_ read: MessageRef?, _ received: MessageRef?, in chat: ChatRef?) {
        guard let chat else { return }
        theirs[chat] = read ?? theirs[chat]
        delivered[chat] = received ?? delivered[chat]
    }

    /// "Hide in Life" (`isHidden`) or Show in Life again: the bubble leaves (or draws as any) at once, back if Life refuses.
    @discardableResult
    public func hide(_ message: ChatMessage, isHidden: Bool = true) async -> Bool {
        set(message.id, hidden: isHidden)
        guard await list.hide(message, isHidden: isHidden) else {
            set(message.id, hidden: !isHidden)
            return false
        }
        if isHidden { await list.vaultHide?([message.id.description]) }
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
        trimming?.cancel()
        trimming = nil
        forgetActs()
        drop()
        (read, mineAtOpen, prefetched, advancedThrough, theirs, delivered, marked) = (
            ReadState(), [:], nil, nil, [:], [:], nil
        )
    }

    func set(_ id: MessageRef, hidden: Bool) {
        for p in pages.indices {
            if let i = pages[p].messages.firstIndex(where: { $0.id == id }) { pages[p].messages[i].hidden = hidden }
        }
    }

    // MARK: His acts on a message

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

    var slot: String { "page \(target)" }

    func parsed(_ answer: Result<ChatPage, MCPError>) -> ChatPage? {
        switch answer {
        case .failure(let error):
            read.apply(.failed(error))
            return nil
        case .success(let page):
            warmThumbs(of: page)
            return page
        }
    }

    /// Thumbs read at once in a row, so many at a time.
    static let thumbsAtOnce = 4

    /// The thumbs a page brings (its photos, videos and links' pictures), read as soon as it comes so a row scrolling in
    /// finds its picture already here (`MCPClient.readChatFile` keeps the bytes in memory and shares a read under way).
    /// One run per page store, `thumbsAtOnce` at a time; the newest page's first, as the page he is heading to. Each token
    /// once; a failure is the row's own read to show.
    func warmThumbs(of page: ChatPage) {
        guard isOpen else { return }  // a prefetched page waits for its open
        let tokens = page.messages.flatMap(Self.thumbTokens).filter { warmed.insert($0).inserted }
        guard !tokens.isEmpty else { return }
        thumbsToWarm.insert(contentsOf: tokens, at: 0)
        guard warming == nil else { return }
        warming = Task { @MainActor [weak self, api] in
            await withTaskGroup(of: Void.self) { group in
                var running = 0
                while true {
                    while running < ChatPageStore.thumbsAtOnce, !Task.isCancelled,
                        let token = self?.nextThumbToWarm()
                    {
                        running += 1
                        group.addTask {
                            // Only the cache matters here: a thumb that failed is read and shown by its row.
                            do { _ = try await api.readChatFile(token: token, form: .thumb) } catch {}
                        }
                    }
                    // Done once nothing runs or waits, in the same main-actor turn: a page coming now starts a new run.
                    guard running > 0 else {
                        if !Task.isCancelled { self?.warming = nil }
                        break
                    }
                    await group.next()
                    running -= 1
                }
            }
        }
    }

    private func nextThumbToWarm() -> String? { thumbsToWarm.isEmpty ? nil : thumbsToWarm.removeFirst() }

    static func thumbTokens(of message: ChatMessage) -> [String] {
        message.files.filter { $0.present && ($0.kind == .photo || $0.kind == .video) }.map(\.token)
            + [message.link?.image].compactMap(\.self)
    }
}
