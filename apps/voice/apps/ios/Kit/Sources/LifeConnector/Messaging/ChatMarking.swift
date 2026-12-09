import Foundation

/// A chat mark (glossary) he sets on a chat row (§10.2): Life-only, never the network's, so a network down or signed
/// out still takes it.
public enum ChatMark: Sendable, Equatable {
    case pin, unpin
    case mute(Mute), unmute
    case archive, unarchive
    /// "Mark unread": `markedUnread` only.
    case unread
    /// The Read swipe and "Mark read": each chat read in Life through its own newest, `markedUnread` cleared.
    case read

    /// Mute's choices: 1 h, 8 h and a week on from now in his zone, or until he unmutes.
    public enum Mute: Sendable, CaseIterable {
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

/// What one mark's tap runs under in `ChatListStore.markRuns`: a second tap while it runs is ignored.
public enum ChatMarkKey: Hashable, Sendable {
    case row(ChatPageTarget)
    case message(MessageRef)
    /// A `notify` level of a chat, person or network, by its ref or source name.
    case notify(String)
}

extension ChatRow {
    /// Its chats, newest first: a merged row's members, else its own.
    var chats: [(ref: ChatRef, last: MessageRef)] {
        if let merged { return merged.sorted { $0.last.at > $1.last.at }.map { ($0.ref, $0.last.id) } }
        return ref.map { [($0, last.id)] } ?? []
    }
}

/// His marks, one write path: every tap is one `change_chat_marks` naming every chat of its row (a merged row's members
/// in one call, never its person, never a call per member), run in `LifeActions` under `markRuns` with its
/// `ActionState`. The row shows the mark at once and goes back if Life refuses; out of reach, nothing is called.
extension ChatListStore {
    /// A row's Life-only marks as shown: his newest tap's until Life's next read lands.
    public func marks(of row: ChatRow) -> ChatMarks { marked[row.target] ?? row.marks }

    /// His tap of `mark` on `row`: true once Life recorded it.
    @discardableResult
    public func mark(_ row: ChatRow, _ mark: ChatMark) async -> Bool {
        let chats = row.chats
        guard !chats.isEmpty else { return false }
        let was = marks(of: row)
        var shown = was
        var change = ChatMarksChange(.chats(chats.map { ChatMarksChange.Chat($0.ref) }))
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
            change.scope = .chats(chats.map { ChatMarksChange.Chat($0.ref, readInLifeThrough: $0.last) })
            (change.markedUnread, shown.markedUnread) = (false, false)
            readNow = Set(chats.map(\.ref)).filter { !isReadHere($0) }
        }
        return await write(.row(row.target), change) {
            marked[row.target] = shown
            readNow.forEach(readHere)
            settle()
            return { [self] in
                marked[row.target] = was == row.marks ? nil : was
                unreadHere(readNow)
                settle()
            }
        }
    }

    /// "Delete for me" (`hide`) or Unhide of a message, named in its own chat (on a merged page too): true once Life
    /// recorded it. The page drops or redraws the bubble at once and puts it back on false.
    @discardableResult
    public func hide(_ message: ChatMessage, isHidden: Bool = true) async -> Bool {
        var change = ChatMarksChange(.chats([ChatMarksChange.Chat(message.chat)]))
        if isHidden { change.hide = [message.id] } else { change.unhide = [message.id] }
        return await write(.message(message.id), change) { {} }
    }

    /// How a chat, a person or a network notifies: true once Life recorded it.
    @discardableResult
    public func notify(_ notify: ChatNotify, _ scope: ChatMarksChange.Scope) async -> Bool {
        let key: String
        switch scope {
        case .chats(let chats): key = chats.map(\.chat.description).joined(separator: " ")
        case .person(let person): key = person
        case .source(let source): key = source
        }
        return await write(.notify(key), ChatMarksChange(scope, notify: notify)) { {} }
    }

    /// Read on open (§10.4), the one quiet write: each of `chats` read in Life through its `readInLifeThrough` and
    /// `target`'s `markedUnread` cleared, its unread 0 at once. No `ActionState`, a failure silent (the next list read
    /// shows what landed). Out of reach nothing is called and false is returned: the page asks again once reach returns,
    /// if its newest is still on screen.
    @discardableResult
    public func readOnOpen(_ target: ChatPageTarget, through chats: [ChatMarksChange.Chat]) async -> Bool {
        guard !chats.isEmpty, !isOutOfReach() else { return false }
        chats.map(\.chat).forEach(readHere)
        if let row = rows.first(where: { $0.target == target }) {
            var shown = marks(of: row)
            shown.markedUnread = false
            marked[target] = shown
        }
        guard (try? await api.changeChatMarks(ChatMarksChange(.chats(chats), markedUnread: false))) != nil else {
            return false
        }
        await refresh()
        return true
    }

    /// One tap's write under `key`: refused out of reach before any call; else `show` draws it at once and gives back
    /// its undo, run if Life refuses. Recorded, the list (and the tab badge) is read again.
    private func write(_ key: ChatMarkKey, _ change: ChatMarksChange, show: () -> (() -> Void)) async -> Bool {
        guard markRuns[key]?.isRunning != true else { return false }
        guard !isOutOfReach() else {
            await markRuns.perform(key) { emit in
                emit(.started)
                emit(.failed(ActionFailure(.unreachable)))
            }
            return false
        }
        let undo = show()
        let (actions, api, pairing) = (actions, api, markRuns.pairing)
        await markRuns.perform(key) { emit in
            await actions.record(emit: emit) { _ in try await api.changeChatMarks(change) }
        }
        guard pairing == markRuns.pairing else { return false }
        guard case .succeeded = markRuns[key] else {
            undo()
            return false
        }
        await refresh()
        return true
    }
}
