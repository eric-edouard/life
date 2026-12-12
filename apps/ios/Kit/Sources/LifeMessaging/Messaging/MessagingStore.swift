import BackgroundWork
import LifeActions
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeWire
import Foundation
import Observation
import Wire

/// The Messaging tab's reads: the chat list and the archived one, the chat pages and search, and the held poll that keeps
/// them live while Messaging is in front. The one thing `LifeStore` builds and empties. It reaches the app's one `LifeConnection` only
/// through the two closures `LifeStore` injects (the reach seam): its reads note how they ended (`noteRead`), and every
/// write asks `isOutOfReach` first. `readChatFile` is the one read never noted: a slow file is not a sleeping Mac.
@preconcurrency
@MainActor @Observable
public final class MessagingStore {
    public let list: ChatListStore
    /// `.archivedChats`' list (`read_chat_list {archived: true}`), read each time that page opens.
    public let archived: ChatListStore
    public let versionReads: ReadStore<MessageVersions>
    public let forwardReads: ReadStore<[ChatMessage]>
    public let search: ChatSearchStore
    /// Group chats' own pictures, held in memory only (S1); people's faces keep the app's `PictureCache`.
    public let chatPictures: PictureCache
    /// How each of its reads ended, as of when it was asked: `LifeStore.recordConnection`.
    @ObservationIgnored public var noteRead: (Result<Void, MCPError>, Date) -> Void {
        get { reads.noteRead }
        set { reads.noteRead = newValue }
    }
    /// Whether Life is out of reach now (`LifeStore.isOutOfReach`): every write asks it before any call.
    @ObservationIgnored public var isOutOfReach: () -> Bool {
        get { list.isOutOfReach }
        set { (list.isOutOfReach, archived.isOutOfReach) = (newValue, newValue) }
    }

    /// His answer on a card (`LifeStore.answer`, never queued): the one call every Messaging answer makes.
    @ObservationIgnored public var pairedLife: () -> PairedLife? = { nil }
    @ObservationIgnored public var answer: @MainActor (AnswerRequest) async -> ActionState<ActionProof> = { _ in .idle }
    /// His hand edit of an agent's draft (`LifeStore.commitDraftEdit`, `.sendNow`): the copy's ref and version, or nil.
    @ObservationIgnored public var commitDraftEdit: @MainActor (DraftEditSubmission) async -> AnswerResult.EditedCard? =
        {
            _ in nil
        }
    /// Hands a matter back to Life (`ThreadRequests.handBackMatter`): a changed draft a new message stopped.
    @ObservationIgnored public var handBackMatter: @MainActor (String) async -> Void = { _ in }

    @ObservationIgnored private let event: @Sendable (String, [String: String]) -> Void
    @ObservationIgnored private let api: any LifeAPI
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private let reads: LatestRead
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private let calendar: Calendar
    /// Every chat page opened under this pairing, each keeping its newest page while closed.
    @ObservationIgnored private var recentChats: [ChatPageTarget] = []
    public static let maxClosedChats = 8
    @ObservationIgnored private var pages: [ChatPageTarget: ChatPageStore] = [:]
    @ObservationIgnored private var chatSends: [ChatPageTarget: ChatSends] = [:]
    @ObservationIgnored private var poll: Task<Void, Never>?
    @ObservationIgnored private var prefetch: Task<Void, Never>?
    @ObservationIgnored private var badge: Task<Void, Never>?
    /// Where the held poll goes on from; nil: from now.
    @ObservationIgnored private var cursor: String?
    /// Whether the app is in front, and its tab: what `follow` last saw.
    @ObservationIgnored private var front: (isActive: Bool, tab: AppTab) = (false, .life)

    /// How long a held poll waits for news.
    static let pollWait: Duration = .milliseconds(50_000)
    /// How long after a failed poll the next one goes.
    static let pollRetry: Duration = .seconds(5)
    /// How often the tab badge is read while Life is selected.
    static let badgeEvery: Duration = .seconds(60)

    @preconcurrency
    public init(
        api: any LifeAPI, generation: PairingGeneration, rows: MessagingRows = .chat, cache: ReadCache? = nil,
        now: @escaping @Sendable () -> Date = { Date() }, calendar: Calendar = .autoupdatingCurrent,
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        event: @escaping @Sendable (String, [String: String]) -> Void = { _, _ in }
    ) {
        self.event = event
        let reads = LatestRead(generation: generation, now: now)
        (self.api, self.reads, self.sleep, self.calendar, self.now) = (api, reads, sleep, calendar, now)
        versionReads = ReadStore(generation: generation, capacity: 40)
        forwardReads = ReadStore(generation: generation, capacity: 40)
        let marks = ChatMarksStore(now: now)
        list = ChatListStore(
            isArchived: false, rows: rows, api: api, reads: reads, calendar: calendar, sleep: sleep, cache: cache,
            marks: marks)
        archived = ChatListStore(
            isArchived: true, rows: rows, api: api, reads: reads, calendar: calendar, sleep: sleep, marks: marks)
        chatPictures = PictureCache(directory: nil, api: api)
        search = ChatSearchStore(list: list, api: api, reads: reads, sleep: sleep)
        list.isUnpairedToSend = { [weak self] in self?.isUnpairedToSend == true }
        archived.isUnpairedToSend = { [weak self] in self?.isUnpairedToSend == true }
        list.isPolling = { [weak self] in self?.poll != nil }
        list.didRead = { [weak self] in self?.prefetchPages() }
    }

    /// The top six newest pages, read one at a time off the tap path; no read marks or receipts.
    private func prefetchPages() {
        prefetch?.cancel()
        let rows = Array(list.rows.prefix(6)).filter { page($0.target).needsPrefetch(newest: $0.last.id) }
        let pairing = reads.generation.current
        prefetch = Task { [weak self] in
            guard let self else { return }
            for row in rows {
                guard !Task.isCancelled, reads.generation.current == pairing else { return }
                let page = page(row.target)
                guard
                    let (answer, _) = await reads.answer(
                        "prefetch \(row.target)",
                        { [api] in
                            try await api.readChatPage(row.target, before: nil, after: nil, around: nil, limit: 20)
                        }), !Task.isCancelled, reads.generation.current == pairing,
                    case .success(let value) = answer
                else { continue }
                page.seed(value)
            }
        }
    }

    /// The chat page of `target`, the same one each time: open it with `open`, and `close` it when he leaves.
    public func page(_ target: ChatPageTarget) -> ChatPageStore {
        touch(target)
        if let page = pages[target] { return page }
        let page = ChatPageStore(
            target: target, list: list, archived: archived, api: api, reads: reads, calendar: calendar, sleep: sleep
        ) { [weak self] in self?.front.isActive == true && self?.front.tab == .messaging }
        pages[target] = page
        return page
    }

    /// The Sends of `target`'s page, the same each time.
    public func sends(_ target: ChatPageTarget) -> ChatSends {
        touch(target)
        if let sends = chatSends[target] { return sends }
        let sends = ChatSends(
            now: now, newest: { [weak self] in self?.pages[target]?.newest(in: $0) },
            handBackMatter: { [weak self] in await self?.handBackMatter($0) }
        ) { [weak self] answer, asked in
            await self?.answerSend(answer, in: target, asked: asked) ?? .outOfReach
        }
        chatSends[target] = sends
        return sends
    }

    /// This phone is not paired to send from Messaging (spec 5.1): every send and chat act waits for pairing again.
    public var isUnpairedToSend: Bool { list.read.value?.owner?.sendsFromHere == false }

    /// Whether `target` may send through `source` now: this phone paired to send, Life in reach and that network accepting attempts,
    /// as its page (else the list) last said. Connecting and legacy ok allow the same attempts as before.
    public func canSend(in target: ChatPageTarget, through source: String) -> Bool {
        guard !isOutOfReach(), !isUnpairedToSend else { return false }
        let chat = pages[target]?.read.value?.chat
        let state =
            chat?.ref?.source == source
            ? chat?.networkReach.state
            : list.read.value?.networkReach.first { $0.source == source }?.reach.state
        return state == .ready || state == .connecting || state == .ok
    }

    /// The one Messaging answer entry (§10.3): Life's and the chat network's reach (Life's alone for an answer that
    /// sends nothing) are asked before each call, and out
    /// of reach nothing more is called (no queue, no repeat), so the words go back to the composer. A typed card is
    /// asked seen up to the messages of its second the page shows (`sameSecond`), and `asked` told its ref at once.
    @preconcurrency
    public func answerSend(
        _ answer: ChatAnswer, in target: ChatPageTarget, asked: @MainActor (String, String) -> Void = { _, _ in }
    ) async -> ChatAnswerEnd {
        let source: String? =
            switch answer {
            case .typed(let card): card.draft.channel
            case .card, .sendsNothing, .editThenSend:
                pages[target]?.read.value?.chat.ref?.source ?? target.chatRef?.source
                    ?? pages[target]?.read.value?.chat.sendVia?.first?.source
            }
        let isReachable = { [self] in
            if case .sendsNothing = answer { return !isOutOfReach() }
            return source.map { canSend(in: target, through: $0) } ?? false
        }
        guard isReachable() else { return .outOfReach }
        guard let paired = pairedLife() else { return .outOfReach }
        let request: AnswerRequest
        switch answer {
        case .typed(var card):
            card.sameSecond =
                card.sameSecond
                ?? card.seenUpTo.flatMap { pages[target]?.sameSecond(as: $0) }.flatMap { $0.isEmpty ? nil : $0 }
            do {
                let typed = try await api.submitOwnerComposedMessage(card, for: paired.target)
                asked(typed.ref, typed.cardVersion)
                request = AnswerRequest(
                    ref: typed.ref, options: [OwnerComposedMessage.send], cardVersion: typed.cardVersion)
            } catch {
                return isReachable() ? .notAsked(MCPError.of(error).reason) : .outOfReach
            }
        case .card(let card), .sendsNothing(let card):
            request = card
        case .editThenSend(let submission, let option):
            guard let copy = await commitDraftEdit(submission) else {
                return isReachable() ? .notAsked("Your change wasn’t kept. Nothing was sent.") : .outOfReach
            }
            request = AnswerRequest(ref: copy.ref, options: [option], cardVersion: copy.cardVersion)
        }
        guard isReachable() else { return .outOfReach }
        return .answered(ref: request.ref, await self.answer(request))
    }

    /// One of his content-free acts (`act_in_chat`: his typing, an unreact, an unsend): with Life out of reach or the
    /// chat's network not `ok` it is never called. His typing ignores the end (the network's own timeout clears his
    /// dots); the others show it.
    @discardableResult public func act(_ act: ChatAct) async -> ChatActEnd {
        guard canSend(in: .chat(act.chat), through: act.chat.source) else { return .outOfReach }
        do {
            let answer = try JSONDecoder.wire.decode(ChatActAnswer.self, from: Data(try await api.actInChat(act).utf8))
            if let refused = answer.refused { return .notDone(refused) }
            if let unsure = answer.unsure { return .unsure(unsure) }
            return .done
        } catch {
            return isOutOfReach() ? .outOfReach : .notDone(MCPError.of(error).reason)
        }
    }

    /// His reaction `key` on `message` (§5.5): a typed card in the message's own chat, asked then answered at once
    /// through the one entry, never behind the page's other Sends.
    public func react(_ key: String, on message: ChatMessage, in target: ChatPageTarget) async -> ChatAnswerEnd {
        await answerSend(.typed(.reaction(key, on: message)), in: target)
    }

    /// The messages of `chat`'s newest second now, newest first (`read_messaging_chat_page`): a forward's preview's last line,
    /// and what it is seen up to; empty when the chat has none, nil when another pairing began.
    public func newestSecond(in chat: ChatRef) async -> Result<[ChatMessage], MCPError>? {
        let outcome = await forwardReads.read(
            key: chat.description, now: now,
            fetch: { [api] _ in
                let page = try await api.readChatPage(.chat(chat), before: nil, after: nil, around: nil, limit: 30)
                let second = page.messages.first.map { $0.at.timeIntervalSince1970.rounded(.down) }
                return .value(
                    Array(page.messages.prefix { $0.at.timeIntervalSince1970.rounded(.down) == second }), raw: "")
            },
            note: { [reads] event, asked in
                switch event {
                case .succeeded: reads.noteRead(.success(()), asked)
                case .failed(let error): reads.noteRead(.failure(error), asked)
                case .started: break
                }
            })
        if outcome == .stalePairing { return nil }
        if let value = forwardReads[chat.description].value { return .success(value) }
        return .failure(.unreadable)
    }

    /// `message` forwarded into `chat` exactly as previewed (§10.5 "Forward…"): its digest over its words and its
    /// files' bytes as read now, seen up to `seen` (the newest second the preview read there), asked and answered at
    /// once.
    public func forward(_ message: ChatMessage, into chat: ChatRef, seen: [ChatMessage]) async -> ChatAnswerEnd {
        guard canSend(in: .chat(chat), through: chat.source) else { return .outOfReach }
        var bytes: [Data] = []
        for file in message.files {
            do { bytes.append(try await api.readChatFile(token: file.token, form: .full)) } catch {
                return isOutOfReach() ? .outOfReach : .notAsked("Couldn’t read the file to forward. Nothing was sent.")
            }
        }
        let digest = ForwardDigest.of(text: message.text, files: bytes)
        var card = OwnerComposedMessage.forward(message.id, digest: digest, into: chat, seenUpTo: seen.first?.id)
        card.sameSecond = seen.count > 1 ? seen.dropFirst().map(\.id.description) : nil
        return await answerSend(.typed(card), in: .chat(chat))
    }

    /// A voice note's word timings (`read_voice_note_transcript`), nil when it has none or can't be heard now.
    public func voiceNoteWords(of message: MessageRef) async -> [[Int64]]? {
        guard !isOutOfReach(), let heard = try? await api.readVoiceNoteWords(message: message), !heard.words.isEmpty
        else { return nil }
        return heard.words
    }

    /// "Better wording" (§6.3): his `text` in `language` as he writes in `chat`, from his provider; the reason when not.
    public func betterWording(_ text: String, into language: String, in chat: ChatRef) async -> Result<String, MCPError>
    {
        guard !isOutOfReach() else { return .failure(.unreachable) }
        do {
            let answer = try await api.translateText(text, into: language, chat: chat)
            return .success(answer.text)
        } catch {
            return .failure(MCPError.of(error))
        }
    }

    /// Messaging's path changed: every open chat page whose target no page on it shows closes. Two pages of one chat
    /// share its store, so one of them leaving never closes the other's.
    public func closePages(notIn shown: Set<ChatPageTarget>) {
        for (target, page) in pages where page.isOpen && !shown.contains(target) { page.close() }
        pruneClosedChats()
    }

    private func touch(_ target: ChatPageTarget) {
        recentChats.removeAll { $0 == target }
        recentChats.append(target)
        pruneClosedChats()
    }

    private func pruneClosedChats() {
        let closed = recentChats.filter { pages[$0]?.isOpen != true && chatSends[$0]?.hasUnfinishedWork != true }
        for target in closed.dropLast(Self.maxClosedChats) {
            pages.removeValue(forKey: target)
            chatSends.removeValue(forKey: target)
            recentChats.removeAll { $0 == target }
        }
    }

    /// The app came forward or went away, or the tab changed. Active with Messaging selected: the held poll, and no
    /// badge reads (the list is live). Active with Life selected: the badge read now and every `badgeEvery`, no poll.
    /// In the background: neither.
    public func follow(isActive: Bool, tab: AppTab) {
        front = (isActive, tab)
        if !isActive {
            prefetch?.cancel(); prefetch = nil
            event("background.budget", BackgroundBudgetMeter(.messaging).fields)
        }
        let polls = isActive && tab == .messaging
        let badges = isActive && tab == .life
        if !polls {
            poll?.cancel()
            poll = nil
        } else if poll == nil {
            poll = Task { [weak self] in await self?.pollWhileInFront() }
        }
        if polls { Task { await advancePages() } }  // back in Messaging: read on open where the newest is on screen
        if !badges {
            badge?.cancel()
            badge = nil
        } else if badge == nil {
            badge = Task { [weak self] in await self?.readBadgeWhileActive() }
        }
    }

    /// Page one before the app's other reads on Messaging; on Life, seed the owner's languages when none are held.
    /// Joins the tab's own read. RootView calls this only while paired.
    public func readListFirst(on tab: AppTab) async {
        guard list.read.phase != .loaded, tab == .messaging || list.read.value?.owner == nil else { return }
        await list.refresh()
    }

    /// His "Show chats by": both lists read again in that shape; an open chat page stays.
    public func show(by rows: MessagingRows) async {
        await list.show(by: rows)
        await archived.show(by: rows)
    }

    /// A card's push came: the badge read again (Messaging, in front, is already live).
    public func cardPushed() async {
        guard front == (true, .life) else { return }
        await list.refresh(isAfterChange: true)
    }

    /// A chat file's bytes in one form. Never noted in `LifeConnection`: a slow `playable` is not a sleeping Mac.
    public func readChatFile(token: String, form: ChatFileForm) async throws -> Data {
        try await api.readChatFile(token: token, form: form)
    }

    /// A suggestion push's quick suggestions (a draft-ready tap), from the Life `target` names, in memory; its answer
    /// noted on the reach seam. Nil: an answer this build doesn't read.
    public func suggestions(pushId: String, from target: PairingTarget) async throws -> QuickSuggestions? {
        let asked = reads.now()
        do {
            let text = try await api.readQuickSuggestions(pushId: pushId, for: target)
            reads.noteRead(.success(()), asked)
            return text
        } catch {
            reads.noteRead(.failure(MCPError.of(error)), asked)
            throw error
        }
    }

    /// An edited message's versions (`read_message_versions`), oldest first; nil when another pairing began meanwhile.
    public func versions(of message: MessageRef) async -> Result<MessageVersions, MCPError>? {
        let outcome = await versionReads.read(
            key: message.description, now: now,
            fetch: { [api] _ in try await api.readMessageVersions(message: message) },
            note: { [reads] event, asked in
                switch event {
                case .succeeded: reads.noteRead(.success(()), asked)
                case .failed(let error): reads.noteRead(.failure(error), asked)
                case .started: break
                }
            })
        if outcome == .stalePairing { return nil }
        if let value = versionReads[message.description].value { return .success(value) }
        switch versionReads[message.description].phase {
        case .unreachable: return .failure(.unreachable)
        case .notPaired: return .failure(.notPaired)
        case .failed(let reason): return .failure(.failed(reason))
        default: return .failure(.unreadable)
        }
    }

    /// Another pairing, or none: every list empties, and the loops start again under the new one.
    public func startOver(cache: ReadCache? = nil) {
        versionReads.startOver()
        forwardReads.startOver()
        list.cache?.clear()
        list.cache = cache
        api.clearChatFileCache()
        poll?.cancel()
        badge?.cancel()
        prefetch?.cancel()
        prefetch = nil
        (poll, badge, cursor) = (nil, nil, nil)
        for store in [list, archived] {
            store.empty()
            store.markRuns.startOver(pairing: reads.generation.current)
        }
        pages.values.forEach { $0.empty() }
        pages = [:]
        recentChats = []
        chatSends = [:]
        search.empty()
        chatPictures.forgetAsked()
        follow(isActive: front.isActive, tab: front.tab)
    }

    // MARK: Loops

    private func readBadgeWhileActive() async {
        while !Task.isCancelled {
            await list.refresh()
            do { try await sleep(Self.badgeEvery) } catch { return }
        }
    }

    /// One held poll at a time: news applied and polled again at once; a failure noted, polled again after `pollRetry`.
    /// Any failure but the way there (a refused cursor after a Life.app update, an answer not understood) drops the
    /// cursor and reads the list whole, as a `reread` does: else the same refused cursor is asked forever.
    private func pollWhileInFront() async {
        while !Task.isCancelled {
            let cursor = cursor
            guard
                let (answer, _) = await reads.answer(
                    "chat.changed",
                    { [api] in
                        try await api.pollChatChanges(cursor: cursor, wait: Self.pollWait)
                    })
            else { continue }  // another pairing began: poll it from now
            guard !Task.isCancelled else { return }
            let news: ChatChangedPoll
            do { news = try answer.get() } catch {
                if case .refused = error {
                    self.cursor = nil
                    await list.refresh(isWhole: true)
                }
                do { try await sleep(Self.pollRetry) } catch { return }
                continue
            }
            self.cursor = news.cursor
            await apply(news.events.map(\.data))
            // Life answered: a list, page or search asked out of reach is asked again; a read on open refused out of
            // reach goes now.
            for store in [list, archived] where store.read.isUnreachable { await store.refresh() }
            for page in pages.values { await page.openIfUnreached() }
            await search.searchIfUnreached()
            await advancePages()
        }
    }

    private func advancePages() async {
        for page in pages.values { await page.advanceIfDue() }
    }

    /// `chat.changed` facts: typing redrawn from the payload alone; each open chat page takes its own; a `reread` reads
    /// the list whole; any other fact (a receipt included: it carries his unread count) reads page one `ifNot`, once per
    /// batch.
    func apply(_ facts: [ChatChanged]) async {
        if facts.contains(where: { $0.changes.contains { ![.typing, .receipt, .networkReach].contains($0) } }) {
            prefetch?.cancel()
        }
        var (readsList, isWhole) = (false, false)
        for fact in facts {
            if !Set(fact.changes).isDisjoint(with: [.edit, .marks, .reread]) {
                list.cache?.clear()
                api.clearChatFileCache()
            }
            if let chat = fact.chat, fact.changes.contains(.typing) {
                list.noteTyping(fact.typing ?? [], in: chat)
            }
            isWhole = isWhole || fact.changes.contains(.reread)
            readsList = readsList || fact.changes.contains { $0 != .typing }
        }
        for page in pages.values { await page.apply(facts) }
        if readsList { await list.refresh(isWhole: isWhole, isAfterChange: true) }
    }
}
