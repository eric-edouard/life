import Foundation

/// The toasts over the app, newest first: which show, which wait, and which he put away. One toast per `Subject` (what it
/// is about): another about the same subject takes its place where it stands. Holds no clock and draws nothing.
public struct ToastStack<Subject: Hashable, Content: Equatable>: Equatable {
    /// How long a toast stays.
    public enum Stay: Equatable, Sendable {
        /// As long as what it says is so: its poster withdraws it.
        case untilWithdrawn
        /// News: said for a few seconds, then gone.
        case seconds(TimeInterval)
    }

    public struct Entry: Identifiable, Equatable {
        /// This landing of the toast: one that went and comes back is another, never the one still on its way out.
        public let id: Int
        public let subject: Subject
        public fileprivate(set) var content: Content
        public fileprivate(set) var stay: Stay
        /// Which posting it shows, so its time starts over when it is posted again.
        public fileprivate(set) var posting: Int

        /// Whether this toast leaves on its own after a timer (as opposed to standing until withdrawn).
        public var isTransient: Bool { stay != .untilWithdrawn }
    }

    /// How many show at once; older ones wait for room, their time not started.
    public static var mostShown: Int { 3 }

    private var entries: [Entry] = []
    private var postings = 0
    /// Standing toasts he put away: quiet until what they say ends or turns into news.
    private var putAway: Set<Subject> = []

    public init() {}

    public var shown: [Entry] { Array(entries.prefix(Self.mostShown)) }

    /// How many temporary toasts are currently in the stack (shown or waiting).
    public var transientCount: Int { entries.count { $0.isTransient } }

    public func holds(_ subject: Subject) -> Bool { entries.contains { $0.subject == subject } }

    public func content(about subject: Subject) -> Content? { entries.first { $0.subject == subject }?.content }

    /// Index where standing toasts begin; every transient toast stands above it.
    private var firstPersistentIndex: Int {
        entries.firstIndex { !$0.isTransient } ?? entries.endIndex
    }

    public mutating func post(_ content: Content, about subject: Subject, stay: Stay) {
        if stay == .untilWithdrawn {
            if putAway.contains(subject) { return }
        } else {
            putAway.remove(subject)
        }
        postings += 1
        guard let at = entries.firstIndex(where: { $0.subject == subject }) else {
            let entry = Entry(id: postings, subject: subject, content: content, stay: stay, posting: postings)
            entries.insert(entry, at: entry.isTransient ? 0 : firstPersistentIndex)
            return
        }
        let wasTransient = entries[at].isTransient
        entries[at].content = content
        entries[at].stay = stay
        entries[at].posting = postings
        if wasTransient != entries[at].isTransient {
            let moved = entries.remove(at: at)
            entries.insert(moved, at: firstPersistentIndex)
        }
    }

    /// What the toast says is over.
    public mutating func withdraw(_ subject: Subject) {
        putAway.remove(subject)
        entries.removeAll { $0.subject == subject }
    }

    /// Includes notices waiting behind the visible stack.
    public mutating func withdraw(where matches: (Subject) -> Bool) {
        entries.removeAll { matches($0.subject) }
        putAway = putAway.filter { !matches($0) }
    }

    /// The time of one posting is up; posted again since, the toast stays.
    public mutating func expire(posting: Int) {
        entries.removeAll { $0.posting == posting && $0.isTransient }
    }

    /// He put it away.
    public mutating func dismiss(_ subject: Subject) {
        guard let entry = entries.first(where: { $0.subject == subject }) else { return }
        if !entry.isTransient { putAway.insert(subject) }
        entries.removeAll { $0.subject == subject }
    }

    /// He swiped up to clear every temporary toast; standing toasts stay untouched in their order.
    @discardableResult
    public mutating func dismissAllTransient() -> Int {
        let before = entries.count
        entries.removeAll { $0.isTransient }
        return before - entries.count
    }
}
