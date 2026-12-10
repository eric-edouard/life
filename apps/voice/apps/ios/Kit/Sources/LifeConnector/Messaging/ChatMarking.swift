import Foundation

/// A chat mark tap (glossary): what he taps on a chat row (§10.2). Marks are Life-only; Read uses its receipt act
/// where allowed, which also records the read in Life, else the same mark writer.
public enum ChatMarkTap: Sendable, Hashable {
    case pin, unpin
    case mute(Mute), unmute
    case archive, unarchive
    /// "Mark unread": `markedUnread` only.
    case unread
    /// The Read swipe and "Mark read": not a mark. Each chat's read in Life through advances to its own newest, and the
    /// `markedUnread` mark clears in the same call.
    case read
    /// "Notifications for this chat" (its info sheet): a level, or nil back to the default.
    case notify(ChatNotify?)

    /// Mute's choices: 1 h, 8 h and a week on from now in his zone, or until he unmutes.
    public enum Mute: Sendable, Hashable, CaseIterable {
        case hour, eightHours, week, always

        /// The `mutedUntil` it writes, tapped at `now`.
        public func until(from now: Date, calendar: Calendar) -> ChatMute {
            switch self {
            case .hour: .until(now.addingTimeInterval(3600))
            case .eightHours: .until(now.addingTimeInterval(8 * 3600))
            case .week: .until(calendar.date(byAdding: .day, value: 7, to: now) ?? now.addingTimeInterval(7 * 86400))
            case .always: .always
            }
        }
    }
}

/// What a chat row offers him (§10.2), one rule for its swipes, its menu and the menu's Mute: each a chat mark tap, or
/// `mute`, the menu of `ChatMarkTap.Mute`'s choices. Out of reach nothing on it acts: the row doesn't swipe and every
/// menu entry, Mute itself included, is off (nothing is queued, P6).
public struct ChatRowActs: Equatable, Sendable {
    public enum Act: Hashable, Sendable {
        case tap(ChatMarkTap)
        /// Mute's choices, a menu of their own.
        case mute
    }

    /// The swipe from the leading edge: Read or Unread. Empty: the row doesn't swipe that way.
    public let leadingSwipe: [Act]
    /// From the trailing edge: Archive nearest the edge (and on full swipe), then Mute and Pin; read as Pin, Mute, Archive.
    public let trailingSwipe: [Act]
    /// The long press: read, pin, mute, archive.
    public let menu: [Act]
    /// Whether the menu's entries act; off out of reach, Mute's menu with them.
    public let isEnabled: Bool

    public static func of(marks: ChatMarks, isUnread: Bool, isMuted: Bool, isActable: Bool) -> ChatRowActs {
        let read: Act = .tap(isUnread ? .read : .unread)
        let archive: Act = .tap(marks.archived ? .unarchive : .archive)
        let mute: Act = isMuted ? .tap(.unmute) : .mute
        let pin: Act = .tap(marks.pinned == nil ? .pin : .unpin)
        return ChatRowActs(
            leadingSwipe: isActable ? [read] : [], trailingSwipe: isActable ? [archive, mute, pin] : [],
            menu: [read, pin, mute, archive], isEnabled: isActable)
    }
}

/// What one tap runs under in `ChatListStore.markRuns`: a second tap while it runs is ignored.
public enum ChatMarkKey: Hashable, Sendable {
    case row(ChatPageTarget)
    case message(MessageRef)
    case notify(NotifyScope)
    /// A signals switch of one network, by its source name.
    case signal(String, ChatSignal)
}

/// Where a notify pick applies beyond one chat (§8.2: chat over person over network): a person, or a network by its
/// source name.
public enum NotifyScope: Hashable, Sendable {
    case person(String)
    case source(String)

    var marksScope: ChatMarksChange.Scope {
        switch self {
        case .person(let person): .person(person)
        case .source(let source): .source(source)
        }
    }
}

extension ChatRow {
    /// Its chats, newest first, each through its own newest: a merged row's members, else its own.
    var chats: [ChatMarksChange.Chat] {
        if let merged {
            return merged.sorted { $0.last.at > $1.last.at }.map {
                ChatMarksChange.Chat($0.ref, readInLifeThrough: $0.last.id)
            }
        }
        return ref.map { [ChatMarksChange.Chat($0, readInLifeThrough: last.id)] } ?? []
    }

    /// The read receipts its Read sends, from the row alone (§4.1 "Receipts from the list"): a merged row's members'
    /// each by its own switch, else its own.
    var receipts: [ChatAct] {
        if let merged { return merged.compactMap(\.receipt) }
        let own = ref.flatMap {
            ChatAct.read(lastIncoming?.id, in: $0, isOn: signals?.readReceipts, isTaken: takes?.readReceipts)
        }
        return own.map { [$0] } ?? []
    }
}

extension ChatRow.Member {
    /// Its read receipt on its newest message from someone else, where he and the chat allow one.
    var receipt: ChatAct? {
        ChatAct.read(lastIncoming?.id, in: ref, isOn: signals?.readReceipts, isTaken: takes?.readReceipts)
    }
}

/// His marks use one `change_chat_marks` for the row's chats; Read uses each enabled receipt act instead of marking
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

    /// A row's notification pick uses the same per-chat mark writer as its info sheet.
    @discardableResult
    public func notify(_ notify: ChatNotify?, for row: ChatRow) async -> Bool {
        await mark(row, .notify(notify))
    }

    /// Each chat is marked once: its read act already records Life's read point; only the others need a mark write.
    private func recordRead(through chats: [ChatMarksChange.Chat], receipts: [ChatAct]) async throws -> String {
        let receipts = isUnpairedToSend() ? [] : receipts
        let receipted = Set(receipts.map(\.chat))
        let remaining = chats.filter { !receipted.contains($0.chat) }
        return try await withThrowingTaskGroup(of: String.self) { group in
            for act in receipts { group.addTask { [api] in try await api.actInChat(act) } }
            if !remaining.isEmpty {
                group.addTask { [api] in
                    try await api.changeChatMarks(ChatMarksChange(.chats(remaining), markedUnread: false))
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
        receipts: [ChatAct] = [],
        alsoShow: (ChatMarks) -> (() -> Void) = { _ in {} }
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
            let text = try await api.changeChatMarks(change)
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

    /// "Delete for me" (`hide`) or Unhide of a message, named in its own chat (on a merged page too): true once Life
    /// recorded it. The page drops or redraws the bubble at once and puts it back on false.
    @discardableResult
    public func hide(_ message: ChatMessage, isHidden: Bool = true) async -> Bool {
        var change = ChatMarksChange(.chats([ChatMarksChange.Chat(message.chat)]))
        if isHidden {
            cache?.clear(); api.clearChatFileCache(); change.hide = [message.id]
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

    // MARK: Notify and signals beyond one chat (Settings → Messaging, the info sheet; §8.3)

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
        for (key, isOn) in signalled where markRuns[key]?.isRunning != true {
            guard case .signal(let source, let signal) = key else { continue }
            signalled[key] = nil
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
        guard let marks = (try? JSONDecoder.wire.decode(ChatMarksResult.self, from: Data(text.utf8)))?.marks,
            !marks.isEmpty
        else { throw MCPError.failed(unconfirmed) }
        guard marks.allSatisfy({ $0.notify == notify }) else { throw MCPError.failed(notKept) }
    }

    /// His pick of how a person or a network notifies (nil: back to the default): one `change_chat_marks` naming only
    /// that scope, shown at once and put back if Life refuses or answers without it. True once Life recorded it.
    @discardableResult
    public func notify(_ notify: ChatNotify?, for scope: NotifyScope) async -> Bool {
        let change = ChatMarksChange(scope.marksScope, notify: notify.map { .set($0) } ?? .clear)
        let call: @Sendable () async throws -> String = { [api] in
            let text = try await api.changeChatMarks(change)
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
        var sources = Dictionary(
            (read.value?.networkReach ?? []).map { ($0.source, self.isOn(signal, in: $0)) }, uniquingKeysWith: { $1 })
        sources[source] = isOn
        let call: @Sendable () async throws -> String = { [api, sources] in
            let text = try await api.changeSetting(signal, sources: sources)
            guard
                let kept = (try? JSONDecoder.wire.decode(ChatSignalsResult.self, from: Data(text.utf8)))?
                    .isOn(signal, source: source)
            else { throw MCPError.failed(Self.unconfirmed) }
            guard kept == isOn else { throw MCPError.failed(Self.notKept) }
            return text
        }
        return await write(key, call) {
            let before = signalled[key]
            signalled[key] = isOn
            return { [self] in signalled[key] = before }
        }
    }

    private func write(_ key: ChatMarkKey, _ change: ChatMarksChange, show: () -> (() -> Void)) async -> Bool {
        await write(key, { [api] in try await api.changeChatMarks(change) }, show: show)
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
