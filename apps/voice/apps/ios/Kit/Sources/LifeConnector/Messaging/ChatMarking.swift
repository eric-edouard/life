import Foundation

/// A chat mark tap (glossary): what he taps on a chat row (§10.2), one `change_chat_marks`. Life-only, never the
/// network's, so a network down or signed out still takes it.
public enum ChatMarkTap: Sendable, Hashable {
    case pin, unpin
    case mute(Mute), unmute
    case archive, unarchive
    /// "Mark unread": `markedUnread` only.
    case unread
    /// The Read swipe and "Mark read": not a mark. Each chat's read in Life through advances to its own newest, and the
    /// `markedUnread` mark clears in the same call.
    case read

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
    /// The swipe from the trailing edge: Archive or Unarchive, then Mute or Unmute.
    public let trailingSwipe: [Act]
    /// The long press: read, pin, mute, archive.
    public let menu: [Act]
    /// Whether the menu's entries act; off out of reach, Mute's menu with them.
    public let isEnabled: Bool

    public static func of(marks: ChatMarks, isUnread: Bool, isMuted: Bool, isActable: Bool) -> ChatRowActs {
        let read: Act = .tap(isUnread ? .read : .unread)
        let archive: Act = .tap(marks.archived ? .unarchive : .archive)
        let mute: Act = isMuted ? .tap(.unmute) : .mute
        return ChatRowActs(
            leadingSwipe: isActable ? [read] : [], trailingSwipe: isActable ? [archive, mute] : [],
            menu: [read, .tap(marks.pinned == nil ? .pin : .unpin), mute, archive], isEnabled: isActable)
    }
}

/// What one tap runs under in `ChatListStore.markRuns`: a second tap while it runs is ignored.
public enum ChatMarkKey: Hashable, Sendable {
    case row(ChatPageTarget)
    case message(MessageRef)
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
}

/// His marks, one write path: every tap is one `change_chat_marks` naming every chat of its row (a merged row's members
/// in one call, never its person, never a call per member), run in `LifeActions` under `markRuns` with its
/// `ActionState`. The row shows the mark at once and goes back if Life refuses; out of reach, nothing is called.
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

    /// His tap of `mark` on `row`: true once Life recorded it.
    @discardableResult
    public func mark(_ row: ChatRow, _ mark: ChatMarkTap) async -> Bool {
        await self.mark(row.target, chats: row.chats, shown: marks(of: row), mark)
    }

    /// His tap of `mark` on `target`'s `chats` (newest first, each through its newest), whose marks he sees as `was`:
    /// its row here shows it at once, and `alsoShow` draws it wherever else it shows, each giving back its undo. True
    /// once Life recorded it.
    func mark(
        _ target: ChatPageTarget, chats: [ChatMarksChange.Chat], shown was: ChatMarks, _ mark: ChatMarkTap,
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
            change.scope = .chats(chats)
            (change.markedUnread, shown.markedUnread) = (false, false)
            readNow = Set(chats.map(\.chat)).filter { !isReadHere($0) }
        }
        return await write(.row(target), change) {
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
        if isHidden { change.hide = [message.id] } else { change.unhide = [message.id] }
        return await write(.message(message.id), change) { {} }
    }

    /// Read on open (§10.4), the one quiet write: each of `chats` read in Life through its `readInLifeThrough` and
    /// `target`'s `markedUnread` cleared, its unread 0 at once. No `ActionState`, a failure silent: Life wrote nothing,
    /// so the row goes back as it was. Out of reach nothing is called and false is returned: the page asks again once reach returns,
    /// if its newest is still on screen.
    @discardableResult
    public func readOnOpen(_ target: ChatPageTarget, through chats: [ChatMarksChange.Chat]) async -> Bool {
        guard !chats.isEmpty, !isOutOfReach() else { return false }
        let readNow = Set(chats.map(\.chat)).filter { !isReadHere($0) }
        let was = marked[target]
        readNow.forEach(readHere)
        if let row = rows.first(where: { $0.target == target }) {
            var shown = marks(of: row)
            shown.markedUnread = false
            marked[target] = shown
        }
        guard (try? await api.changeChatMarks(ChatMarksChange(.chats(chats), markedUnread: false))) != nil else {
            marked[target] = was
            unreadHere(readNow)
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
