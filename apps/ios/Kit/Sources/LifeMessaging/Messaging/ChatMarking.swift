import LifeCache
import LifeActions
import LifeReadState
import LifeSettingsCore
import LifeTransport
import LifeWire
import Foundation
import Wire

/// What one tap runs under in `ChatListStore.markRuns`: a second tap while it runs is ignored.
public enum ChatMarkKey: Hashable, Sendable {
    case row(ChatPageTarget)
    case message(MessageRef)
    case notify(NotifyScope)
    /// A signals switch of one network, by its source name.
    case signal(String, ChatSignal)
    /// A change of a chat filter, by its id (nil: a new one).
    case filter(String?)
}

/// His marks use one `change_local_chat_state` for the row's chats; Read uses each enabled receipt act instead of marking
/// that chat twice. `LifeActions` under `markRuns` records the tap. The row shows it at once and goes back if Life
/// refuses; out of reach, nothing is called.
extension ChatListStore {
    /// A row's Life-only marks as shown: his newest tap's until Life's next read lands.
    public func marks(of row: ChatRow) -> ChatMarks { marked[row.target] ?? row.marks }

    /// Whether a row is muted now: always, or until a time still ahead.
    public func isMuted(_ row: ChatRow) -> Bool { marks(of: row).isMuted(at: now) }

    /// What a row offers him now: its swipes and menu, none acting while Life is out of reach.
    public func acts(of row: ChatRow) -> ChatRowActs {
        let marks = marks(of: row)
        return .of(
            marks: marks, isUnread: unread(of: row) > 0 || marks.markedUnread, isMuted: isMuted(row),
            isActable: !isOutOfReach())
    }

    /// His tap of `mark` on `row`: true once Life recorded it, including its Read receipts where enabled (§10.4).
    @discardableResult
    public func mark(_ row: ChatRow, _ mark: ChatMarkTap) async -> Bool {
        await self.mark(row.target, chats: row.chats, shown: marks(of: row), mark, receipts: row.receipts)
    }

    /// Each chat is marked once: its read act already records Life's read point; only the others need a mark write.
    private func recordRead(through chats: [ChatMarksChange.Chat], receipts: [ChatAct]) async throws -> String {
        let receipts = isUnpairedToSend() ? [] : receipts
        let receipted = Set(receipts.map(\.chat))
        let remaining = chats.filter { !receipted.contains($0.chat) }
        return try await withThrowingTaskGroup(of: String.self) { group in
            for act in receipts {
                group.addTask { [api] in
                    let raw = try await api.actInChat(act)
                    if let refused = (try? JSONDecoder.wire.decode(ChatActAnswer.self, from: Data(raw.utf8)))?.refused {
                        throw MCPError.refused(refused)
                    }
                    return raw
                }
            }
            if !remaining.isEmpty {
                group.addTask { [api] in
                    try await api.changeLocalChatState(ChatMarksChange(.chats(remaining), markedUnread: false))
                }
            }
            var text = "{}"
            for try await answer in group { text = answer }
            return text
        }
    }

    /// His tap of `mark` on `target`'s `chats` (newest first, each through its newest), whose marks he sees as `was`:
    /// its row here shows it at once, and `alsoShow` draws it wherever else it shows, each giving back its undo. True
    /// once Life recorded it.
    func mark(
        _ target: ChatPageTarget, chats: [ChatMarksChange.Chat], shown was: ChatMarks, _ mark: ChatMarkTap,
        receipts: [ChatAct] = [], alsoShow: (ChatMarks) -> (() -> Void) = { _ in {} }
    ) async -> Bool {
        guard !chats.isEmpty else { return false }
        var shown = was
        var change = ChatMarksChange(.chats(chats.map { ChatMarksChange.Chat($0.chat) }))
        var readNow: Set<ChatRef> = []
        switch mark {
        case .pin:
            (change.pinned, shown.pinned) = (.set(1), 1)
        case .unpin:
            (change.pinned, shown.pinned) = (.clear, nil)
        case .mute(let mute):
            let until = mute.until(from: now, calendar: calendar)
            (change.mutedUntil, shown.mutedUntil) = (.set(until), until)
        case .unmute:
            (change.mutedUntil, shown.mutedUntil) = (.clear, nil)
        case .archive, .unarchive:
            (change.archived, shown.archived) = (mark == .archive, mark == .archive)
        case .unread:
            (change.markedUnread, shown.markedUnread) = (true, true)
        case .read:
            shown.markedUnread = false
            readNow = Set(chats.map(\.chat)).filter { !isReadHere($0) }
        case .notify(let notify):
            (change.notify, shown.notify) = (notify.map { .set($0) } ?? .clear, notify)
        }
        let picked: ChatNotify?? = if case .notify(let notify) = mark { .some(notify) } else { nil }
        let call: @Sendable () async throws -> String = { [self, api, change] in
            if mark == .read { return try await recordRead(through: chats, receipts: receipts) }
            let text = try await api.changeLocalChatState(change)
            if let picked { try Self.confirm(text, notify: picked) }
            return text
        }
        return await write(.row(target), call) {
            let before = marked[target]
            marked[target] = shown
            readNow.forEach(readHere)
            settle()
            let undoElsewhere = alsoShow(shown)
            return { [self] in
                marked[target] = before
                unreadHere(readNow)
                settle()
                undoElsewhere()
            }
        }
    }

    /// "Hide in Life" (`hide`) or Show in Life again of a message, named in its own chat (on a merged page too): true once Life
    /// recorded it. The page drops or redraws the bubble at once and puts it back on false.
    @discardableResult
    public func hide(_ message: ChatMessage, isHidden: Bool = true) async -> Bool {
        var change = ChatMarksChange(.chats([ChatMarksChange.Chat(message.chat)]))
        if isHidden {
            dropHeld(); api.clearChatFileCache(); change.hide = [message.id]
            NotificationCenter.default.post(name: MessagingStore.decodedChatFilesDropped, object: nil)
        } else {
            change.unhide = [message.id]
        }
        return await write(.message(message.id), change) { {} }
    }

    /// Read on open (§10.4), the one quiet write: each of `chats` read in Life through its `readInLifeThrough` and
    /// `target`'s `markedUnread` cleared, its unread 0 at once. No `ActionState`, a failure silent: Life wrote nothing,
    /// so the row goes back as it was. Out of reach nothing is called and false is returned: the page asks again once reach returns,
    /// if its newest is still on screen.
    @discardableResult
    public func readOnOpen(_ target: ChatPageTarget, through chats: [ChatMarksChange.Chat], receipts: [ChatAct] = [])
        async -> Bool
    {
        guard !chats.isEmpty, !isOutOfReach() else { return false }
        let readNow = Set(chats.map(\.chat)).filter { !isReadHere($0) }
        let was = marked[target]
        readNow.forEach(readHere)
        if let row = rows.first(where: { $0.target == target }) {
            var shown = marks(of: row)
            shown.markedUnread = false
            marked[target] = shown
        }
        guard (try? await recordRead(through: chats, receipts: receipts)) != nil else {
            marked[target] = was
            unreadHere(readNow)
            return false
        }
        if !isPolling() { await refresh(isAfterChange: true) }
        return true
    }

    // MARK: Notify and signals beyond one chat (Settings’ Messaging networks, the info sheet; §8.3)

    /// How `scope` notifies as he sees it: his newest pick here, else `read`'s (nil: the default).
    public func notify(of scope: NotifyScope, read: ChatNotify?) -> ChatNotify? { notified[scope] ?? read }

    /// Whether his newest setting under `key` is saved: Life's answer carried the value he tapped and the read since
    /// did not contradict it. The one source of a setting row's tick, so it never lights for a value going back.
    public func isSaved(_ key: ChatMarkKey) -> Bool {
        if case .succeeded = markRuns[key] { return true }
        return false
    }

    /// A read carrying `scope` landed, Life's word `read` on it: his pick there goes, unless its run is still on, so
    /// Life's newer word shows. A pick Life answered as saved that the read contradicts is "Not saved", never a quiet
    /// revert.
    func settlePick(_ scope: NotifyScope, read: ChatNotify?) async {
        let key = ChatMarkKey.notify(scope)
        guard markRuns[key]?.isRunning != true, let picked = notified.removeValue(forKey: scope) else { return }
        if picked != read { await contradicted(key) }
    }

    /// The list's read landed: each network's pick and switch settles against it (`settlePick`).
    func settleSettings(_ list: ChatList) async {
        for scope in notified.keys {
            guard case .source(let source) = scope else { continue }
            await settlePick(scope, read: list.networkReach.first { $0.source == source }?.notify)
        }
        for (id, isOn) in filtersTurned where markRuns[.filter(id)]?.isRunning != true {
            filtersTurned[id] = nil
            if list.filters.first(where: { $0.id == id })?.on != isOn { await contradicted(.filter(id)) }
        }
        for (key, isOn) in signalled where markRuns[key]?.isRunning != true {
            guard case .signal(let source, let signal) = key else { continue }
            (signalled[key], signalsKept[key]) = (nil, nil)
            let read = list.networkReach.first { $0.source == source }?.signals[signal] ?? false
            if read != isOn { await contradicted(key) }
        }
    }

    /// A read after a saved setting brought back another value: his tap is "Not saved", once.
    private func contradicted(_ key: ChatMarkKey) async {
        guard isSaved(key) else { return }
        await markRuns.perform(key) { emit in
            emit(.started)
            emit(.failed(ActionFailure(reason: Self.notKept, retry: .allowed)))
        }
    }

    /// Why a setting is not saved when Life's answer or its next read holds another value than his tap.
    nonisolated static let notKept = "your computer kept the earlier choice"
    /// Why a setting is not saved when Life's answer doesn't say what it kept (`{}`).
    nonisolated static let unconfirmed = "your computer didn’t confirm it"

    /// The line every Messaging setting and mark shows under its row when Life refused his newest write.
    public static func notSaved(_ failure: ActionFailure) -> String { "Not saved: \(failure.reason)" }

    /// The one rule a notify pick's answer meets, a chat's, a person's or a network's alike: Life names every scope
    /// asked with the level he picked. No scope (`{}` included) is unconfirmed, another level not kept.
    nonisolated static func confirm(_ text: String, notify: ChatNotify?) throws {
        try confirm(text) { $0.notify == notify }
    }

    /// The same rule for a sound (nil: cleared).
    public nonisolated static func confirm(_ text: String, sound: String?) throws {
        try confirm(text) { $0.sound == sound }
    }

    private nonisolated static func confirm(_ text: String, isKept: (ChatMarksResult.Scope) -> Bool) throws {
        guard let marks = (try? JSONDecoder.wire.decode(ChatMarksResult.self, from: Data(text.utf8)))?.marks,
            !marks.isEmpty
        else { throw MCPError.failed(unconfirmed) }
        guard marks.allSatisfy(isKept) else { throw MCPError.failed(notKept) }
    }

    /// His pick of how a person or a network notifies (nil: back to the default): one `change_local_chat_state` naming only
    /// that scope, shown at once and put back if Life refuses or answers without it. True once Life recorded it.
    @discardableResult
    public func notify(_ notify: ChatNotify?, for scope: NotifyScope) async -> Bool {
        let change = ChatMarksChange(scope.marksScope, notify: notify.map { .set($0) } ?? .clear)
        let call: @Sendable () async throws -> String = { [api] in
            let text = try await api.changeLocalChatState(change)
            try Self.confirm(text, notify: notify)
            return text
        }
        return await write(.notify(scope), call) {
            let before = notified[scope]
            notified[scope] = .some(notify)
            return { [self] in notified[scope] = before }
        }
    }

    /// Whether `signal` goes out into `network`'s chats as he sees it: his newest switch here, else the list's read.
    public func isOn(_ signal: ChatSignal, in network: ListedReach) -> Bool {
        signalled[.signal(network.source, signal)] ?? network.signals[signal]
    }

    /// His "Send read receipts" or "Show when you’re typing" switch for one network: one `change_setting` of that
    /// signal, every listed network as he sees it with this one changed, shown at once and put back if Life refuses or
    /// answers without it (`{}` included). True once Life recorded it.
    @discardableResult
    public func changeSignal(_ signal: ChatSignal, on isOn: Bool, source: String) async -> Bool {
        let key = ChatMarkKey.signal(source, signal)
        let call: @Sendable () async throws -> String = { [self] in
            try await sendSignal(signal, on: isOn, source: source)
        }
        return await write(key, call) {
            let before = signalled[key]
            signalled[key] = isOn
            return { [self] in signalled[key] = before }
        }
    }

    /// Every network's switch is in one value, so one goes at a time, each built on what Life holds by then: another
    /// network's switch still on its way is not in it.
    private func sendSignal(_ signal: ChatSignal, on isOn: Bool, source: String) async throws -> String {
        try await signalSaves.inTurn(signal.settingKey) {
            var sources = Dictionary(
                (read.value?.networkReach ?? []).map {
                    ($0.source, signalsKept[.signal($0.source, signal)] ?? $0.signals[signal])
                }, uniquingKeysWith: { $1 })
            sources[source] = isOn
            let text = try await api.changeSetting(signal, sources: sources)
            guard
                let kept = (try? JSONDecoder.wire.decode(ChatSignalsResult.self, from: Data(text.utf8)))?
                    .isOn(signal, source: source)
            else { throw MCPError.failed(Self.unconfirmed) }
            guard kept == isOn else { throw MCPError.failed(Self.notKept) }
            signalsKept[.signal(source, signal)] = isOn
            return text
        }
    }

    /// Whether `filter` is on as he sees it: his newest switch here, else the list's read.
    public func isOn(_ filter: ListedChatFilter) -> Bool { filtersTurned[filter.id] ?? filter.on }

    /// His change of one chat filter: one `change_local_chat_state {filter}`. A switch shows at once and goes back if Life
    /// refuses or answers without it; words, a new filter and a removal show once Life recorded them. Then every list is
    /// read again: a filter moves chats between them.
    @discardableResult
    public func changeFilter(_ change: ChatFilterChange) async -> Bool {
        let call: @Sendable () async throws -> String = { [api] in
            let text = try await api.changeLocalChatState(ChatMarksChange(.filter(change)))
            guard
                let kept = (try? JSONDecoder.wire.decode(ChatMarksResult.self, from: Data(text.utf8)))?.marks
                    .first(where: { $0.scope == "list" })?.filters
            else { throw MCPError.failed(Self.unconfirmed) }
            guard change.isKept(in: kept) else { throw MCPError.failed(Self.notKept) }
            return text
        }
        let isDone = await write(.filter(change.id), call) {
            guard case .turn(let id, let isOn) = change else { return {} }
            let before = filtersTurned[id]
            filtersTurned[id] = isOn
            return { [self] in filtersTurned[id] = before }
        }
        if isDone { await didChangeFilters?() }
        return isDone
    }

    private func write(_ key: ChatMarkKey, _ change: ChatMarksChange, show: () -> (() -> Void)) async -> Bool {
        await write(key, { [api] in try await api.changeLocalChatState(change) }, show: show)
    }

    /// One tap's write under `key`: refused out of reach before any call; else `show` draws it at once and gives back
    /// its undo, run if Life refuses. Recorded, the list (and the tab badge) is read again.
    private func write(
        _ key: ChatMarkKey, _ call: @escaping @Sendable () async throws -> String, show: () -> (() -> Void)
    ) async -> Bool {
        guard markRuns[key]?.isRunning != true else { return false }
        guard !isOutOfReach() else {
            await markRuns.perform(key) { emit in
                emit(.started)
                emit(.failed(ActionFailure(.unreachable)))
            }
            return false
        }
        let undo = show()
        let (actions, pairing) = (actions, markRuns.pairing)
        await markRuns.perform(key) { emit in
            await actions.record(emit: emit) { _ in try await call() }
        }
        guard pairing == markRuns.pairing else { return false }
        guard case .succeeded = markRuns[key] else {
            undo()
            return false
        }
        await refresh(isAfterChange: true)
        return true
    }
}

extension ChatFilterChange {
    /// Whether `filters`, as Life answered them, hold this change.
    func isKept(in filters: [ChatFilter]) -> Bool {
        switch self {
        case .add(let words): filters.contains { $0.words == words }
        case .reword(let id, let words): filters.contains { $0.id == id && $0.words == words }
        case .turn(let id, let on): filters.contains { $0.id == id && $0.on == on }
        case .remove(let id): !filters.contains { $0.id == id }
        }
    }
}
