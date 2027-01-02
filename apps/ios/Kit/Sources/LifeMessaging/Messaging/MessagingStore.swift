import LifeCache
import BackgroundWork
import LifeActions
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeWire
import CryptoKit
import Foundation
import Observation
import Wire

extension NetworkReach {
    /// A permission warning can also be signed_out. Only the matching bridge can offer sign-in.
    public func reconnectPage(for source: String, integrations: IntegrationList?, card: RequestForOwner?)
        -> SettingsPlace?
    {
        guard state == .signedOut,
            let integration = integrations?.integration("network:\(source)"),
            integration.canReconnectFromPhone == true, !integration.needsFullDiskAccess,
            card?.signInPINRef(for: source) == nil
        else { return nil }
        return .reconnectNetwork(source)
    }

    /// The step only the computer can do for a stopped network: its missing permission, else its own setup. Nil where
    /// this computer offers none (Windows has no Full Disk Access), or where the phone signs in itself.
    public func computerStep(for source: String, integrations: IntegrationList?, settings: SettingsView?) -> MacStep? {
        guard state == .signedOut, let integration = integrations?.integration(ofNetwork: source),
            integration.isStoppedByAccess || integration.canReconnectFromPhone != true,
            let step = settings?.macStep(
                integration.isStoppedByAccess ? MacStep.fullDiskAccessID : "network:\(source)"),
            step.status.needsHim || step.status == .waiting
        else { return nil }
        return step
    }
}

/// What holds a Send that only he can lift (`MessagingStore.sendBlocker`).
public enum SendBlocker: Sendable, Equatable { case unpaired, signedOut }

/// Where he lifts it (`MessagingStore.sendRecovery`), or what refused his last Send (`DraftBarState.notSent`).
public enum SendRecovery: Sendable, Equatable {
    case pair
    case reconnect(SettingsPlace)
    /// The sign-in card that holds the PIN.
    case showPIN(String)
    /// The Google account a mail goes from.
    case signInToGoogle(String)
    /// The Mac app a draft goes through, which Life may not use.
    case allowAutomation(AnswerResult.AutomationTarget)
}

/// Shared chat reads and sends. A slow file download never marks the Mac unreachable.
@preconcurrency
@MainActor @Observable
public final class MessagingStore {
    public let codes = OwnerCodes()

    func bindCodes(capture: ((ChatPage) -> Void)?) {
        for store in [list, archived] + Array(filtered.values) {
            store.vaultCapture = capture
            store.vaultHide = { [weak self] refs in await self?.codes.invalidate(refs) }
        }
    }

    public let list: ChatListStore
    /// Archived chats have a separate cursor.
    public let archived: ChatListStore
    public let versionReads: ReadStore<MessageVersions>
    public let forwardReads: ReadStore<[ChatMessage]>
    /// The forwards claimed since the app opened, for the screen to follow; `forwardClaims` on disk outlives it.
    private var claimedForwards: Set<String> = []
    /// Where the claims are kept, as digests alone: no chat and no message can be read from them. Nil keeps none.
    @ObservationIgnored private let forwardClaims: UserDefaults?
    private static let forwardClaimsKey = "messaging.forwardClaims"
    /// Report read results to the shared reachability check.
    @ObservationIgnored public var noteRead: (Result<Void, MCPError>, Date) -> Void {
        get { reads.noteRead }
        set { reads.noteRead = newValue }
    }
    @ObservationIgnored public var isOutOfReach: () -> Bool {
        get { list.isOutOfReach }
        set { (list.isOutOfReach, archived.isOutOfReach) = (newValue, newValue) }
    }
    /// Temporary UI reveal ("Show hidden"): propagated to list, archived, filter and page reads; never cached on disk.
    @ObservationIgnored public var showsHiddenInLife: () -> Bool {
        get { list.showsHiddenInLife }
        set {
            list.showsHiddenInLife = newValue
            archived.showsHiddenInLife = newValue
            for store in filtered.values { store.showsHiddenInLife = newValue }
        }
    }

    /// Current pairing, checked before acting on a notification.
    @ObservationIgnored public var pairedLife: () -> PairedLife? = { nil }
    @ObservationIgnored public var answer: @MainActor (AnswerRequest, PairedLife) async -> ActionState<ActionProof> = {
        _, _ in .idle
    }
    /// His hand edit of an agent's draft (`LifeStore.commitDraftEdit`, `.sendNow`): the copy's ref and version, or nil.
    @ObservationIgnored public var commitDraftEdit:
        @MainActor (DraftEditSubmission, PairedLife) async -> AnswerResult.EditedCard? = { _, _ in nil }

    @ObservationIgnored private let event: @Sendable (String, [String: String]) -> Void
    @ObservationIgnored private let api: any LifeMessagingAPI & OwnerRequestAnswerLifeAPI
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private let reads: LatestRead
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private let calendar: Calendar
    /// Every chat page opened under this pairing, each keeping its newest page while closed.
    @ObservationIgnored private var recentChats: [ChatPageTarget] = []
    public static let maxClosedChats = 8
    @ObservationIgnored private var pages: [ChatPageTarget: ChatPageStore] = [:]
    @ObservationIgnored private var chatSends: [ChatPageTarget: ChatSends] = [:]
    /// The drafts a message of his took the place of (`ChatSends.takesPlace(of:)`), over every chat: the chat list's row and
    /// the request's row in the thread read it with no chat opened.
    public private(set) var replacedDrafts: [String: [String]] = [:]
    /// What each chat filter keeps out, by its id, as its Settings page asked.
    @ObservationIgnored private var filtered: [String: ChatListStore] = [:]
    @ObservationIgnored private var poll: Task<Void, Never>?
    @ObservationIgnored private var prefetch: Task<Void, Never>?
    @ObservationIgnored private var badge: Task<Void, Never>?
    @ObservationIgnored private var cursor: String?
    @ObservationIgnored private var front: (visibility: LiveReadVisibility, tab: AppTab) = (.offScreen, .life)

    static let pollWait: Duration = .milliseconds(50_000)
    static let pollRetry: Duration = .seconds(5)
    static let badgeEvery: Duration = .seconds(60)

    @preconcurrency
    public init(
        api: any LifeMessagingAPI & OwnerRequestAnswerLifeAPI, generation: PairingGeneration,
        rows: MessagingRows = .chat, cache: ReadCache? = nil,
        forwardClaims: UserDefaults? = nil,
        now: @escaping @Sendable () -> Date = { Date() }, calendar: Calendar = .autoupdatingCurrent,
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        event: @escaping @Sendable (String, [String: String]) -> Void = { _, _ in }
    ) {
        self.event = event
        self.forwardClaims = forwardClaims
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
        list.isUnpairedToSend = { [weak self] in self?.isUnpairedToSend == true }
        archived.isUnpairedToSend = { [weak self] in self?.isUnpairedToSend == true }
        list.isPolling = { [weak self] in self?.poll != nil }
        list.didRead = { [weak self] in self?.prefetchPages() }
        list.didChangeFilters = { [weak self] in
            guard let self else { return }
            for store in [archived] + Array(filtered.values) { await store.refresh(isAfterChange: true) }
        }
    }

    /// The chats one chat filter keeps out of his list, each on its own row with why.
    public func caught(by filterId: String) -> ChatListStore {
        if let store = filtered[filterId] { return store }
        let store = ChatListStore(
            isArchived: true, rows: .chat, api: api, reads: reads, calendar: calendar, sleep: sleep,
            marks: list.marksStore, filterId: filterId)
        store.isOutOfReach = { [weak self] in self?.isOutOfReach() == true }
        store.showsHiddenInLife = { [weak self] in self?.showsHiddenInLife() == true }
        store.vaultCapture = list.vaultCapture
        store.vaultHide = list.vaultHide
        filtered[filterId] = store
        return store
    }

    /// "Keep in my list" on a chat a filter caught: unarchived in Life, which no filter undoes; then his list is read again.
    @discardableResult
    public func keepInList(_ row: ChatRow, from filterId: String) async -> Bool {
        guard await caught(by: filterId).mark(row, .unarchive) else { return false }
        await list.refresh(isAfterChange: true)
        return true
    }

    /// The top six newest pages, read one at a time off the tap path; no read marks or receipts.
    private func prefetchPages() {
        prefetch?.cancel()
        // Never prefetch hidden conversations into memory while temporary Show hidden is active.
        guard !showsHiddenInLife() else { return }
        let rows = Array(list.rows.prefix(6)).filter { page($0.target).needsPrefetch(newest: $0.last.id) }
        let pairing = reads.generation.current
        prefetch = Task { [weak self] in
            guard let self else { return }
            for row in rows {
                guard !Task.isCancelled, reads.generation.current == pairing else { return }
                await seed(row.target)
            }
        }
    }

    private func seed(_ target: ChatPageTarget) async {
        let (page, pairing) = (page(target), reads.generation.current)
        guard
            let (answer, _) = await reads.answer(
                "prefetch \(target)",
                { [api] in
                    try await api.readMessagingChatPage(target, before: nil, after: nil, around: nil, limit: 20)
                }), !Task.isCancelled, reads.generation.current == pairing,
            case .success(let value) = answer
        else { return }
        page.seed(value)
    }

    /// What a composer outside the chat's page needs before he sends (its language, what it takes, his own languages);
    /// no read marks or receipts.
    public func prepareToSend(in target: ChatPageTarget) async {
        if list.read.value?.owner == nil { await list.refresh() }
        guard !page(target).isOpen else { return }
        await seed(target)
    }

    /// Cancels/fences in-flight reads and drops closed (or all) pages, version/forward reads, decoded media, and
    /// optionally in-memory/disk lists (`includeLists`).
    public func purgeHiddenCaches(closeOpenPages: Bool = false, includeLists: Bool = true) {
        prefetch?.cancel()
        prefetch = nil
        reads.invalidate()
        versionReads.startOver()
        forwardReads.startOver()
        if includeLists {
            list.purgeInMemoryAndDisk()
            archived.purgeInMemoryAndDisk()
            for store in filtered.values { store.purgeInMemoryAndDisk() }
        }
        if closeOpenPages {
            pages.values.forEach { $0.empty() }
            pages = [:]
            recentChats = []
        } else {
            for (target, page) in pages where !page.isOpen {
                page.empty()
                pages.removeValue(forKey: target)
            }
            recentChats.removeAll { pages[$0] == nil }
        }
        api.clearChatFileCache()
        NotificationCenter.default.post(name: Self.decodedChatFilesDropped, object: nil)
    }

    /// Read-only lookup of a chat page already in memory without allocating a new store.
    public func pageIfLoaded(_ target: ChatPageTarget) -> ChatPageStore? {
        pages[target]
    }

    /// The chat's row in a list he holds: what its page shows before its first read.
    public func heldRow(_ target: ChatPageTarget) -> ChatRow? {
        list.rows.first { $0.target == target } ?? archived.rows.first { $0.target == target }
    }

    public func page(_ target: ChatPageTarget) -> ChatPageStore {
        touch(target)
        if let page = pages[target] { return page }
        let page = ChatPageStore(
            target: target, list: list, archived: archived, api: api, reads: reads, calendar: calendar, sleep: sleep
        ) { [weak self] in self?.front.visibility == .active && self?.front.tab == .messaging }
        page.reconcileSends = { [weak self] in self?.chatSends[target]?.shown(messages: $0) }
        page.draftsRead = { [weak self] in self?.chatSends[target]?.readPage(asked: $0) }
        page.isRising = { [weak self] in self?.chatSends[target]?.standsIn(for: $0) == true }
        pages[target] = page
        return page
    }

    public func sends(_ target: ChatPageTarget) -> ChatSends {
        touch(target)
        if let sends = chatSends[target] { return sends }
        let sends = ChatSends(
            now: now, newest: { [weak self] in self?.pages[target]?.newest(in: $0) }
        ) { [weak self] answer, channel, asked in
            await self?.answerSend(answer, in: target, channel: channel, asked: asked) ?? .outOfReach
        }
        sends.rose = { [weak self] in self?.pages[target]?.rebuildDisplay() }
        sends.replacedChanged = { [weak self] in self?.readReplacedDrafts() }
        chatSends[target] = sends
        return sends
    }

    /// Life's thread was read, asked at `asked` (`ChatSends.readThread`).
    public func readThread(asked: Date) { chatSends.values.forEach { $0.readThread(asked: asked) } }

    private func readReplacedDrafts() {
        let now = chatSends.values.reduce(into: [String: [String]]()) { $0.merge($1.replaced) { $1 } }
        if now != replacedDrafts { replacedDrafts = now }
    }

    /// This phone is not paired to send from Messaging (spec 5.1): every send and chat act waits for pairing again.
    public var isUnpairedToSend: Bool { list.read.value?.owner.sendsFromHere == false }

    /// Check pairing, Life and network reach. Connecting permits an attempt, unknown does not.
    public func canSend(in target: ChatPageTarget, through source: String) -> Bool {
        guard !isOutOfReach(), !isUnpairedToSend else { return false }
        let state = reach(through: source, in: target)?.state
        return state == .ready || state == .connecting
    }

    /// Whether a draft card's outgoing answer can go now: Life in reach, and the draft's own network (`channel`) up.
    /// Mail (no chat network) and a chat list not read yet keep Life's own reach check alone.
    public func canSendDraft(through channel: String?, in target: ChatPageTarget? = nil) -> Bool {
        guard !isOutOfReach() else { return false }
        guard let channel else { return true }
        if let target, pages[target]?.networkReachSource == channel {
            return canSend(in: target, through: channel)
        }
        guard let reach = list.read.value?.networkReach else { return true }
        guard !isUnpairedToSend else { return false }
        let state = reach.first { $0.source == channel }?.reach.state
        return state == nil || state == .ready || state == .connecting
    }

    /// Why a draft card's Send can't go now, in one plain line under it (nil: it can): Send is never off unexplained.
    public func whyNotSendDraft(through channel: String?, in target: ChatPageTarget? = nil) -> String? {
        guard !canSendDraft(through: channel, in: target) else { return nil }
        if isOutOfReach() { return "Sending needs your computer." }
        if isUnpairedToSend { return "Pair again to send from this phone." }
        let name = NetworkName.name(channel)
        return reach(through: channel, in: target)?.notice(name).map { "\($0)." } ?? "\(name) isn’t connected."
    }

    /// What holds a Send until he acts: this phone's pairing, then its network's sign-in. Nil for anything that isn't
    /// known to be one of the two (Life out of reach, a network down or still connecting, a state not read).
    public func sendBlocker(through channel: String?, in target: ChatPageTarget? = nil) -> SendBlocker? {
        guard let channel, !isOutOfReach() else { return nil }
        if isUnpairedToSend { return .unpaired }
        return reach(through: channel, in: target)?.state == .signedOut ? .signedOut : nil
    }

    /// The page that lifts `sendBlocker`; nil where this phone has none (a permission only the computer can give).
    /// `card`: the network's open sign-in card, whose PIN comes first.
    public func sendRecovery(
        through channel: String?, in target: ChatPageTarget? = nil, integrations: IntegrationList?,
        card: RequestForOwner?
    ) -> SendRecovery? {
        guard let channel, let blocker = sendBlocker(through: channel, in: target) else { return nil }
        guard blocker == .signedOut else { return .pair }
        guard integrations?.integration("network:\(channel)")?.needsFullDiskAccess != true else { return nil }
        if let ref = card?.signInPINRef(for: channel) { return .showPIN(ref) }
        return reach(through: channel, in: target)?
            .reconnectPage(for: channel, integrations: integrations, card: card).map(SendRecovery.reconnect)
    }

    private func reach(through source: String?, in target: ChatPageTarget?) -> NetworkReach? {
        guard let source else { return nil }
        if let target, let page = pages[target], page.networkReachSource == source {
            return page.networkReach
        }
        return list.read.value?.networkReach.first { $0.source == source }?.reach
    }

    /// The one client send of a draft card, wherever it shows (plan 2026-12-18-unified-draft, decision 7): the card's
    /// answer by its ref, never queued. Reach is checked again before acting: a typed card on its chat's network; a
    /// draft card's outgoing answer on the draft's own `channel` (nil: mail, Life's reach alone), else on the chat
    /// page's network; his edit and any answer that sends nothing on Life alone. `asked` hears the typed card's ref first.
    @preconcurrency
    public func answerSend(
        _ answer: ChatAnswer, in target: ChatPageTarget?, channel: String? = nil,
        asked: @MainActor (String, String) -> Void = { _, _ in /* no one waits on the new ref */ }
    ) async -> ChatAnswerEnd {
        func isReachable() -> Bool {
            switch answer {
            case .sendsNothing, .edit: return !isOutOfReach()
            case .typed(let card):
                return target.map { canSend(in: $0, through: card.draft.channel) } ?? false
            case .card:
                if let channel { return canSendDraft(through: channel, in: target) }
                guard let target else { return canSendDraft(through: nil) }
                let chat: ChatPageChat? = pages[target]?.read.value?.chat
                let source: String? = chat?.ref?.source ?? target.chatRef?.source ?? chat?.sendVia?.first?.source
                return source.map { canSend(in: target, through: $0) } ?? false
            }
        }
        guard isReachable(), let paired = pairedLife() else { return .outOfReach }
        let request: AnswerRequest
        switch answer {
        case .typed(var card):
            guard let target else { return .outOfReach }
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
        case .edit(let submission):
            guard let edited = await commitDraftEdit(submission, paired) else {
                await refreshDraft(in: target)
                return isReachable() ? .notAsked("Your change wasn’t kept. Nothing was sent.") : .outOfReach
            }
            await refreshDraft(in: target)
            return .answered(ref: edited.ref, .idle)
        }
        guard isReachable() else { return .outOfReach }
        let outcome: ActionState<ActionProof> = await self.answer(request, paired)
        if case .typed = answer, let target {
            // The drafts it withdrew go from the page and from the chat list.
            Task { await refreshDraft(in: target) }
        } else {
            await refreshDraft(in: target)
        }
        return .answered(ref: request.ref, outcome)
    }

    private func refreshDraft(in target: ChatPageTarget?) async {
        guard !isOutOfReach() else { return }
        if let target { await pages[target]?.refreshDraftState() }
        await list.refresh(isAfterChange: true)
    }

    /// Typing expires on the network. Show failures for other chat acts.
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

    /// Reactions use the typed card path without waiting behind text sends.
    public func react(_ key: String, on message: ChatMessage, in target: ChatPageTarget) async -> ChatAnswerEnd {
        await answerSend(.typed(.reaction(key, on: message)), in: target)
    }

    /// Whether a tapped `msg:` ref may open on a chat page, told with no read: Life is in reach and its source is one
    /// Messaging's list names (kept across launches). Mail, calls and a list never read stay evidence at once.
    public func hasChatPage(for message: MessageRef) -> Bool {
        !list.isOutOfReach() && list.read.value?.networkReach.contains { $0.source == message.source } == true
    }

    /// The chat a tapped `msg:` ref opens on, by its page around it: nil where no chat page shows the message (gone,
    /// deleted or hidden). Throws what the read did (a chat no longer listed, Messaging off, no way to Life). Both end in
    /// evidence.
    public func chatHolding(_ message: MessageRef) async throws -> (chat: ChatRef, name: String)? {
        let page = try await api.readMessagingChatPage(nil, before: nil, after: nil, around: message, limit: 1)
        guard let chat = page.chat.ref,
            page.messages.contains(where: { $0.id == message && !$0.hidden })
        else { return nil }
        return (chat, page.chat.name)
    }

    /// Newest second for a forward preview, or nil after a pairing change.
    public func newestSecond(in chat: ChatRef) async -> Result<[ChatMessage], MCPError>? {
        let outcome = await forwardReads.read(
            key: chat.description, now: now,
            fetch: { [api] _ in
                let page = try await api.readMessagingChatPage(
                    .chat(chat), before: nil, after: nil, around: nil, limit: 30)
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

    /// Whether a forward of `message` into `chat` is under way or may have gone: it is never sent again, only checked.
    public func isUnsureForward(_ message: ChatMessage, into chat: ChatRef) -> Bool {
        forwardClaim(message, into: chat).map(isClaimed) ?? false
    }

    /// One message into one chat, under this pairing.
    private func forwardClaim(_ message: ChatMessage, into chat: ChatRef) -> String? {
        guard let target = pairedLife()?.target else { return nil }
        let attempt = [target.origin.absoluteString, target.clientID ?? "", "\(message.id)", "\(chat)"]
        return SHA256.hash(data: Data(attempt.joined(separator: "\n").utf8))
            .map { String(format: "%02x", $0) }.joined()
    }

    private var keptClaims: [String] { forwardClaims?.stringArray(forKey: Self.forwardClaimsKey) ?? [] }

    private func isClaimed(_ claim: String) -> Bool { claimedForwards.contains(claim) || keptClaims.contains(claim) }

    private func setClaim(_ claim: String, isHeld: Bool) {
        let others = keptClaims.filter { $0 != claim }
        forwardClaims?.set(isHeld ? others + [claim] : others, forKey: Self.forwardClaimsKey)
        if isHeld { claimedForwards.insert(claim) } else { claimedForwards.remove(claim) }
    }

    /// Forward the exact preview, including file digests, against its last visible second. Claimed on disk before
    /// anything leaves, and given back only once it surely went or surely did not: a closed sheet, a lost answer or a
    /// killed app leaves it claimed.
    public func forward(_ message: ChatMessage, into chat: ChatRef, seen: [ChatMessage]) async -> ChatAnswerEnd {
        guard let claim = forwardClaim(message, into: chat) else { return .outOfReach }
        guard !isClaimed(claim) else {
            return .notAsked("It may have gone already. Check the chat before sending it again.")
        }
        guard canSend(in: .chat(chat), through: chat.source) else { return .outOfReach }
        let pairing = reads.generation.current
        setClaim(claim, isHeld: true)
        let end = await sendForward(message, into: chat, seen: seen)
        if end.isForwardSettled, reads.generation.current == pairing { setClaim(claim, isHeld: false) }
        return end
    }

    private func sendForward(
        _ message: ChatMessage, into chat: ChatRef, seen: [ChatMessage]
    ) async -> ChatAnswerEnd {
        let pairing = reads.generation.current
        var bytes: [Data] = []
        for file in message.files {
            do { bytes.append(try await api.readChatFile(token: file.token, form: .full)) } catch {
                return isOutOfReach() ? .outOfReach : .notAsked("Couldn’t read the file to forward. Nothing was sent.")
            }
        }
        let digest = ForwardDigest.of(text: message.text, files: bytes)
        var card = OwnerComposedMessage.forward(message.id, digest: digest, into: chat, seenUpTo: seen.first?.id)
        card.sameSecond = seen.count > 1 ? seen.dropFirst().map(\.id.description) : nil
        // Paired again while its files were read: what he picked was for the last Life.
        guard reads.generation.current == pairing else { return .outOfReach }
        return await answerSend(.typed(card), in: .chat(chat))
    }

    /// A voice note's word timings (`read_voice_note_transcript`), nil when it has none or can't be heard now.
    public func voiceNoteWords(of message: MessageRef) async -> [[Int64]]? {
        guard !isOutOfReach() else { return nil }
        let note: VoiceNoteWords
        do { note = try await api.readVoiceNoteTranscript(message: message) } catch { return nil }
        guard !note.words.isEmpty else { return nil }
        return note.words
    }

    /// His `text` in `language` as he writes in `chat` (§6.3), with what it says back, for his review; the reason when not.
    public func translate(
        _ text: String, into language: String, in chat: ChatRef
    ) async -> Result<TranslatedText, MCPError> {
        guard !isOutOfReach() else { return .failure(.unreachable) }
        do {
            return .success(try await api.adaptMessageToChatLanguage(text, into: language, chat: chat))
        } catch {
            return .failure(MCPError.of(error))
        }
    }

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
            let sends = chatSends.removeValue(forKey: target)
            recentChats.removeAll { $0 == target }
            // After this pass: a view's body may have opened the chat that pushed this one out.
            if sends?.replaced.isEmpty == false { Task { [weak self] in self?.readReplacedDrafts() } }
        }
    }

    /// Keep `chat.changed` polling active off-tab and in background (Mac app, which receives no APNs).
    public var keepPollingOffTab = false
    /// Called when `chat.changed` delivers server-filtered `notify` facts (Mac Catalyst local notifications).
    public var onNotifiedChats: (([ChatChanged]) async -> Void)?
    /// Called when `chat.changed` delivers `receipt` or `marks` updates that may dismiss local Mac banners.
    public var onReceiptsDismissed: (([ChatChanged]) async -> Void)?

    /// On screen, poll on Messaging or refresh the badge on Life. Stop both in the background unless `keepPollingOffTab`.
    public func follow(_ visibility: LiveReadVisibility, tab: AppTab) {
        front = (visibility, tab)
        if !visibility.isOnScreen {
            prefetch?.cancel(); prefetch = nil
            event("background.budget", BackgroundBudgetMeter(.messaging).fields)
        }
        let polls = keepPollingOffTab || (visibility.isOnScreen && tab == .messaging)
        let badges = !keepPollingOffTab && visibility.isOnScreen && tab != .messaging
        if !polls {
            poll?.cancel()
            poll = nil
        } else if poll == nil {
            poll = Task { [weak self] in await self?.pollWhileInFront() }
        }
        // Back in Messaging: read on open where the newest is on screen.
        if polls, visibility == .active { Task { await advancePages() } }
        if !badges {
            badge?.cancel()
            badge = nil
        } else if badge == nil {
            badge = Task { [weak self] in await self?.readBadgeWhileActive() }
        }
    }

    /// Puts the faces of the rows kept from the last launch on hand, so the tab opens with them drawn.
    public func warmFaces(in pictures: PictureCache) async {
        let pairing = reads.generation.current
        await pictures.want(list.pictureIDs) { reads.generation.current == pairing }
    }

    /// Prioritize the list on Messaging. Seed missing owner languages on Life.
    public func readListFirst(on tab: AppTab) async {
        guard list.read.phase != .loaded, tab == .messaging || list.read.value?.owner == nil else { return }
        await list.refresh()
    }

    /// His "By person" or "By app": both lists read again in that shape; an open chat page stays.
    public func show(by rows: MessagingRows) async {
        await list.show(by: rows)
        await archived.show(by: list.rowsBy)  // his newest pick, had he changed it meanwhile
    }

    /// A card's push came: refresh the list so badges and draft indicators update inline.
    public func cardPushed() async {
        guard front.visibility.isOnScreen else { return }
        await list.refresh(isAfterChange: true)
    }

    /// Refreshes an open chat page in front when a draft-ready or card push arrives in foreground.
    public func refreshOpenChat(_ target: ChatPageTarget) async {
        await page(target).refreshDraftState()
    }

    /// A chat file's bytes in one form. Never noted in `LifeConnection`: a slow `playable` is not a sleeping Mac.
    public func readChatFile(token: String, form: ChatFileForm) async throws -> Data {
        try await api.readChatFile(token: token, form: form)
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

    /// A message hidden in Life, or another pairing: screens holding decoded chat pictures drop them. Never an edit or
    /// a marks change, which leave every file token's picture as it was.
    public static let decodedChatFilesDropped = Notification.Name("life.decodedChatFilesDropped")

    /// Another pairing, or none: every list empties, and the loops start again under the new one.
    public func startOver(cache: ReadCache? = nil) {
        versionReads.startOver()
        forwardReads.startOver()
        claimedForwards = []
        forwardClaims?.removeObject(forKey: Self.forwardClaimsKey)
        list.dropHeld()
        list.cache = cache
        api.clearChatFileCache()
        NotificationCenter.default.post(name: Self.decodedChatFilesDropped, object: nil)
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
        filtered.values.forEach { $0.empty() }
        filtered = [:]
        recentChats = []
        chatSends = [:]
        replacedDrafts = [:]
        follow(front.visibility, tab: front.tab)
    }

    // MARK: Loops

    private func readBadgeWhileActive() async {
        while !Task.isCancelled {
            await list.refresh()
            do { try await sleep(Self.badgeEvery) } catch { return }
        }
    }

    /// Keep the cursor on network failure. Invalid cursors require a full reread.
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
                if MCPError.of(error).isRefusal {
                    self.cursor = nil
                    await list.refresh(isWhole: true)
                }
                do { try await sleep(Self.pollRetry) } catch { return }
                continue
            }
            self.cursor = news.cursor
            await apply(news.events.map(\.data))
            // Life answered: a list or page asked out of reach is asked again; a read on open refused out of
            // reach goes now.
            for store in [list, archived] where store.needsRead { await store.refresh() }
            for page in pages.values { await page.openIfUnreached() }
            await advancePages()
        }
    }

    private func advancePages() async {
        for page in pages.values { await page.advanceIfDue() }
    }

    /// Typing stays local. Other changes refresh the list once per batch.
    func apply(_ facts: [ChatChanged]) async {
        let notified = facts.filter { $0.notify != nil && $0.chat != nil }
        if !notified.isEmpty, let onNotifiedChats {
            Task { await onNotifiedChats(notified) }
        }
        let dismissals = facts.filter {
            $0.chat != nil && ($0.changes.contains(.receipt) || $0.changes.contains(.marks))
        }
        if !dismissals.isEmpty, let onReceiptsDismissed {
            Task { await onReceiptsDismissed(dismissals) }
        }
        if facts.contains(where: { $0.changes.contains { ![.typing, .receipt, .networkReach].contains($0) } }) {
            prefetch?.cancel()
        }
        var (readsList, isWhole) = (false, false)
        for fact in facts {
            if !Set(fact.changes).isDisjoint(with: [.edit, .marks, .reread]) {
                // Never the pictures: an id is its picture's bytes, so a changed one comes under a new id.
                list.dropHeld()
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
